import { describe, it as test } from "node:test";
import { strict as assert } from "node:assert";
import {
  AudioRecordingController,
  MAX_RECORDING_MS,
  detectRecordingSupport,
  type MediaRecorderLike,
  type MediaStreamLike,
  type MediaTrackLike,
  type RecorderEnvironmentOverrides,
} from "./audio-recorder";

class FakeTrack implements MediaTrackLike {
  stopped = 0;
  private readonly endedListeners = new Set<() => void>();

  addEventListener(type: "ended", listener: () => void): void {
    if (type === "ended") this.endedListeners.add(listener);
  }

  removeEventListener(type: "ended", listener: () => void): void {
    if (type === "ended") this.endedListeners.delete(listener);
  }

  stop(): void {
    this.stopped += 1;
  }

  emitEnded(): void {
    for (const listener of [...this.endedListeners]) listener();
  }
}

class FakeStream implements MediaStreamLike {
  constructor(readonly tracks: FakeTrack[]) {}

  getTracks(): MediaTrackLike[] {
    return this.tracks;
  }

  getAudioTracks(): MediaTrackLike[] {
    return this.tracks;
  }
}

class FakeMediaRecorder implements MediaRecorderLike {
  state: "inactive" | "recording" | "paused" = "inactive";
  mimeType: string;
  readonly requestedMimeType: string | null;
  ondataavailable: MediaRecorderLike["ondataavailable"] = null;
  onstop: MediaRecorderLike["onstop"] = null;
  onerror: MediaRecorderLike["onerror"] = null;
  throwOnStart = false;

  constructor(_stream: MediaStreamLike, options?: { mimeType?: string }) {
    this.requestedMimeType = options?.mimeType ?? null;
    this.mimeType = options?.mimeType ?? "audio/browser-default";
  }

  start(): void {
    if (this.throwOnStart) throw new Error("start failed");
    this.state = "recording";
  }

  stop(): void {
    this.state = "inactive";
  }

  flushStop(): void {
    this.ondataavailable?.({ data: new Blob(["captured audio"], { type: this.mimeType }) });
    this.onstop?.();
  }

  emitError(name: string): void {
    this.onerror?.({ error: Object.assign(new Error("recorder error"), { name }) });
  }
}

interface HarnessOptions {
  supportedMimes?: string[];
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStreamLike>;
  throwOnStart?: boolean;
}

function createHarness(options: HarnessOptions = {}) {
  const tracks = [new FakeTrack()];
  const stream = new FakeStream(tracks);
  const supportedMimes = options.supportedMimes ?? ["audio/webm;codecs=opus", "audio/webm"];
  const timers = new Map<number, { handler: () => void; delay: number }>();
  let timerCounter = 0;
  let getUserMediaCalls = 0;
  const recorderHolder: { current: FakeMediaRecorder | null } = { current: null };
  const createdBlobs: Blob[] = [];
  const createdUrls: string[] = [];
  const revokedUrls: string[] = [];
  let urlCounter = 0;

  class HarnessRecorder extends FakeMediaRecorder {
    constructor(s: MediaStreamLike, opts?: { mimeType?: string }) {
      super(s, opts);
      this.throwOnStart = options.throwOnStart ?? false;
      recorderHolder.current = this;
    }

    static isTypeSupported(mime: string): boolean {
      return supportedMimes.includes(mime);
    }
  }

  const environment: RecorderEnvironmentOverrides = {
    getUserMedia: (constraints) => {
      getUserMediaCalls += 1;
      if (options.getUserMedia) return options.getUserMedia(constraints);
      return Promise.resolve(stream);
    },
    MediaRecorder: HarnessRecorder,
    createObjectURL: (blob) => {
      createdBlobs.push(blob);
      const url = `blob:test-${++urlCounter}`;
      createdUrls.push(url);
      return url;
    },
    revokeObjectURL: (url) => {
      revokedUrls.push(url);
    },
    setTimeout: (handler, delay) => {
      const id = ++timerCounter;
      timers.set(id, { handler, delay });
      return id;
    },
    clearTimeout: (handle) => {
      timers.delete(handle as number);
    },
  };

  return {
    environment,
    tracks,
    stream,
    createdBlobs,
    createdUrls,
    revokedUrls,
    timers,
    getRecorder: () => recorderHolder.current,
    getUserMediaCalls: () => getUserMediaCalls,
    runTimers: () => {
      const entries = [...timers.entries()];
      timers.clear();
      for (const [, timer] of entries) timer.handler();
    },
  };
}

describe("Pronunciation recording lifecycle", () => {
  test("reports unsupported browser APIs without requesting the microphone", async () => {
    let calls = 0;
    const controller = new AudioRecordingController({
      environment: {
        getUserMedia: async () => {
          calls += 1;
          throw new Error("should not run");
        },
        MediaRecorder: null,
      },
    });
    const support = detectRecordingSupport({ MediaRecorder: null, getUserMedia: null });
    assert.equal(support.supported, false);
    assert.equal(support.reason?.code, "unsupported");

    const harness = createHarness();
    assert.equal(
      detectRecordingSupport({ ...harness.environment, getUserMedia: null }).supported,
      false,
    );
    assert.equal(
      detectRecordingSupport({ ...harness.environment, MediaRecorder: null }).supported,
      false,
    );

    assert.equal(await controller.start(), false);
    assert.equal(controller.getSnapshot().status, "error");
    assert.equal(controller.getSnapshot().error?.code, "unsupported");
    assert.equal(calls, 0);
    controller.dispose();
  });

  test("maps permission rejection and missing microphone errors", async () => {
    const deniedHarness = createHarness({
      getUserMedia: async () => {
        throw Object.assign(new Error("denied"), { name: "NotAllowedError" });
      },
    });
    const denied = new AudioRecordingController({ environment: deniedHarness.environment });
    assert.equal(await denied.start(), false);
    assert.equal(denied.getSnapshot().status, "error");
    assert.equal(denied.getSnapshot().error?.code, "permission-denied");
    assert.equal(deniedHarness.getRecorder(), null);
    denied.dispose();

    const missingHarness = createHarness({
      getUserMedia: async () => {
        throw Object.assign(new Error("no microphone"), { name: "NotFoundError" });
      },
    });
    const missing = new AudioRecordingController({ environment: missingHarness.environment });
    assert.equal(await missing.start(), false);
    assert.equal(missing.getSnapshot().error?.code, "microphone-unavailable");
    missing.dispose();
  });

  test("starts, stops, negotiates MIME and releases tracks", async () => {
    const harness = createHarness({ supportedMimes: ["audio/mp4"] });
    let now = 1_000;
    const controller = new AudioRecordingController({
      environment: harness.environment,
      now: () => now,
    });

    assert.equal(await controller.start(), true);
    const recorder = harness.getRecorder();
    assert.ok(recorder);
    assert.equal(recorder.requestedMimeType, "audio/mp4");
    assert.equal(controller.getSnapshot().status, "recording");
    assert.equal(harness.timers.size, 1);
    assert.equal([...harness.timers.values()][0].delay, MAX_RECORDING_MS);

    now = 1_750;
    controller.stop();
    assert.equal(controller.getSnapshot().status, "stopping");
    assert.equal(harness.timers.size, 0);

    recorder.flushStop();
    const snapshot = controller.getSnapshot();
    assert.equal(snapshot.status, "ready");
    assert.equal(snapshot.error, null);
    assert.equal(snapshot.result?.mimeType, "audio/mp4");
    assert.equal(snapshot.result?.blob.type, "audio/mp4");
    assert.equal(snapshot.result?.durationMs, 750);
    assert.equal(snapshot.result?.url, harness.createdUrls[0]);
    assert.equal(harness.tracks[0].stopped, 1);
    assert.deepEqual(harness.revokedUrls, []);

    const url = snapshot.result!.url;
    controller.reset();
    assert.equal(controller.getSnapshot().status, "idle");
    assert.equal(controller.getSnapshot().result, null);
    assert.deepEqual(harness.revokedUrls, [url]);
    controller.dispose();
  });

  test("uses the browser default MIME type when no candidate is reported supported", async () => {
    const harness = createHarness({ supportedMimes: [] });
    const controller = new AudioRecordingController({ environment: harness.environment });
    assert.equal(await controller.start(), true);
    const recorder = harness.getRecorder();
    assert.ok(recorder);
    assert.equal(recorder.requestedMimeType, null);
    controller.stop();
    recorder.flushStop();
    assert.equal(controller.getSnapshot().result?.mimeType, "audio/browser-default");
    assert.equal(controller.getSnapshot().result?.blob.type, "audio/browser-default");
    controller.dispose();
  });

  test("automatically stops at the maximum recording duration", async () => {
    const harness = createHarness();
    let now = 0;
    const controller = new AudioRecordingController({
      environment: harness.environment,
      now: () => now,
    });
    assert.equal(await controller.start(), true);
    const recorder = harness.getRecorder();
    assert.ok(recorder);

    now = MAX_RECORDING_MS;
    harness.runTimers();
    assert.equal(controller.getSnapshot().status, "stopping");
    recorder.flushStop();
    assert.equal(controller.getSnapshot().status, "ready");
    assert.equal(controller.getSnapshot().result?.durationMs, MAX_RECORDING_MS);
    controller.dispose();
  });

  test("prevents multiple simultaneous start attempts", async () => {
    let resolvePermission!: (stream: MediaStreamLike) => void;
    const pending = new Promise<MediaStreamLike>((resolve) => {
      resolvePermission = resolve;
    });
    const harness = createHarness({ getUserMedia: () => pending });
    const controller = new AudioRecordingController({ environment: harness.environment });

    const first = controller.start();
    assert.equal(controller.getSnapshot().status, "requesting");
    assert.equal(await controller.start(), false);
    assert.equal(harness.getUserMediaCalls(), 1);

    resolvePermission(harness.stream);
    assert.equal(await first, true);
    assert.equal(await controller.start(), false);
    assert.equal(harness.getUserMediaCalls(), 1);
    controller.dispose();
  });

  test("cleans up recorder and tracks after a recorder error", async () => {
    const harness = createHarness();
    const controller = new AudioRecordingController({ environment: harness.environment });
    assert.equal(await controller.start(), true);
    const recorder = harness.getRecorder();
    assert.ok(recorder);

    recorder.emitError("NotReadableError");
    const snapshot = controller.getSnapshot();
    assert.equal(snapshot.status, "error");
    assert.equal(snapshot.error?.code, "microphone-unavailable");
    assert.equal(snapshot.result, null);
    assert.equal(recorder.state, "inactive");
    assert.equal(harness.tracks[0].stopped, 1);
    assert.equal(harness.timers.size, 0);
    controller.dispose();
  });

  test("cleans up when MediaRecorder.start throws", async () => {
    const harness = createHarness({ throwOnStart: true });
    const controller = new AudioRecordingController({ environment: harness.environment });
    assert.equal(await controller.start(), false);
    assert.equal(controller.getSnapshot().status, "error");
    assert.equal(controller.getSnapshot().error?.code, "recording-failed");
    assert.equal(harness.tracks[0].stopped, 1);
    assert.equal(harness.timers.size, 0);
    controller.dispose();
  });

  test("reports interruption when the microphone track ends unexpectedly", async () => {
    const harness = createHarness();
    const controller = new AudioRecordingController({ environment: harness.environment });
    assert.equal(await controller.start(), true);
    harness.tracks[0].emitEnded();
    assert.equal(controller.getSnapshot().status, "error");
    assert.equal(controller.getSnapshot().error?.code, "interrupted");
    assert.equal(harness.tracks[0].stopped, 1);
    controller.dispose();
  });

  test("releases the microphone on reset and ignores late permission resolution", async () => {
    let resolvePermission!: (stream: MediaStreamLike) => void;
    const pending = new Promise<MediaStreamLike>((resolve) => {
      resolvePermission = resolve;
    });
    const harness = createHarness({ getUserMedia: () => pending });
    const controller = new AudioRecordingController({ environment: harness.environment });

    const startPromise = controller.start();
    assert.equal(controller.getSnapshot().status, "requesting");
    controller.reset();
    assert.equal(controller.getSnapshot().status, "idle");

    resolvePermission(harness.stream);
    assert.equal(await startPromise, false);
    assert.equal(harness.tracks[0].stopped, 1);
    assert.equal(harness.getRecorder(), null);
    assert.equal(controller.getSnapshot().status, "idle");
    controller.dispose();
  });

  test("releases resources when disposed while recording", async () => {
    const harness = createHarness();
    const controller = new AudioRecordingController({ environment: harness.environment });
    assert.equal(await controller.start(), true);
    const recorder = harness.getRecorder();
    assert.ok(recorder);

    controller.dispose();
    assert.equal(recorder.state, "inactive");
    assert.equal(harness.tracks[0].stopped, 1);
    assert.equal(controller.getSnapshot().status, "idle");
    assert.equal(controller.getSnapshot().result, null);
    assert.equal(harness.timers.size, 0);
    assert.equal(await controller.start(), false);
  });

  test("revokes previous and final blob URLs cleanly", async () => {
    const harness = createHarness();
    const controller = new AudioRecordingController({ environment: harness.environment });

    assert.equal(await controller.start(), true);
    controller.stop();
    harness.getRecorder()?.flushStop();
    const firstUrl = controller.getSnapshot().result!.url;

    assert.equal(await controller.start(), true);
    assert.deepEqual(harness.revokedUrls, [firstUrl]);
    controller.stop();
    harness.getRecorder()?.flushStop();
    const secondUrl = controller.getSnapshot().result!.url;
    assert.notEqual(secondUrl, firstUrl);

    controller.reset();
    controller.reset();
    assert.deepEqual(harness.revokedUrls, [firstUrl, secondUrl]);
    controller.dispose();
  });
});

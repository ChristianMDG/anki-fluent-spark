export const MAX_RECORDING_SECONDS = 30;
export const MAX_RECORDING_MS = MAX_RECORDING_SECONDS * 1000;

/**
 * Ordered by preference. `MediaRecorder.isTypeSupported` is used to pick the
 * first format the browser can actually encode, instead of assuming WebM.
 */
export const RECORDING_MIME_CANDIDATES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/mp4;codecs=mp4a.40.2",
  "audio/mp4",
  "audio/ogg;codecs=opus",
  "audio/ogg",
] as const;

export interface MediaTrackLike {
  stop: () => void;
  addEventListener?: (type: "ended", listener: () => void) => void;
  removeEventListener?: (type: "ended", listener: () => void) => void;
}

export interface MediaStreamLike {
  getTracks: () => MediaTrackLike[];
  getAudioTracks?: () => MediaTrackLike[];
}

export interface BlobEventLike {
  data: Blob;
}

export interface RecorderErrorEventLike {
  error?: unknown;
}

export interface MediaRecorderLike {
  readonly state: "inactive" | "recording" | "paused";
  readonly mimeType?: string;
  ondataavailable: ((event: BlobEventLike) => void) | null;
  onstop: (() => void) | null;
  onerror: ((event: RecorderErrorEventLike) => void) | null;
  start: () => void;
  stop: () => void;
}

export interface MediaRecorderCtorLike {
  new (stream: MediaStreamLike, options?: { mimeType?: string }): MediaRecorderLike;
  isTypeSupported?: (mimeType: string) => boolean;
}

export interface RecorderEnvironment {
  getUserMedia: ((constraints: MediaStreamConstraints) => Promise<MediaStreamLike>) | null;
  MediaRecorder: MediaRecorderCtorLike | null;
  createObjectURL: ((blob: Blob) => string) | null;
  revokeObjectURL: ((url: string) => void) | null;
  setTimeout: (handler: () => void, timeout: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

export type RecorderEnvironmentOverrides = Partial<RecorderEnvironment>;

export type RecordingErrorCode =
  | "unsupported"
  | "permission-denied"
  | "microphone-unavailable"
  | "interrupted"
  | "recording-failed";

export interface RecordingFailure {
  code: RecordingErrorCode;
  message: string;
}

export type RecorderStatus = "idle" | "requesting" | "recording" | "stopping" | "ready" | "error";

export interface RecordingResult {
  blob: Blob;
  url: string;
  mimeType: string;
  durationMs: number;
}

export interface RecorderSnapshot {
  status: RecorderStatus;
  error: RecordingFailure | null;
  result: RecordingResult | null;
}

export interface RecordingSupport {
  supported: boolean;
  mimeType: string | null;
  reason: RecordingFailure | null;
}

export type RecorderListener = (snapshot: RecorderSnapshot) => void;

const ERROR_MESSAGES: Record<RecordingErrorCode, string> = {
  unsupported:
    "Audio recording is not supported in this browser. You can still listen to the reference word.",
  "permission-denied":
    "Microphone access was denied. Allow microphone access in your browser settings, then try again.",
  "microphone-unavailable":
    "No usable microphone is available, or it is busy in another app. Check your microphone and try again.",
  interrupted: "Recording was interrupted because the microphone became unavailable. Try again.",
  "recording-failed": "Recording failed. Check your microphone and try again.",
};

function recordingFailure(code: RecordingErrorCode): RecordingFailure {
  return { code, message: ERROR_MESSAGES[code] };
}

function resolveEnvironment(overrides: RecorderEnvironmentOverrides = {}): RecorderEnvironment {
  const has = (key: keyof RecorderEnvironment) =>
    Object.prototype.hasOwnProperty.call(overrides, key);
  const nav = typeof navigator !== "undefined" ? navigator : undefined;
  const mediaDevices = nav?.mediaDevices;
  const defaultGetUserMedia = mediaDevices?.getUserMedia
    ? (mediaDevices.getUserMedia.bind(
        mediaDevices,
      ) as unknown as RecorderEnvironment["getUserMedia"])
    : null;
  const defaultRecorder =
    typeof MediaRecorder !== "undefined"
      ? (MediaRecorder as unknown as MediaRecorderCtorLike)
      : null;
  const defaultCreateObjectUrl =
    typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
      ? URL.createObjectURL.bind(URL)
      : null;
  const defaultRevokeObjectUrl =
    typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function"
      ? URL.revokeObjectURL.bind(URL)
      : null;

  return {
    getUserMedia: has("getUserMedia") ? (overrides.getUserMedia ?? null) : defaultGetUserMedia,
    MediaRecorder: has("MediaRecorder") ? (overrides.MediaRecorder ?? null) : defaultRecorder,
    createObjectURL: has("createObjectURL")
      ? (overrides.createObjectURL ?? null)
      : defaultCreateObjectUrl,
    revokeObjectURL: has("revokeObjectURL")
      ? (overrides.revokeObjectURL ?? null)
      : defaultRevokeObjectUrl,
    setTimeout:
      has("setTimeout") && overrides.setTimeout
        ? overrides.setTimeout
        : (handler, timeout) => globalThis.setTimeout(handler, timeout) as unknown,
    clearTimeout:
      has("clearTimeout") && overrides.clearTimeout
        ? overrides.clearTimeout
        : (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
}

export function negotiateRecordingMimeType(ctor: MediaRecorderCtorLike): string | null {
  if (typeof ctor.isTypeSupported !== "function") return null;
  for (const candidate of RECORDING_MIME_CANDIDATES) {
    try {
      if (ctor.isTypeSupported(candidate)) return candidate;
    } catch {
      // Ignore a throwing probe and try the next supported candidate.
    }
  }
  return null;
}

function supportForEnvironment(environment: RecorderEnvironment): RecordingSupport {
  if (
    !environment.getUserMedia ||
    !environment.MediaRecorder ||
    !environment.createObjectURL ||
    !environment.revokeObjectURL
  ) {
    return {
      supported: false,
      mimeType: null,
      reason: recordingFailure("unsupported"),
    };
  }
  return {
    supported: true,
    mimeType: negotiateRecordingMimeType(environment.MediaRecorder),
    reason: null,
  };
}

export function detectRecordingSupport(
  overrides: RecorderEnvironmentOverrides = {},
): RecordingSupport {
  return supportForEnvironment(resolveEnvironment(overrides));
}

function errorName(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  if ("name" in error) {
    const name = (error as { name?: unknown }).name;
    if (typeof name === "string") return name;
  }
  return null;
}

export function classifyRecordingError(error: unknown): RecordingFailure {
  const name = errorName(error);
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") {
    return recordingFailure("permission-denied");
  }
  if (
    name === "NotFoundError" ||
    name === "DevicesNotFoundError" ||
    name === "OverconstrainedError" ||
    name === "NotReadableError" ||
    name === "TrackStartError"
  ) {
    return recordingFailure("microphone-unavailable");
  }
  if (name === "AbortError") return recordingFailure("interrupted");
  if (name === "NotSupportedError") return recordingFailure("unsupported");
  return recordingFailure("recording-failed");
}

function stopStreamTracks(stream: MediaStreamLike | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Continue releasing the remaining tracks.
    }
  }
}

interface TrackBinding {
  track: MediaTrackLike;
  handler: () => void;
}

export interface AudioRecordingControllerOptions {
  environment?: RecorderEnvironmentOverrides;
  maxDurationMs?: number;
  now?: () => number;
}

/**
 * Framework-agnostic microphone recording controller.
 *
 * It owns the MediaStream, MediaRecorder, object URL and timers so callers can
 * subscribe to explicit state transitions and guarantee cleanup on reset or
 * disposal. All browser APIs are injectable for tests.
 */
export class AudioRecordingController {
  private readonly env: RecorderEnvironment;
  private readonly maxDurationMs: number;
  private readonly now: () => number;
  private readonly listeners = new Set<RecorderListener>();
  private snapshot: RecorderSnapshot = { status: "idle", error: null, result: null };
  private stream: MediaStreamLike | null = null;
  private recorder: MediaRecorderLike | null = null;
  private chunks: Blob[] = [];
  private trackBindings: TrackBinding[] = [];
  private maxTimer: unknown = null;
  private epoch = 0;
  private disposed = false;
  private stopRequested = false;
  private startedAt = 0;
  private negotiatedMimeType: string | null = null;

  constructor(options: AudioRecordingControllerOptions = {}) {
    this.env = resolveEnvironment(options.environment);
    this.maxDurationMs = options.maxDurationMs ?? MAX_RECORDING_MS;
    this.now = options.now ?? (() => Date.now());
  }

  subscribe = (listener: RecorderListener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): RecorderSnapshot => this.snapshot;

  start = async (): Promise<boolean> => {
    if (this.disposed) return false;
    if (
      this.snapshot.status === "requesting" ||
      this.snapshot.status === "recording" ||
      this.snapshot.status === "stopping"
    ) {
      return false;
    }

    const support = supportForEnvironment(this.env);
    if (!support.supported) {
      this.discardCurrentResultUrl();
      this.update({
        status: "error",
        error: support.reason ?? recordingFailure("unsupported"),
        result: null,
      });
      return false;
    }

    const epoch = ++this.epoch;
    this.discardCurrentResultUrl();
    this.chunks = [];
    this.stopRequested = false;
    this.negotiatedMimeType = support.mimeType;
    this.update({ status: "requesting", error: null, result: null });

    let stream: MediaStreamLike;
    try {
      stream = await this.env.getUserMedia!({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
    } catch (error) {
      if (epoch !== this.epoch || this.disposed) return false;
      this.update({
        status: "error",
        error: classifyRecordingError(error),
        result: null,
      });
      return false;
    }

    if (epoch !== this.epoch || this.disposed) {
      stopStreamTracks(stream);
      return false;
    }

    this.stream = stream;
    this.bindTrackInterruptions(stream, epoch);

    let recorder: MediaRecorderLike;
    try {
      const options = support.mimeType ? { mimeType: support.mimeType } : undefined;
      recorder = new this.env.MediaRecorder!(stream, options);
    } catch (error) {
      if (epoch === this.epoch && !this.disposed) {
        this.cleanupMedia();
        this.update({
          status: "error",
          error: classifyRecordingError(error),
          result: null,
        });
      } else {
        this.cleanupMedia();
      }
      return false;
    }

    if (epoch !== this.epoch || this.disposed) {
      this.cleanupMedia();
      return false;
    }

    this.recorder = recorder;
    recorder.ondataavailable = (event) => {
      if (epoch !== this.epoch || this.disposed) return;
      if (event.data && event.data.size > 0) this.chunks.push(event.data);
    };
    recorder.onerror = (event) => {
      if (epoch !== this.epoch || this.disposed) return;
      this.fail(classifyRecordingError(event?.error ?? event));
    };
    recorder.onstop = () => {
      if (epoch !== this.epoch || this.disposed) return;
      this.handleRecorderStop();
    };

    try {
      recorder.start();
    } catch (error) {
      if (epoch === this.epoch && !this.disposed) {
        this.cleanupMedia();
        this.update({
          status: "error",
          error: classifyRecordingError(error),
          result: null,
        });
      } else {
        this.cleanupMedia();
      }
      return false;
    }

    if (epoch !== this.epoch || this.disposed) {
      this.cleanupMedia();
      return false;
    }

    this.startedAt = this.now();
    this.update({ status: "recording", error: null, result: null });
    this.maxTimer = this.env.setTimeout(() => {
      this.maxTimer = null;
      if (epoch === this.epoch && !this.disposed && this.snapshot.status === "recording") {
        this.stop();
      }
    }, this.maxDurationMs);
    return true;
  };

  stop = (): void => {
    if (this.snapshot.status !== "recording") return;
    this.clearMaxTimer();
    const recorder = this.recorder;
    if (!recorder || recorder.state === "inactive") {
      this.fail(recordingFailure("interrupted"));
      return;
    }
    this.stopRequested = true;
    this.update({ status: "stopping", error: null });
    try {
      recorder.stop();
    } catch (error) {
      this.clearMaxTimer();
      this.chunks = [];
      this.stopRequested = false;
      this.cleanupMedia();
      if (!this.disposed) {
        this.update({
          status: "error",
          error: classifyRecordingError(error),
          result: null,
        });
      }
    }
  };

  reset = (): void => {
    if (this.disposed) return;
    this.resetInternal(true);
  };

  dispose = (): void => {
    if (this.disposed) return;
    this.disposed = true;
    this.resetInternal(false);
    this.listeners.clear();
  };

  private update(patch: Partial<RecorderSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of [...this.listeners]) listener(this.snapshot);
  }

  private resetInternal(notify: boolean): void {
    this.epoch += 1;
    this.clearMaxTimer();
    this.stopRequested = false;
    this.chunks = [];
    this.negotiatedMimeType = null;
    this.cleanupMedia();
    this.discardCurrentResultUrl();
    if (!notify) {
      this.snapshot = { status: "idle", error: null, result: null };
      return;
    }
    if (
      this.snapshot.status !== "idle" ||
      this.snapshot.error !== null ||
      this.snapshot.result !== null
    ) {
      this.update({ status: "idle", error: null, result: null });
    }
  }

  private discardCurrentResultUrl(): void {
    const url = this.snapshot.result?.url;
    if (url) this.env.revokeObjectURL?.(url);
  }

  private clearMaxTimer(): void {
    if (this.maxTimer !== null) {
      this.env.clearTimeout(this.maxTimer);
      this.maxTimer = null;
    }
  }

  private bindTrackInterruptions(stream: MediaStreamLike, epoch: number): void {
    const tracks = stream.getAudioTracks ? stream.getAudioTracks() : stream.getTracks();
    for (const track of tracks) {
      if (typeof track.addEventListener !== "function") continue;
      const handler = () => {
        if (epoch !== this.epoch || this.disposed) return;
        if (this.snapshot.status === "recording" || this.snapshot.status === "stopping") {
          this.fail(recordingFailure("interrupted"));
        }
      };
      track.addEventListener("ended", handler);
      this.trackBindings.push({ track, handler });
    }
  }

  private cleanupMedia(): void {
    for (const { track, handler } of this.trackBindings) {
      try {
        track.removeEventListener?.("ended", handler);
      } catch {
        // Ignore listener cleanup errors.
      }
    }
    this.trackBindings = [];

    const recorder = this.recorder;
    this.recorder = null;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onerror = null;
      recorder.onstop = null;
      if (recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          // The stream tracks are still released below.
        }
      }
    }

    const stream = this.stream;
    this.stream = null;
    stopStreamTracks(stream);
  }

  private fail(failure: RecordingFailure): void {
    this.epoch += 1;
    this.clearMaxTimer();
    this.chunks = [];
    this.stopRequested = false;
    this.cleanupMedia();
    this.discardCurrentResultUrl();
    if (!this.disposed) {
      this.update({ status: "error", error: failure, result: null });
    }
  }

  private handleRecorderStop(): void {
    const recorder = this.recorder;
    const wasRequested = this.stopRequested;
    const mimeType =
      recorder?.mimeType ||
      this.negotiatedMimeType ||
      this.chunks.find((chunk) => chunk.type)?.type ||
      "audio/webm";
    const durationMs = Math.max(0, this.now() - this.startedAt);
    const chunks = this.chunks;
    this.chunks = [];
    this.stopRequested = false;
    this.clearMaxTimer();
    this.cleanupMedia();

    if (!wasRequested) {
      this.discardCurrentResultUrl();
      this.update({
        status: "error",
        error: recordingFailure("interrupted"),
        result: null,
      });
      return;
    }

    if (chunks.length === 0) {
      this.update({
        status: "error",
        error: recordingFailure("recording-failed"),
        result: null,
      });
      return;
    }

    const blob = new Blob(chunks, { type: mimeType });
    let url: string;
    try {
      url = this.env.createObjectURL!(blob);
    } catch (error) {
      this.update({
        status: "error",
        error: classifyRecordingError(error),
        result: null,
      });
      return;
    }

    this.update({
      status: "ready",
      error: null,
      result: { blob, url, mimeType, durationMs },
    });
  }
}

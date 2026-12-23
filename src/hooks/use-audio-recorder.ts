import { useEffect, useRef, useSyncExternalStore } from "react";
import {
  AudioRecordingController,
  type RecorderEnvironmentOverrides,
  type RecorderSnapshot,
} from "@/lib/audio-recorder";

export interface UseAudioRecorderResult extends RecorderSnapshot {
  start: () => Promise<boolean>;
  stop: () => void;
  reset: () => void;
}

/**
 * React adapter around AudioRecordingController. Cleanup resets the controller
 * on unmount (including StrictMode effect re-runs) so microphone tracks and
 * object URLs never outlive the session.
 */
export function useAudioRecorder(
  environment?: RecorderEnvironmentOverrides,
): UseAudioRecorderResult {
  const controllerRef = useRef<AudioRecordingController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = new AudioRecordingController({ environment });
  }
  const controller = controllerRef.current;
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );

  useEffect(() => {
    return () => {
      controller.reset();
    };
  }, [controller]);

  return {
    ...snapshot,
    start: controller.start,
    stop: controller.stop,
    reset: controller.reset,
  };
}

import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Mic, Square, Play, Save, RotateCcw, ChevronDown, X, Loader2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useVideoPlayer } from "@/lib/video-player-context";
import { getSpeechRecognitionCtor, type SpeechRecognitionLike } from "@/lib/speech";
import { supabase } from "@/integrations/supabase/client";

// Heavy chart (recharts + pitch analysis) is code-split and loaded on demand.
const PitchContourChart = lazy(() =>
  import("@/components/fluency/PitchContourChart").then((m) => ({
    default: m.PitchContourChart,
  })),
);
import {
  alignWords, formatSegmentTime, isValidSegment, lastEightSeconds, MAX_REFERENCE_BYTES,
  recordingLimit, rhythmDescription, sameSegment, segmentWav, speechDuration,
} from "@/lib/shadowing-compare";

type Phase = "idle" | "preview" | "count-in" | "recording" | "analyzing";
type Take = {
  blob: Blob; url: string; duration: number; speechSeconds: number | null;
  start: number | null; end: number | null; target: string; transcript: string;
  reference: Blob | null; referenceNote: string; mode: "echo" | "simultaneous";
};
type CaptureVideo = HTMLVideoElement & { captureStream?: () => MediaStream; mozCaptureStream?: () => MediaStream };

async function decodedSpeechDuration(blob: Blob): Promise<number | null> {
  const context = new AudioContext();
  try {
    const buffer = await context.decodeAudioData(await blob.arrayBuffer());
    return speechDuration(buffer.getChannelData(0), buffer.sampleRate);
  } finally { void context.close(); }
}

/** Only fetch a whole reference if its declared size is known and <=50 MB, then enforce that cap while reading. */
async function smallReference(url: string, start: number, end: number, signal: AbortSignal): Promise<Blob | null> {
  const head = await fetch(url, { method: "HEAD", signal });
  const size = Number(head.headers.get("content-length"));
  if (!head.ok || !size || size > MAX_REFERENCE_BYTES) return null;
  const response = await fetch(url, { signal });
  if (!response.ok || !response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let bytes = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > MAX_REFERENCE_BYTES) { await reader.cancel(); return null; }
      chunks.push(new Uint8Array(next.value));
    }
  } finally { reader.releaseLock(); }
  const context = new AudioContext();
  try {
    const audio = await context.decodeAudioData(await new Blob(chunks).arrayBuffer());
    return segmentWav(audio, start, end);
  } finally { void context.close(); }
}

export function ShadowingComparePanel() {
  const player = useVideoPlayer();
  const video = player.video;
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState<number | null>(null);
  const [end, setEnd] = useState<number | null>(null);
  const [mode, setMode] = useState<"echo" | "simultaneous">("echo");
  const [target, setTarget] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [countIn, setCountIn] = useState(3);
  const [elapsed, setElapsed] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const [speechNote, setSpeechNote] = useState<string | null>(null);
  const [take, setTake] = useState<Take | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [addingNotes, setAddingNotes] = useState(false);
  const [notesAdded, setNotesAdded] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const referenceRecorderRef = useRef<MediaRecorder | null>(null);
  const referenceStreamRef = useRef<MediaStream | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const operationRef = useRef<AbortController | null>(null);
  const epochRef = useRef(0);
  const resultUrlRef = useRef<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const sessionIdsRef = useRef(new Map<string, string>());
  const persistedRef = useRef<{ sessionId: string; recordingId: string } | null>(null);
  const free = video?.source_type === "facebook";
  const valid = isValidSegment(start, end);
  const busy = phase !== "idle";

  const cleanup = useCallback(() => {
    epochRef.current++;
    operationRef.current?.abort();
    operationRef.current = null;
    if (timerRef.current) clearInterval(timerRef.current);
    if (stopTimerRef.current) clearTimeout(stopTimerRef.current);
    timerRef.current = null; stopTimerRef.current = null;
    if (recorderRef.current) {
      recorderRef.current.onstop = null;
      recorderRef.current.ondataavailable = null;
      if (recorderRef.current.state !== "inactive") recorderRef.current.stop();
    }
    if (referenceRecorderRef.current?.state !== "inactive") referenceRecorderRef.current?.stop();
    referenceRecorderRef.current = null;
    recorderRef.current = null;
    streamRef.current?.getTracks().forEach(track => track.stop()); streamRef.current = null;
    referenceStreamRef.current?.getTracks().forEach(track => track.stop()); referenceStreamRef.current = null;
    recognitionRef.current?.abort(); recognitionRef.current = null;
    audioRef.current?.pause();
    player.cancelSegment();
    if (resultUrlRef.current) URL.revokeObjectURL(resultUrlRef.current);
    resultUrlRef.current = null;
  }, [player.cancelSegment]);

  useEffect(() => {
    cleanup(); setOpen(false); setStart(null); setEnd(null); setTake(null); setTarget("");
    setPhase("idle"); setMessage(null); setSpeechNote(null); setSaved(false); persistedRef.current = null;
    return cleanup;
  }, [video?.id, cleanup]);

  const close = () => { cleanup(); setOpen(false); setTake(null); setPhase("idle"); setMessage(null); };
  const attempts = useQuery({
    queryKey: ["shadowing-attempts", video?.id, start, end],
    enabled: open && !!video && (free || valid),
    queryFn: async () => {
      if (!video) return [];
      let query = supabase.from("fluency_recordings").select("id,created_at,accuracy,rhythm_ratio,segment_start,segment_end,storage_path")
        .eq("exercise_type", "shadow").eq("source_video_id", video.id).order("created_at", { ascending: false });
      if (free) query = query.is("segment_start", null).is("segment_end", null);
      else if (start !== null && end !== null) query = query.gte("segment_start", start - 0.5).lte("segment_start", start + 0.5).gte("segment_end", end - 0.5).lte("segment_end", end + 0.5);
      const { data, error } = await query;
      if (error) throw error;
      return (data ?? []).filter(row => sameSegment(row.segment_start, start) && sameSegment(row.segment_end, end));
    },
  });
  const comparison = useMemo(() => take?.target && take.transcript ? alignWords(take.target, take.transcript) : null, [take]);
  const ratio = take?.speechSeconds && take.start !== null && take.end !== null ? take.speechSeconds / (take.end - take.start) : null;

  function mark(which: "start" | "end") {
    const time = player.getCurrentTime();
    if (time === null) return setMessage("Play the video briefly so its current time is available.");
    setMessage(null);
    if (which === "start") setStart(time); else setEnd(time);
  }
  function useLastEight() {
    const time = player.getCurrentTime();
    const segment = time === null ? null : lastEightSeconds(time);
    if (!segment) return setMessage("Play at least 8 seconds before using this shortcut.");
    setStart(segment.start); setEnd(segment.end); setMessage(null);
  }
  async function preview() {
    if (start === null || end === null || !valid) return;
    const epoch = epochRef.current;
    setPhase("preview"); setMessage(null);
    const ok = await player.playSegment(start, end);
    if (epoch !== epochRef.current) return;
    setPhase("idle");
    if (!ok) setMessage("The segment could not play. Check that the video is ready and the end is within its duration.");
  }

  function stopRecording() {
    if (timerRef.current) clearInterval(timerRef.current);
    if (stopTimerRef.current) clearTimeout(stopTimerRef.current);
    recognitionRef.current?.stop();
    if (recorderRef.current?.state !== "inactive") recorderRef.current?.stop();
    if (!free) player.cancelSegment();
  }
  function delay(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const abort = () => { clearTimeout(timer); reject(new DOMException("Cancelled", "AbortError")); };
      const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, ms);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
  }

  async function originalWithCapture(segmentStart: number, segmentEnd: number, signal: AbortSignal): Promise<{ blob: Blob | null; note: string }> {
    let capture: MediaRecorder | null = null;
    const chunks: Blob[] = [];
    let captured: Promise<Blob> | null = null;
    if (video?.source_type === "upload") {
      try {
        const el = player.getUploadElement() as CaptureVideo | null;
        const fullStream = el?.captureStream?.() ?? el?.mozCaptureStream?.();
        if (fullStream && fullStream.getAudioTracks().length > 0) {
          const stream = new MediaStream(fullStream.getAudioTracks());
          fullStream.getVideoTracks().forEach(track => track.stop());
          referenceStreamRef.current = stream;
          capture = new MediaRecorder(stream, { mimeType: "audio/webm" });
          referenceRecorderRef.current = capture;
          captured = new Promise(resolve => {
            if (!capture) return;
            capture.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
            capture.onstop = () => { stream.getTracks().forEach(track => track.stop()); resolve(new Blob(chunks, { type: "audio/webm" })); };
          });
          capture.start();
        } else fullStream?.getTracks().forEach(track => track.stop());
      } catch { /* Reference capture may be blocked by the browser. */ }
    }
    const played = await player.playSegment(segmentStart, segmentEnd);
    if (capture && capture.state !== "inactive") capture.stop();
    if (signal.aborted) throw new DOMException("Cancelled", "AbortError");
    if (!played) throw new Error("The original segment could not play. Check the segment bounds and video readiness.");
    if (video?.source_type !== "upload") return { blob: null, note: "Reference audio isn't accessible for embedded videos." };
    if (captured) {
      try {
        const blob = await captured;
        const { analyzePitchContour } = await import("@/lib/pitch-analyzer");
        const pitch = await analyzePitchContour(blob);
        if (pitch.validPointCount >= 3) return { blob, note: "Reference audio captured from this segment." };
      } catch { /* Try only the size-bounded fallback. */ }
    }
    if (player.uploadedUrl) {
      try {
        const blob = await smallReference(player.uploadedUrl, segmentStart, segmentEnd, signal);
        const { analyzePitchContour } = await import("@/lib/pitch-analyzer");
        if (blob && (await analyzePitchContour(blob)).validPointCount >= 3) return { blob, note: "Reference audio extracted using the small-file fallback (50 MB maximum)." };
      } catch { /* Playback and recording remain available. */ }
    }
    return { blob: null, note: "Reference overlay unavailable: capture was blocked or quiet, or the file cannot use the 50 MB fallback." };
  }

  async function beginRecording() {
    if (!video || (!free && !valid)) return;
    if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) return setMessage("Audio recording is not supported in this browser. Try a browser with microphone recording support.");
    if (!MediaRecorder.isTypeSupported("audio/webm")) return setMessage("This browser cannot record WebM audio. Try Chrome, Edge, or Firefox.");
    cleanup();
    const epoch = epochRef.current;
    const controller = new AbortController(); operationRef.current = controller;
    setTake(null); setSaved(false); setNotesAdded(false); setMessage(null); setSpeechNote(null); setElapsed(0); persistedRef.current = null;
    const takeStart = free ? null : start, takeEnd = free ? null : end;
    const takeMode = mode;
    const takeTarget = target.trim();
    const transcriptParts = new Map<number, string>();
    let reference: { blob: Blob | null; note: string } = { blob: null, note: video.source_type === "upload" ? "Reference overlay is available after an Echo take." : "Reference audio isn't accessible for embedded videos." };
    try {
      setPhase("preview");
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      if (epoch !== epochRef.current) { stream.getTracks().forEach(track => track.stop()); return; }
      streamRef.current = stream;
      if (!free && takeMode === "echo" && takeStart !== null && takeEnd !== null) {
        reference = await originalWithCapture(takeStart, takeEnd, controller.signal);
        if (epoch !== epochRef.current) return;
        player.pause(); setPhase("count-in");
        for (let value = 3; value >= 1; value--) { setCountIn(value); await delay(1000, controller.signal); }
      }
      if (epoch !== epochRef.current) return;
      if (takeTarget && (free || takeMode === "echo")) {
        const Ctor = getSpeechRecognitionCtor();
        if (Ctor) {
          const recognition = new Ctor(); recognitionRef.current = recognition;
          recognition.lang = "en-US"; recognition.continuous = true; recognition.interimResults = true;
          recognition.onresult = event => {
            if (epoch !== epochRef.current) return;
            for (let index = event.resultIndex; index < event.results.length; index++) transcriptParts.set(index, event.results[index][0]?.transcript ?? "");
          };
          recognition.onerror = () => { if (epoch === epochRef.current) setSpeechNote("Speech recognition was unavailable. Your audio and rhythm comparison are still saved."); };
          try { recognition.start(); } catch { setSpeechNote("Speech recognition could not start. Audio recording still works."); }
        } else setSpeechNote("Speech recognition is not supported here. Audio recording and rhythm comparison still work.");
      } else if (takeTarget && takeMode === "simultaneous") setSpeechNote("Word recognition is skipped in Simultaneous mode to avoid transcribing the video.");
      const chunks: Blob[] = [];
      const recorder = new MediaRecorder(stream, { mimeType: "audio/webm" }); recorderRef.current = recorder;
      const startedAt = Date.now();
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onstop = () => {
        if (timerRef.current) clearInterval(timerRef.current);
        if (stopTimerRef.current) clearTimeout(stopTimerRef.current);
        recognitionRef.current?.stop();
        stream.getTracks().forEach(track => track.stop()); streamRef.current = null;
        if (epoch !== epochRef.current) return;
        setPhase("analyzing");
        const blob = new Blob(chunks, { type: "audio/webm" });
        const duration = (Date.now() - startedAt) / 1000;
        void (async () => {
          let speechSeconds: number | null = null;
          try { speechSeconds = await decodedSpeechDuration(blob); } catch { setSpeechNote("Rhythm analysis is unavailable for this recording; you can still listen and save it."); }
          await delay(400, controller.signal);
          if (epoch !== epochRef.current) return;
          const url = URL.createObjectURL(blob); resultUrlRef.current = url;
          setTake({ blob, url, duration, speechSeconds, start: takeStart, end: takeEnd, target: takeTarget, transcript: Array.from(transcriptParts.entries()).sort((a, b) => a[0] - b[0]).map(entry => entry[1]).join(" "), reference: reference.blob, referenceNote: reference.note, mode: takeMode });
          setPhase("idle");
        })().catch(() => { /* Closing the panel cancels analysis. */ });
      };
      recorder.start(); setPhase("recording");
      timerRef.current = setInterval(() => setElapsed((Date.now() - startedAt) / 1000), 200);
      const limit = takeStart !== null && takeEnd !== null ? recordingLimit(takeEnd - takeStart) : 60;
      stopTimerRef.current = setTimeout(stopRecording, limit * 1000);
      if (!free && takeMode === "simultaneous" && takeStart !== null && takeEnd !== null) {
        const ok = await player.playSegment(takeStart, takeEnd);
        if (epoch === epochRef.current) { if (!ok) setMessage("Segment playback stopped before completion. You can still listen to your take."); stopRecording(); }
      }
    } catch (error) {
      if (epoch !== epochRef.current) return;
      cleanup(); setPhase("idle");
      setMessage(error instanceof DOMException && error.name === "NotAllowedError" ? "Microphone access denied. Allow microphone access in your browser settings, then try again." : error instanceof Error ? error.message : "Recording could not start. Check your microphone and try again.");
    }
  }

  async function listen(kind: "original" | "you" | "both") {
    if (!take) return;
    audioRef.current?.pause();
    const epoch = epochRef.current;
    if (kind !== "you" && take.start !== null && take.end !== null) {
      setPhase("preview");
      const ok = await player.playSegment(take.start, take.end);
      if (epoch !== epochRef.current) return;
      setPhase("idle");
      if (!ok) return setMessage("Original playback could not finish. Check the video is ready.");
    } else if (!free) player.pause();
    if (kind !== "original") {
      const audio = audioRef.current;
      if (!audio) return;
      audio.currentTime = 0;
      try { await audio.play(); } catch { setMessage("Playback was blocked. Use the audio player's play button."); }
    }
  }

  async function save() {
    if (!video || !take || saving || saved) return;
    const epoch = epochRef.current;
    setSaving(true); setMessage(null);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Sign in before saving an attempt.");
      let sessionId = sessionIdsRef.current.get(video.id);
      if (!sessionId) {
        const { data, error } = await supabase.from("fluency_sessions").insert({ user_id: user.id, session_length: "quick", week_theme: "Shadowing", source_video_id: video.id }).select("id").single();
        if (error || !data) throw error ?? new Error("Could not create the session.");
        sessionId = data.id; sessionIdsRef.current.set(video.id, sessionId);
      }
      if (!persistedRef.current) {
        const path = `${user.id}/${sessionId}/${crypto.randomUUID()}.webm`;
        const upload = await supabase.storage.from("fluency-recordings").upload(path, take.blob, { contentType: "audio/webm" });
        if (upload.error) throw upload.error;
        const bounds = take.start !== null && take.end !== null ? `[${formatSegmentTime(take.start)}–${formatSegmentTime(take.end)}]` : "[free recording]";
        const { data, error } = await supabase.from("fluency_recordings").insert({
          user_id: user.id, session_id: sessionId, exercise_type: "shadow", week_theme: "Shadowing", source_video_id: video.id,
          prompt_text: `Shadow: ${video.title || "video"} ${bounds}`, storage_path: path, duration_seconds: Math.round(take.duration),
          segment_start: take.start, segment_end: take.end, target_text: take.target || null,
          accuracy: comparison?.accuracy ?? null, rhythm_ratio: ratio,
        }).select("id").single();
        if (error || !data) { await supabase.storage.from("fluency-recordings").remove([path]); throw error ?? new Error("Could not save the attempt."); }
        persistedRef.current = { sessionId, recordingId: data.id };
      }
      const completed = await supabase.from("fluency_sessions").update({ completed_at: new Date().toISOString() }).eq("id", sessionId);
      if (completed.error) throw new Error("Attempt saved, but session progress could not update. Press Save attempt again to retry without duplicating it.");
      for (const key of ["shadowing-attempts", "fluency-journal", "listen-vs-produce", "fluency-streak", "stats"]) void qc.invalidateQueries({ queryKey: [key] });
      if (epoch === epochRef.current) setSaved(true);
    } catch (error) { if (epoch === epochRef.current) setMessage(error instanceof Error ? error.message : "Could not save the attempt. Please try again."); }
    finally { setSaving(false); }
  }

  async function addMissedWords() {
    if (!comparison || !video || !take) return;
    setAddingNotes(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error("Sign in to add notes.");
      const words = [...new Set(comparison.words.filter(word => word.kind === "missed").map(word => word.word))];
      const { error } = await supabase.from("shadowing_notes").insert(words.map(word => ({ user_id: user.id, video_id: video.id, word, context: take.target })));
      if (error) throw error;
      void qc.invalidateQueries({ queryKey: ["shadowing_notes", video.id] }); setNotesAdded(true);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not add notes."); }
    finally { setAddingNotes(false); }
  }

  if (!video) return null;
  const latest = attempts.data?.[0];
  const first = attempts.data?.[attempts.data.length - 1];
  const accuracyTrend = latest?.accuracy !== null && latest?.accuracy !== undefined && first?.accuracy !== null && first?.accuracy !== undefined ? latest.accuracy - first.accuracy : null;

  return (
    <section className="shrink-0 pt-2" aria-label="Record and compare">
      <Button variant="outline" size="sm" aria-expanded={open} aria-controls="record-compare-content" disabled={saving} onClick={() => open ? close() : setOpen(true)}>
        <Mic /> Record & compare <ChevronDown className={open ? "rotate-180" : ""} />
      </Button>
      {open && <div id="record-compare-content" className="mt-3 border border-border bg-card rounded-lg p-4 space-y-4 text-foreground">
        <div className="flex items-center justify-between gap-3"><h2 className="text-base font-semibold">{free ? "Free recording" : "Record & compare"}</h2><Button variant="ghost" size="icon" aria-label="Close record and compare" disabled={saving} onClick={close}><X /></Button></div>
        {free ? <p className="text-xs text-muted-foreground">Facebook embeds cannot be controlled by the app. Play the video yourself, then record your repetition. Free takes stop after 60 seconds.</p> : <>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" disabled={busy || saving} onClick={() => mark("start")}>Set start</Button>
            <Button size="sm" variant="outline" disabled={busy || saving} onClick={() => mark("end")}>Set end</Button>
            <span className="text-sm tabular-nums">{start === null ? "–:––" : formatSegmentTime(start)} – {end === null ? "–:––" : formatSegmentTime(end)}</span>
            <Button size="sm" variant="ghost" disabled={busy || saving} onClick={useLastEight}>Use last 8 s</Button>
            <Button size="sm" variant="outline" disabled={!valid || busy || saving} onClick={preview}><Play /> Preview segment</Button>
          </div>
          {!valid && <p className="text-xs text-muted-foreground">Choose a segment between 3 and 20 seconds.</p>}
          <div role="group" aria-label="Recording mode" className="flex flex-wrap gap-2">
            <Button size="sm" variant={mode === "echo" ? "secondary" : "outline"} aria-pressed={mode === "echo"} disabled={busy || saving} onClick={() => setMode("echo")}>Echo</Button>
            <Button size="sm" variant={mode === "simultaneous" ? "secondary" : "outline"} aria-pressed={mode === "simultaneous"} disabled={busy || saving} onClick={() => setMode("simultaneous")}>Simultaneous</Button>
          </div>
          {mode === "simultaneous" && <p className="text-xs text-gold">Use headphones, otherwise the mic picks up the video.</p>}
        </>}
        <div><label htmlFor="shadowing-target" className="block text-xs text-muted-foreground mb-1">What is being said? (optional)</label><Input id="shadowing-target" value={target} onChange={event => setTarget(event.target.value)} disabled={busy || saving} maxLength={1200} placeholder="Target sentence…" /></div>
        {message && <p role="alert" className="text-sm text-gold">{message}</p>}
        {speechNote && <p className="text-xs text-muted-foreground">{speechNote}</p>}
        <div className="flex flex-wrap items-center gap-3">
          {phase === "recording" ? <Button onClick={stopRecording}><Square /> Stop recording · {formatSegmentTime(elapsed)}</Button> : <Button disabled={busy || saving || (!free && !valid)} onClick={beginRecording}><Mic /> {take ? "Record another take" : "Start recording"}</Button>}
          {busy && <span role="status" className="text-sm text-muted-foreground">{phase === "count-in" ? `Get ready… ${countIn}` : phase === "preview" ? "Playing / preparing segment…" : phase === "analyzing" ? "Analyzing your take…" : "Recording…"}</span>}
          {busy && phase !== "recording" && <Button variant="ghost" size="sm" onClick={() => { cleanup(); setPhase("idle"); }}>Cancel</Button>}
        </div>
        {take && <div className="space-y-4 border-t border-border pt-4">
          <h3 className="label-mono">Your take · {formatSegmentTime(take.duration)}</h3>
          <div className="flex flex-wrap gap-2">
            {!free && <Button size="sm" variant="outline" disabled={busy} onClick={() => listen("original")}><Play /> Original</Button>}
            <Button size="sm" variant="outline" disabled={busy} onClick={() => listen("you")}><Play /> You</Button>
            {!free && <Button size="sm" variant="outline" disabled={busy} onClick={() => listen("both")}><Play /> Original then you</Button>}
          </div>
          <audio ref={audioRef} src={take.url} controls className="w-full h-10" />
          <div className="space-y-1"><h3 className="label-mono">Rhythm</h3>
            {ratio !== null ? <><p className="text-sm">Duration ratio: ~{ratio.toFixed(1)}×</p><p className="text-xs text-muted-foreground">{rhythmDescription(ratio)} Compared with the full selected segment, including its pauses.</p></> : <p className="text-xs text-muted-foreground">{free ? "No reference timing is available for free recordings." : "No clear speech was detected, or rhythm analysis was unavailable."}</p>}
          </div>
          <Suspense fallback={<div className="glass-panel p-4 mt-3 text-xs text-muted-foreground">Loading pitch chart…</div>}>
            <PitchContourChart blob={take.blob} referenceBlob={take.reference} normalized framed={false} />
          </Suspense>
          <p className="text-xs text-muted-foreground">{take.referenceNote}</p>
          {comparison ? <div className="space-y-2">
            <h3 className="label-mono">Words recognized · {comparison.accuracy}%</h3>
            <p className="text-xs text-muted-foreground">Matched · <span className="text-gold">Missed (underlined)</span> · <span className="text-crimson">Extra (struck through)</span></p>
            <div className="flex flex-wrap gap-x-2 gap-y-1 text-sm" aria-label="Word comparison">{comparison.words.map((word, index) => <span key={index} className={word.kind === "missed" ? "text-gold underline decoration-dashed" : word.kind === "extra" ? "text-crimson line-through" : "text-foreground"} title={word.kind}>{word.word}</span>)}</div>
            <p className="text-xs text-muted-foreground">Heard: {take.transcript}</p>
            {comparison.words.some(word => word.kind === "missed") && <Button size="sm" variant="outline" disabled={addingNotes || notesAdded} onClick={addMissedWords}><Plus /> {notesAdded ? "Added to notes" : "Add missed words to my notes"}</Button>}
          </div> : take.target && <p className="text-xs text-muted-foreground">No recognized words are available for this take. This is not a pronunciation score.</p>}
          <div className="flex flex-wrap gap-2 items-center"><Button onClick={save} disabled={saving || saved || busy}>{saving ? <Loader2 className="animate-spin" /> : <Save />} {saved ? "Attempt saved" : saving ? "Saving…" : "Save attempt"}</Button><Button size="sm" variant="ghost" disabled={busy || saving} onClick={() => { cleanup(); setTake(null); setSaved(false); persistedRef.current = null; }}><RotateCcw /> Discard take</Button>{saved && <Button asChild variant="link" size="sm"><Link to="/fluency/journal">Open journal</Link></Button>}</div>
        </div>}
        <div className="border-t border-border pt-4 space-y-2">
          <h3 className="label-mono">{free ? "Your free recordings on this video" : "Your attempts on this segment"}</h3>
          {attempts.isLoading ? <p role="status" className="text-xs text-muted-foreground">Loading attempts…</p> : attempts.isError ? <p className="text-xs text-muted-foreground">Could not load attempts. <Button size="sm" variant="link" onClick={() => attempts.refetch()}>Retry</Button></p> : (attempts.data?.length ?? 0) === 0 ? <p className="text-xs text-muted-foreground">No saved attempts yet.</p> : <>
            {(attempts.data?.length ?? 0) > 1 && <p className="text-xs text-muted-foreground">First → latest: {accuracyTrend !== null ? `recognized words ${first?.accuracy}% → ${latest?.accuracy}% (${accuracyTrend > 0 ? "+" : ""}${accuracyTrend} points)` : "word accuracy unavailable"}{first?.rhythm_ratio != null && latest?.rhythm_ratio != null ? ` · rhythm ${first.rhythm_ratio.toFixed(1)}× → ${latest.rhythm_ratio.toFixed(1)}×` : ""}.</p>}
            <ul className="max-h-48 overflow-y-auto divide-y divide-border">{attempts.data?.map(attempt => <li key={attempt.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs"><time dateTime={attempt.created_at}>{new Date(attempt.created_at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</time><span className="text-muted-foreground">Words: {attempt.accuracy === null ? "–" : `${attempt.accuracy}%`} · Rhythm: {attempt.rhythm_ratio === null ? "–" : `~${attempt.rhythm_ratio.toFixed(1)}×`}</span></li>)}</ul>
          </>}
        </div>
      </div>}
    </section>
  );
}
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useNavigate } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { Play, Pause, X, Maximize2 } from "lucide-react";

export type VideoSourceType = "youtube" | "upload" | "facebook";

/** Facebook's public Video Plugin iframe exposes no playback/seek API. */
export function supportsTransportControls(v: PersistentVideo | null): boolean {
  return !!v && v.source_type !== "facebook";
}

export function facebookEmbedSrc(url: string, width?: number, height?: number): string {
  const params = new URLSearchParams();
  params.set("href", url);
  params.set("show_text", "false");
  if (width && width > 0) {
    params.set("width", String(width));
  } else {
    params.set("width", "560");
  }
  if (height && height > 0) {
    params.set("height", String(height));
  }
  return `https://www.facebook.com/plugins/video.php?${params.toString()}`;
}

function FacebookPlayer({ url, title }: { url: string; title: string }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [dims, setDims] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const updateDims = () => {
      const w = Math.max(280, Math.floor(el.clientWidth));
      const h = Math.max(160, Math.floor(el.clientHeight));
      if (w > 0 && h > 0) {
        setDims((prev) => {
          if (prev && Math.abs(prev.width - w) < 4 && Math.abs(prev.height - h) < 4) {
            return prev;
          }
          return { width: w, height: h };
        });
      }
    };

    updateDims();

    const ro = new ResizeObserver(() => {
      if (timeoutId) clearTimeout(timeoutId);
      timeoutId = setTimeout(updateDims, 100);
    });

    ro.observe(el);

    return () => {
      if (timeoutId) clearTimeout(timeoutId);
      ro.disconnect();
    };
  }, [url]);

  const embedUrl = useMemo(() => {
    const w = dims?.width ?? 560;
    const h = dims?.height ?? Math.round(w * (9 / 16));
    return facebookEmbedSrc(url, w, h);
  }, [url, dims]);

  return (
    <div
      ref={containerRef}
      className="w-full h-full bg-black flex items-center justify-center overflow-hidden relative"
    >
      {dims ? (
        <iframe
          key={`${url}-${dims.width}-${dims.height}`}
          src={embedUrl}
          width={dims.width}
          height={dims.height}
          style={{
            width: `${dims.width}px`,
            height: `${dims.height}px`,
            maxWidth: "100%",
            maxHeight: "100%",
            border: "none",
            overflow: "hidden",
          }}
          className="block bg-black"
          allow="autoplay; clipboard-write; encrypted-media; picture-in-picture; web-share"
          allowFullScreen
          scrolling="no"
          frameBorder="0"
          title={title}
        />
      ) : (
        <div className="flex items-center justify-center h-full text-muted-foreground text-sm">
          Loading Facebook Video…
        </div>
      )}
    </div>
  );
}

export interface PersistentVideo {
  id: string;
  source_type: VideoSourceType;
  youtube_id: string | null;
  storage_path: string | null;
  source_url?: string | null;
  title: string;
  thumbnail_url: string;
  created_at: string;
  watch_duration_seconds?: number;
  retell_skipped_count?: number;
}

interface Ctx {
  video: PersistentVideo | null;
  uploadedUrl: string | null;
  setVideo: (v: PersistentVideo | null, uploadedUrl?: string | null) => void;
  clearVideo: () => void;
  registerSlot: (el: HTMLElement | null) => void;
  seek: (delta: number) => void;
  playPause: () => void;
  getCurrentTime: () => number | null;
  playSegment: (start: number, end: number) => Promise<boolean>;
  pause: () => void;
  cancelSegment: () => void;
  getUploadElement: () => HTMLVideoElement | null;
  sessionWatched: number;
  sessionStartAt: string | null;
}

const VideoPlayerContext = createContext<Ctx | null>(null);

export function useVideoPlayer() {
  const c = useContext(VideoPlayerContext);
  if (!c) throw new Error("useVideoPlayer must be used within VideoPlayerProvider");
  return c;
}

/**
 * Registers a DOM slot to display the persistent player over,
 * on any route that wants an inline video area. Player is mounted globally
 * in AppShell; this hook just tells it where to project itself.
 */
export function useVideoSlot() {
  const { registerSlot } = useVideoPlayer();
  // Callback ref: fires on mount AND unmount of the target DOM node.
  return useCallback(
    (el: HTMLDivElement | null) => {
      registerSlot(el);
    },
    [registerSlot],
  );
}

export function VideoPlayerProvider({ children }: { children: ReactNode }) {
  const [video, setVideoState] = useState<PersistentVideo | null>(null);
  const [uploadedUrl, setUploadedUrl] = useState<string | null>(null);
  const [slotEl, setSlotEl] = useState<HTMLElement | null>(null);
  const [sessionStartAt, setSessionStartAt] = useState<string | null>(null);
  const [sessionWatched, setSessionWatched] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const playingRef = useRef(false);
  const cumulRef = useRef(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const youtubeTimeRef = useRef<number | null>(null);
  const segmentCancelRef = useRef<(() => void) | null>(null);

  const setVideo = useCallback((v: PersistentVideo | null, url: string | null = null) => {
    setVideoState(v);
    setUploadedUrl(url);
  }, []);

  const clearVideo = useCallback(() => {
    setVideoState(null);
    setUploadedUrl(null);
  }, []);

  const registerSlot = useCallback((el: HTMLElement | null) => {
    setSlotEl(el);
  }, []);

  // Reset session tracking when video changes
  useEffect(() => {
    segmentCancelRef.current?.();
    youtubeTimeRef.current = null;
    if (!video) {
      setSessionStartAt(null);
      setSessionWatched(0);
      cumulRef.current = 0;
      playingRef.current = false;
      return;
    }
    setSessionStartAt(new Date().toISOString());
    setSessionWatched(0);
    cumulRef.current = Number(video.watch_duration_seconds) || 0;
    playingRef.current = false;
    setIsPlaying(false);
  }, [video?.id]);

  // YouTube: enable postMessage events
  useEffect(() => {
    if (!video || video.source_type !== "youtube") return;
    const iframe = iframeRef.current;
    if (!iframe) return;
    const send = () => {
      iframe.contentWindow?.postMessage(
        JSON.stringify({ event: "listening", id: "shadowing" }),
        "*",
      );
    };
    const t = setTimeout(send, 400);
    const onLoad = () => send();
    iframe.addEventListener("load", onLoad);
    const onMsg = (e: MessageEvent) => {
      if (e.source !== iframe.contentWindow) return;
      try {
        const d = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
        if (d?.info?.playerState !== undefined) {
          playingRef.current = d.info.playerState === 1;
          setIsPlaying(d.info.playerState === 1);
        }
        if (d?.info?.currentTime !== undefined) {
          if (typeof d.info.currentTime === "number") youtubeTimeRef.current = d.info.currentTime;
          (window as unknown as { __ytTime: number }).__ytTime = d.info.currentTime;
        }
      } catch {
        /* ignore */
      }
    };
    window.addEventListener("message", onMsg);
    return () => {
      clearTimeout(t);
      iframe.removeEventListener("load", onLoad);
      window.removeEventListener("message", onMsg);
    };
  }, [video?.id, video?.source_type]);

  // Upload video play/pause listener
  useEffect(() => {
    if (!video || video.source_type !== "upload") return;
    const el = videoRef.current;
    if (!el) return;
    const onPlay = () => {
      playingRef.current = true;
      setIsPlaying(true);
    };
    const onPause = () => {
      playingRef.current = false;
      setIsPlaying(false);
    };
    el.addEventListener("play", onPlay);
    el.addEventListener("playing", onPlay);
    el.addEventListener("pause", onPause);
    el.addEventListener("ended", onPause);
    return () => {
      el.removeEventListener("play", onPlay);
      el.removeEventListener("playing", onPlay);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("ended", onPause);
    };
  }, [video?.id, uploadedUrl]);

  // Facebook: plugin exposes no play-state API — approximate with tab visibility
  useEffect(() => {
    if (!video || video.source_type !== "facebook") return;
    const sync = () => {
      const visible = document.visibilityState === "visible";
      playingRef.current = visible;
      setIsPlaying(visible);
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
      playingRef.current = false;
    };
  }, [video?.id, video?.source_type]);

  // Tick tracker
  useEffect(() => {
    if (!video) return;
    const vid = video;
    const interval = setInterval(async () => {
      if (!playingRef.current) return;
      cumulRef.current += 10;
      setSessionWatched((s) => s + 10);
      try {
        await supabase
          .from("shadowing_videos")
          .update({
            watch_duration_seconds: cumulRef.current,
            last_watched_at: new Date().toISOString(),
          })
          .eq("id", vid.id);
      } catch {
        /* ignore */
      }
    }, 10_000);
    return () => clearInterval(interval);
  }, [video?.id]);

  const seek = useCallback(
    (delta: number) => {
      if (video?.source_type === "upload" && videoRef.current) {
        videoRef.current.currentTime = Math.max(0, videoRef.current.currentTime + delta);
      } else if (iframeRef.current?.contentWindow) {
        iframeRef.current.contentWindow.postMessage(
          JSON.stringify({
            event: "command",
            func: "seekTo",
            args: [
              Math.max(0, (window as unknown as { __ytTime?: number }).__ytTime ?? 0) + delta,
              true,
            ],
          }),
          "*",
        );
      }
    },
    [video?.source_type],
  );

  const playPause = useCallback(() => {
    if (video?.source_type === "upload" && videoRef.current) {
      if (videoRef.current.paused) videoRef.current.play();
      else videoRef.current.pause();
    } else if (iframeRef.current?.contentWindow) {
      iframeRef.current.contentWindow.postMessage(
        JSON.stringify({
          event: "command",
          func: playingRef.current ? "pauseVideo" : "playVideo",
          args: [],
        }),
        "*",
      );
    }
  }, [video?.source_type]);

  const getCurrentTime = useCallback((): number | null => {
    if (video?.source_type === "upload") return videoRef.current?.currentTime ?? null;
    if (video?.source_type === "youtube") return youtubeTimeRef.current;
    return null;
  }, [video?.source_type]);

  const pause = useCallback(() => {
    if (video?.source_type === "upload") videoRef.current?.pause();
    if (video?.source_type === "youtube") iframeRef.current?.contentWindow?.postMessage(
      JSON.stringify({ event: "command", func: "pauseVideo", args: [] }), "https://www.youtube.com",
    );
  }, [video?.source_type]);

  const cancelSegment = useCallback(() => { segmentCancelRef.current?.(); }, []);
  const getUploadElement = useCallback(() => videoRef.current, []);
  useEffect(() => () => { segmentCancelRef.current?.(); }, []);

  const playSegment = useCallback((start: number, end: number): Promise<boolean> => {
    segmentCancelRef.current?.();
    if (!video || video.source_type === "facebook" || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) return Promise.resolve(false);
    return new Promise((resolve) => {
      let interval: ReturnType<typeof setInterval> | null = null;
      let timeout: ReturnType<typeof setTimeout> | null = null;
      let settled = false;
      let reachedStart = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        if (interval) clearInterval(interval);
        if (timeout) clearTimeout(timeout);
        pause();
        segmentCancelRef.current = null;
        resolve(ok);
      };
      segmentCancelRef.current = () => finish(false);
      timeout = setTimeout(() => finish(false), (end - start + 15) * 1000);
      interval = setInterval(() => {
        const time = getCurrentTime();
        if (time === null) return;
        if (time >= start - 0.25 && time < start + 2) reachedStart = true;
        if (reachedStart && time >= end - 0.04) finish(true);
      }, 40);
      if (video.source_type === "upload") {
        const el = videoRef.current;
        if (!el || end > el.duration + 0.1) return finish(false);
        el.currentTime = start;
        void el.play().catch(() => finish(false));
      } else {
        const win = iframeRef.current?.contentWindow;
        if (!win) return finish(false);
        youtubeTimeRef.current = null;
        win.postMessage(JSON.stringify({ event: "command", func: "seekTo", args: [start, true] }), "https://www.youtube.com");
        win.postMessage(JSON.stringify({ event: "command", func: "playVideo", args: [] }), "https://www.youtube.com");
      }
    });
  }, [video, pause, getCurrentTime]);

  // Reposition loop: mirror slotEl bounds, else mini bottom-right
  useEffect(() => {
    if (!video) return;
    let raf = 0;
    const el = containerRef.current;
    if (!el) return;

    const apply = () => {
      const c = containerRef.current;
      if (!c) return;
      if (slotEl) {
        const r = slotEl.getBoundingClientRect();
        c.style.top = `${r.top}px`;
        c.style.left = `${r.left}px`;
        c.style.width = `${r.width}px`;
        c.style.height = `${r.height}px`;
        c.style.borderRadius = "0.5rem";
        c.style.boxShadow = "none";
        c.dataset.mini = "false";
      } else {
        // mini bottom-right
        const w = 240;
        const h = 135;
        const margin = 16;
        c.style.top = `${window.innerHeight - h - margin}px`;
        c.style.left = `${window.innerWidth - w - margin}px`;
        c.style.width = `${w}px`;
        c.style.height = `${h + 40}px`; // extra for bar
        c.style.borderRadius = "0.75rem";
        c.style.boxShadow = "0 8px 32px rgba(0,0,0,0.5)";
        c.dataset.mini = "true";
      }
      raf = requestAnimationFrame(apply);
    };
    raf = requestAnimationFrame(apply);
    return () => cancelAnimationFrame(raf);
  }, [video, slotEl]);

  const ctx = useMemo<Ctx>(
    () => ({
      video,
      uploadedUrl,
      setVideo,
      clearVideo,
      registerSlot,
      seek,
      playPause,
      getCurrentTime,
      playSegment,
      pause,
      cancelSegment,
      getUploadElement,
      sessionWatched,
      sessionStartAt,
    }),
    [
      video,
      uploadedUrl,
      setVideo,
      clearVideo,
      registerSlot,
      seek,
      playPause,
      getCurrentTime,
      playSegment,
      pause,
      cancelSegment,
      getUploadElement,
      sessionWatched,
      sessionStartAt,
    ],
  );

  const navigate = useNavigate();

  return (
    <VideoPlayerContext.Provider value={ctx}>
      {children}
      {video && (
        <div
          ref={containerRef}
          className="fixed z-40 overflow-hidden transition-none"
          style={{ pointerEvents: video ? "auto" : "none" }}
        >
          <div className="relative w-full bg-black" style={{ height: slotEl ? "100%" : "135px" }}>
            {video.source_type === "youtube" && video.youtube_id ? (
              <iframe
                key={video.id}
                ref={iframeRef}
                src={`https://www.youtube.com/embed/${video.youtube_id}?enablejsapi=1`}
                className="w-full h-full block"
                allow="autoplay; encrypted-media"
                allowFullScreen
                title={video.title}
              />
            ) : video.source_type === "facebook" && video.source_url ? (
              <FacebookPlayer key={video.id} url={video.source_url} title={video.title} />
            ) : uploadedUrl ? (
              <video
                key={video.id}
                ref={videoRef}
                crossOrigin="anonymous"
                src={uploadedUrl}
                controls
                className="w-full h-full block object-contain bg-black"
              />
            ) : (
              <div className="flex items-center justify-center h-full text-muted-foreground text-sm">
                Loading…
              </div>
            )}
          </div>
          {!slotEl && (
            <div className="glass-panel-soft border-t border-[color:var(--color-crimson-glow)]/50 backdrop-blur-lg bg-black/70 flex items-center gap-1 px-2 h-10">
              {supportsTransportControls(video) && (
                <button
                  onClick={playPause}
                  className="p-1.5 rounded hover:bg-white/10 text-[color:var(--color-gold)]"
                  aria-label={isPlaying ? "Pause" : "Play"}
                  title={isPlaying ? "Pause" : "Play"}
                >
                  {isPlaying ? <Pause size={14} /> : <Play size={14} />}
                </button>
              )}
              <div className="flex-1 min-w-0 text-[11px] truncate px-1">{video.title}</div>
              <button
                onClick={() => navigate({ to: "/shadowing" })}
                className="p-1.5 rounded hover:bg-white/10 text-[color:var(--color-gold)]"
                aria-label="Return to shadowing"
                title="Return to shadowing"
              >
                <Maximize2 size={13} />
              </button>
              <button
                onClick={clearVideo}
                className="p-1.5 rounded hover:bg-white/10 text-muted-foreground"
                aria-label="Close"
              >
                <X size={13} />
              </button>
            </div>
          )}
        </div>
      )}
    </VideoPlayerContext.Provider>
  );
}

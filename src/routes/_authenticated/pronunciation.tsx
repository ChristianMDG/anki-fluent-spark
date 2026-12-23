import { createFileRoute } from "@tanstack/react-router";
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import {
  createAiSuggestedIpa,
  type PronunciationChallengeBase,
} from "@/lib/pronunciation-challenges";
import {
  pronunciationAnalysisFromCacheRow,
  type PronunciationAnalysis,
} from "@/lib/pronunciation-analysis";
import {
  detectRecordingSupport,
  MAX_RECORDING_SECONDS,
  type RecordingSupport,
} from "@/lib/audio-recorder";
import { useAudioRecorder } from "@/hooks/use-audio-recorder";
import {
  getSpeechRecognitionCtor,
  isSpeechSynthesisSupported,
  speakEnglish,
  stopEnglishSpeech,
  type SpeechRecognitionLike,
} from "@/lib/speech";
import {
  evaluateRecognitionError,
  evaluateSpeechRecognitionEvent,
  type PronunciationEvaluation,
} from "@/lib/pronunciation-evaluation";
const PitchContourChart = lazy(() =>
  import("@/components/fluency/PitchContourChart").then((m) => ({
    default: m.PitchContourChart,
  })),
);
import { analyzePronunciationChallenge, generateVocabCard } from "@/lib/vocab.functions";
import {
  Volume2,
  Mic,
  MicOff,
  RotateCcw,
  CheckCircle2,
  AlertTriangle,
  HelpCircle,
  Play,
  Pause,
  Sparkles,
  Info,
  ChevronLeft,
  Activity,
  Loader2,
  Clock,
  Plus,
} from "lucide-react";
import { toast } from "sonner";

// ---------------------------------------------------------------------------
// Route Definition
// ---------------------------------------------------------------------------

export const Route = createFileRoute("/_authenticated/pronunciation")({
  component: PronunciationPage,
});

// ---------------------------------------------------------------------------
// DB Types & Hooks
// ---------------------------------------------------------------------------

interface CustomPronunciationItem {
  id: string;
  word_or_phrase: string;
  ipa: string;
  challenge_category: string;
  confusable_alternative: string | null;
  articulation_tip: string;
  stress_note: string | null;
  analysis?: unknown;
  created_at: string;
}

function buildCustomPronunciationChallenge(
  id: string,
  wordOrPhrase: string,
  analysis: PronunciationAnalysis,
): PronunciationChallengeBase {
  return {
    id,
    category: analysis.challengeCategory,
    categoryLabel: formatCategoryLabel(analysis.challengeCategory),
    targetWord: wordOrPhrase.trim() || analysis.analyzedWord,
    ipa: createAiSuggestedIpa(analysis),
    confusablePair: analysis.confusableAlternative ?? undefined,
    tip: analysis.articulationExplanation,
    stressNote: analysis.stressSuggestion ?? undefined,
    analysis,
  };
}

function clientErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error) {
    const message = error.message.trim();
    if (message && !/gateway|lovable|api key|bearer|stack/i.test(message)) return message;
  }
  return fallback;
}

function useRecentCustomItems() {
  return useQuery({
    queryKey: ["custom-pronunciation-items"],
    queryFn: async () => {
      try {
        const {
          data: { user },
        } = await supabase.auth.getUser();
        if (!user) return [] as CustomPronunciationItem[];

        const { data, error } = await supabase
          .from("custom_pronunciation_items")
          .select(
            "id, word_or_phrase, ipa, challenge_category, confusable_alternative, articulation_tip, stress_note, analysis, created_at",
          )
          .eq("user_id", user.id)
          .order("created_at", { ascending: false })
          .limit(10);

        if (error || !data) return [] as CustomPronunciationItem[];
        return data as CustomPronunciationItem[];
      } catch {
        return [] as CustomPronunciationItem[];
      }
    },
    staleTime: 5_000,
  });
}

// ---------------------------------------------------------------------------
// Main Page Component
// ---------------------------------------------------------------------------

type ViewMode = "setup" | "session";

function PronunciationPage() {
  const [view, setView] = useState<ViewMode>("setup");
  const [activeChallenges, setActiveChallenges] = useState<PronunciationChallengeBase[]>([]);

  function handleStartCustomSession(challenge: PronunciationChallengeBase) {
    setActiveChallenges([challenge]);
    setView("session");
  }

  function handleReturnToSetup() {
    setView("setup");
  }

  function handleFinishSession() {
    // Single-word custom sessions always return straight to the word input.
    setView("setup");
  }

  if (view === "session" && activeChallenges.length > 0) {
    return (
      <PronunciationSession
        challenges={activeChallenges}
        onComplete={handleFinishSession}
        onExit={handleReturnToSetup}
      />
    );
  }

  return <CustomWordSetup onStartCustom={handleStartCustomSession} />;
}

// ===========================================================================
// WORD INPUT + RECENTLY PRACTICED (Landing view)
// ===========================================================================

interface CustomWordSetupProps {
  onStartCustom: (challenge: PronunciationChallengeBase) => void;
}

function CustomWordSetup({ onStartCustom }: CustomWordSetupProps) {
  const analyzeFn = useServerFn(analyzePronunciationChallenge);
  const qc = useQueryClient();
  const [wordInput, setWordInput] = useState("");
  const { data: recentItems = [], isLoading: recentLoading } = useRecentCustomItems();

  const analysisMutation = useMutation({
    mutationFn: async (wordOrPhrase: string) => await analyzeFn({ data: { wordOrPhrase } }),
    onSuccess: (analysis, wordOrPhrase) => {
      qc.invalidateQueries({ queryKey: ["custom-pronunciation-items"] });
      const challenge = buildCustomPronunciationChallenge(
        `custom-${Date.now()}`,
        wordOrPhrase.trim(),
        analysis,
      );
      onStartCustom(challenge);
    },
    onError: (err) =>
      toast.error(clientErrorMessage(err, "Pronunciation analysis failed. Please try again.")),
  });

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = wordInput.trim();
    if (!trimmed || analysisMutation.isPending) return;
    analysisMutation.mutate(trimmed);
  }

  function handleRecentSelect(item: CustomPronunciationItem) {
    const analysis = pronunciationAnalysisFromCacheRow(item, item.word_or_phrase);
    if (!analysis) {
      toast.error("This cached analysis is incomplete. Analyse the word again.");
      return;
    }
    onStartCustom(
      buildCustomPronunciationChallenge(
        `custom-${item.id}`,
        item.word_or_phrase || analysis.analyzedWord,
        analysis,
      ),
    );
  }

  return (
    <div className="max-w-3xl mx-auto space-y-10 animate-in fade-in duration-300">
      {/* Header */}
      <div className="space-y-3">
        <div className="flex items-center gap-2 label-mono text-[var(--color-gold)]">
          <Sparkles size={16} /> PRONUNCIATION COACH
        </div>
        <h1 className="text-3xl font-bold tracking-tight text-white">Practice a Specific Word</h1>
        <p className="text-sm text-neutral-400 max-w-xl leading-relaxed">
          Type any English word or expression. You'll receive an AI-generated pronunciation analysis
          suggestion — transcription, syllables/stress when available, articulation guidance and
          practice cues — then practise with your browser voice and recording feedback. AI
          suggestions are not a verified phonetic reference or a score of your voice.
        </p>
      </div>

      {/* AI transparency banner */}
      <div className="glass-panel p-4 border border-white/10 rounded-2xl flex items-start gap-3 bg-white/5 text-xs text-neutral-300">
        <Info size={18} className="text-[var(--color-gold)] shrink-0 mt-0.5" />
        <div className="space-y-1 text-left">
          <p className="font-semibold text-white">
            AI-generated guidance — not a verified reference
          </p>
          <p className="leading-relaxed">
            Transcriptions, syllable splits, stress, placement and examples are pedagogical AI
            suggestions. The AI may be uncertain, especially for homographs or isolated words; check
            the uncertainty notes and verify important details elsewhere.
          </p>
        </div>
      </div>

      {/* Honest Proxy Banner */}
      <div className="glass-panel p-4 border border-amber-500/30 rounded-2xl flex items-start gap-3 bg-amber-500/5 text-xs text-amber-200/90">
        <Info size={18} className="text-amber-400 shrink-0 mt-0.5" />
        <div className="space-y-1">
          <p className="font-semibold text-amber-300">Microphone &amp; honest feedback</p>
          <p className="leading-relaxed">
            Your take is recorded in this browser, stays on this device, and is not uploaded. It
            stops automatically after {MAX_RECORDING_SECONDS} seconds. Speech recognition is only a
            practical proxy for what the recognizer heard after you stop — it is not a phonological
            score — and may use your browser's own speech service. No additional speech service is
            added by this app.
          </p>
        </div>
      </div>

      {/* Input Form */}
      <form
        id="form-custom-word"
        onSubmit={handleSubmit}
        className="glass-panel p-6 rounded-2xl border border-white/10 space-y-4"
      >
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <input
              id="input-custom-word"
              value={wordInput}
              onChange={(e) => setWordInput(e.target.value)}
              placeholder={'e.g. "thoroughly", "particularly", "would you"…'}
              maxLength={100}
              disabled={analysisMutation.isPending}
              className="w-full glass-panel-soft pl-4 pr-10 py-3.5 rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--color-crimson-glow)] transition text-white text-base placeholder:text-neutral-500 disabled:opacity-50"
              autoComplete="off"
              autoFocus
            />
            {wordInput && !analysisMutation.isPending && (
              <button
                type="button"
                onClick={() => setWordInput("")}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-500 hover:text-white transition text-xs"
              >
                ✕
              </button>
            )}
          </div>

          <button
            id="btn-analyse-word"
            type="submit"
            disabled={!wordInput.trim() || analysisMutation.isPending}
            className="btn-crimson rounded-xl px-7 py-3.5 font-semibold text-sm flex items-center justify-center gap-2 min-w-[180px] shrink-0 shadow-[0_4px_20px_rgba(237,28,36,0.3)] hover:shadow-[0_4px_30px_rgba(237,28,36,0.5)] transition-all"
          >
            {analysisMutation.isPending ? (
              <>
                <Loader2 size={16} className="animate-spin" />
                Analysing…
              </>
            ) : (
              <>
                <Sparkles size={16} />
                Analyse &amp; Practice
              </>
            )}
          </button>
        </div>

        {analysisMutation.isPending && (
          <div className="flex items-center gap-2.5 text-xs text-amber-300/80 animate-pulse">
            <Activity size={14} />
            <span>
              Generating AI pronunciation suggestions — transcription, syllables/stress and practice
              cues…
            </span>
          </div>
        )}
      </form>

      {/* Recently Practiced */}
      {(recentLoading || recentItems.length > 0) && (
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Clock size={15} className="text-[var(--color-gold)]" />
            Recently Practiced
          </div>

          {recentLoading ? (
            <div className="flex gap-2 flex-wrap">
              {[...Array(4)].map((_, i) => (
                <div key={i} className="h-9 w-24 rounded-xl bg-white/5 animate-pulse" />
              ))}
            </div>
          ) : (
            <div className="flex gap-2 flex-wrap">
              {recentItems.map((item) => {
                const cachedAnalysis = pronunciationAnalysisFromCacheRow(item, item.word_or_phrase);
                const ipaSuggestion = cachedAnalysis?.ipaSuggestion;
                return (
                  <button
                    key={item.id}
                    id={`btn-recent-${item.id}`}
                    onClick={() => handleRecentSelect(item)}
                    className="group flex items-center gap-2 px-4 py-2 rounded-xl glass-panel-soft border border-white/10 hover:border-[var(--color-crimson)]/40 hover:bg-[var(--color-crimson)]/5 transition-all duration-200"
                    title={`${ipaSuggestion ?? "AI analysis"} — ${formatCategoryLabel(cachedAnalysis?.challengeCategory ?? item.challenge_category)}`}
                  >
                    <span className="text-sm font-semibold text-white group-hover:text-[var(--color-gold)] transition-colors">
                      {item.word_or_phrase}
                    </span>
                    {ipaSuggestion && (
                      <span className="text-[10px] font-mono text-neutral-500">
                        {ipaSuggestion}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
          <p className="text-[11px] text-neutral-500">
            Click any word to reopen its cached AI analysis — no new AI call needed.
          </p>
        </div>
      )}
    </div>
  );
}

function formatCategoryLabel(cat: string): string {
  const map: Record<string, string> = {
    th_sounds: "TH Sounds (θ / ð)",
    vowels: "Long vs Short Vowels",
    english_r: "English R vs L",
    h_sounds: "Silent & Aspirated H",
    w_vs_v: "W vs V Distinction",
    word_stress: "Word Stress Placement",
    consonant_cluster: "Consonant Clusters",
    other: "Pronunciation Challenge",
  };
  return map[cat] ?? "Pronunciation Challenge";
}

function PronunciationAnalysisDetails({ analysis }: { analysis: PronunciationAnalysis }) {
  const placementRows: [string, string][] = (
    [
      ["Tongue", analysis.placement.tongue],
      ["Lips", analysis.placement.lips],
      ["Jaw", analysis.placement.jaw],
    ] as [string, string | null][]
  ).filter((entry): entry is [string, string] => entry[1] !== null);

  const hasDetails =
    placementRows.length > 0 ||
    analysis.frenchSpeakerDifficulties.length > 0 ||
    Boolean(analysis.confusableAlternative || analysis.contrastNote) ||
    Boolean(analysis.practiceSentence) ||
    Boolean(analysis.ambiguityNote || analysis.uncertaintyNote);

  if (!hasDetails) return null;

  return (
    <div className="space-y-2.5 border-t border-white/10 pt-3 text-xs text-neutral-300">
      {placementRows.length > 0 && (
        <div>
          <p className="font-semibold text-amber-300">AI placement suggestion</p>
          <p className="leading-relaxed">
            {placementRows.map(([label, value], index) => (
              <span key={label}>
                {index > 0 ? " · " : ""}
                <span className="text-neutral-400">{label}:</span> {value}
              </span>
            ))}
          </p>
        </div>
      )}

      {analysis.frenchSpeakerDifficulties.length > 0 && (
        <div>
          <p className="font-semibold text-amber-300">
            Likely difficulties for French speakers (AI)
          </p>
          <ul className="list-disc space-y-0.5 pl-4 leading-relaxed">
            {analysis.frenchSpeakerDifficulties.map((difficulty, index) => (
              <li key={`${index}-${difficulty}`}>{difficulty}</li>
            ))}
          </ul>
        </div>
      )}

      {(analysis.confusableAlternative || analysis.contrastNote) && (
        <div>
          <p className="font-semibold text-amber-300">Possible contrast / confusable (AI)</p>
          <p className="leading-relaxed">
            {analysis.confusableAlternative && (
              <span className="font-mono text-amber-200/90">{analysis.confusableAlternative}</span>
            )}
            {analysis.confusableAlternative && analysis.contrastNote ? " — " : ""}
            {analysis.contrastNote}
          </p>
        </div>
      )}

      {analysis.practiceSentence && (
        <div>
          <p className="font-semibold text-amber-300">Practice sentence (AI)</p>
          <p className="leading-relaxed">{analysis.practiceSentence}</p>
        </div>
      )}

      {analysis.ambiguityNote && (
        <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-2.5">
          <p className="font-semibold text-amber-300">Context assumption (AI)</p>
          <p className="leading-relaxed">{analysis.ambiguityNote}</p>
        </div>
      )}

      {analysis.uncertaintyNote && (
        <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-2.5">
          <p className="font-semibold text-amber-300">AI uncertainty note</p>
          <p className="leading-relaxed">{analysis.uncertaintyNote}</p>
        </div>
      )}
    </div>
  );
}

// ===========================================================================
// SESSION DRILL VIEW
// ===========================================================================

interface SessionProps {
  challenges: PronunciationChallengeBase[];
  onComplete: () => void;
  onExit: () => void;
}

function PronunciationSession({ challenges, onComplete, onExit }: SessionProps) {
  const qc = useQueryClient();
  const [currentIndex, setCurrentIndex] = useState(0);

  const currentChallenge = challenges[currentIndex];
  const analysis = currentChallenge.analysis;
  const isAiGenerated =
    analysis?.source === "ai_suggestion" || currentChallenge.ipa.source === "ai_suggestion";

  const {
    status: recorderStatus,
    error: recorderError,
    result: recordingResult,
    start: startRecorder,
    stop: stopRecorder,
    reset: resetRecorder,
  } = useAudioRecorder();
  const audioBlob = recordingResult?.blob ?? null;
  const audioUrl = recordingResult?.url ?? null;

  // Speech Recognition & Recording states
  const [evaluation, setEvaluation] = useState<PronunciationEvaluation | null>(null);
  const [speechSupported, setSpeechSupported] = useState<boolean>(true);
  const [recordingSupport, setRecordingSupport] = useState<RecordingSupport | null>(null);
  const [referencePlayback, setReferencePlayback] = useState<"idle" | "speaking" | "error">("idle");

  // Audio Playback state
  const [takePlayback, setTakePlayback] = useState<"idle" | "starting" | "playing">("idle");
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const audioElemRef = useRef<HTMLAudioElement | null>(null);

  // References
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const attemptIdRef = useRef(0);
  const speechTokenRef = useRef(0);
  const startingRef = useRef(false);

  const isBusy =
    recorderStatus === "requesting" ||
    recorderStatus === "recording" ||
    recorderStatus === "stopping";

  // Session stats tracking
  const resultsRef = useRef<{
    recognizedCorrectly: number;
    recognizedDifferently: number;
    inconclusive: number;
  }>({
    recognizedCorrectly: 0,
    recognizedDifferently: 0,
    inconclusive: 0,
  });

  // Vocabulary bridge state
  const [cardAlreadyExists, setCardAlreadyExists] = useState<boolean | null>(null);
  const [cardGenerated, setCardGenerated] = useState(false);
  const genCardFn = useServerFn(generateVocabCard);

  const stopTakeAudioElement = useCallback(() => {
    const audio = audioElemRef.current;
    if (!audio) return;
    audio.onended = null;
    audio.onerror = null;
    audio.pause();
    audioElemRef.current = null;
  }, []);

  const stopReferenceSpeech = useCallback(() => {
    speechTokenRef.current += 1;
    stopEnglishSpeech();
    setReferencePlayback("idle");
  }, []);

  const abortRecognition = useCallback(() => {
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    if (!recognition) return;
    recognition.onresult = null;
    recognition.onerror = null;
    recognition.onend = null;
    try {
      recognition.abort();
    } catch {
      // ignore
    }
  }, []);

  const resetAttempt = useCallback(() => {
    attemptIdRef.current += 1;
    startingRef.current = false;
    abortRecognition();
    stopTakeAudioElement();
    setTakePlayback("idle");
    setPlaybackError(null);
    stopReferenceSpeech();
    resetRecorder();
    setEvaluation(null);
  }, [abortRecognition, resetRecorder, stopReferenceSpeech, stopTakeAudioElement]);

  // Check whether a card already exists for this word
  useEffect(() => {
    setCardAlreadyExists(null);
    setCardGenerated(false);
    let cancelled = false;
    (async () => {
      try {
        const {
          data: { user },
        } = await supabase.auth.getUser();
        if (!user || cancelled) return;
        const { data } = await supabase
          .from("cards")
          .select("id")
          .ilike("word", currentChallenge.targetWord)
          .eq("user_id", user.id)
          .maybeSingle();
        if (!cancelled) setCardAlreadyExists(!!data);
      } catch {
        if (!cancelled) setCardAlreadyExists(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [currentChallenge.targetWord]);

  // Check browser speech & recording support
  useEffect(() => {
    setSpeechSupported(getSpeechRecognitionCtor() !== null);
    setRecordingSupport(detectRecordingSupport());
  }, []);

  // Reset take playback when its object URL changes or disappears.
  useEffect(() => {
    setTakePlayback("idle");
    setPlaybackError(null);
    return () => {
      stopTakeAudioElement();
    };
  }, [audioUrl, stopTakeAudioElement]);

  // Stop recognition as soon as the recorder leaves the active state
  // (manual stop, automatic max-duration stop, or an error).
  useEffect(() => {
    const recognition = recognitionRef.current;
    if (!recognition) return;
    if (recorderStatus === "stopping" || recorderStatus === "ready") {
      try {
        recognition.stop();
      } catch {
        // ignore
      }
    } else if (recorderStatus === "error" || recorderStatus === "idle") {
      abortRecognition();
    }
  }, [recorderStatus, abortRecognition]);

  // Release speech, playback, recognition and microphone resources when the
  // exercise changes or the session unmounts.
  useEffect(() => {
    setEvaluation(null);
    setTakePlayback("idle");
    setPlaybackError(null);
    setReferencePlayback("idle");

    return () => {
      attemptIdRef.current += 1;
      startingRef.current = false;
      abortRecognition();
      speechTokenRef.current += 1;
      stopEnglishSpeech();
      stopTakeAudioElement();
      resetRecorder();
    };
  }, [currentChallenge.targetWord, abortRecognition, resetRecorder, stopTakeAudioElement]);

  // Reference Audio Playback (shared browser TTS helper)
  function playReferenceAudio() {
    if (!isSpeechSynthesisSupported()) {
      setReferencePlayback("error");
      toast.error("Speech synthesis is not supported in this browser.");
      return;
    }
    const token = speechTokenRef.current + 1;
    speechTokenRef.current = token;
    setReferencePlayback("speaking");
    const utterance = speakEnglish(currentChallenge.targetWord, 0.9, {
      onStart: () => {
        if (token === speechTokenRef.current) setReferencePlayback("speaking");
      },
      onEnd: () => {
        if (token === speechTokenRef.current) setReferencePlayback("idle");
      },
      onError: (message) => {
        if (token === speechTokenRef.current) {
          setReferencePlayback("error");
          toast.error(message);
        }
      },
    });
    if (!utterance && token === speechTokenRef.current) {
      setReferencePlayback("error");
      toast.error("Speech synthesis is not supported in this browser.");
    }
  }

  function startRecognition(attemptId: number) {
    const targetWord = currentChallenge.targetWord;
    const confusable = currentChallenge.confusablePair ?? null;
    const RecognitionCtor = getSpeechRecognitionCtor();
    if (!RecognitionCtor) return;
    abortRecognition();

    let recognition: SpeechRecognitionLike;
    try {
      recognition = new RecognitionCtor();
    } catch {
      if (attemptId === attemptIdRef.current) {
        const failed = evaluateRecognitionError("unavailable", targetWord, { confusable });
        setEvaluation(failed);
        resultsRef.current.inconclusive += 1;
      }
      return;
    }
    recognition.lang = "en-US";
    recognition.interimResults = false;
    recognition.maxAlternatives = 3;
    recognitionRef.current = recognition;

    let capturedEvaluation: PronunciationEvaluation | null = null;
    let finalized = false;

    const finalize = () => {
      if (finalized || attemptId !== attemptIdRef.current) return;
      finalized = true;
      if (recognitionRef.current === recognition) recognitionRef.current = null;

      const finalEvaluation =
        capturedEvaluation ?? evaluateSpeechRecognitionEvent(null, targetWord, { confusable });
      setEvaluation(finalEvaluation);
      if (finalEvaluation.outcome === "recognized_correctly") {
        resultsRef.current.recognizedCorrectly += 1;
      } else if (finalEvaluation.outcome === "recognized_differently") {
        resultsRef.current.recognizedDifferently += 1;
      } else {
        resultsRef.current.inconclusive += 1;
      }
    };

    recognition.onresult = (ev) => {
      if (attemptId !== attemptIdRef.current) return;
      capturedEvaluation = evaluateSpeechRecognitionEvent(ev, targetWord, { confusable });
    };
    recognition.onend = () => {
      if (attemptId !== attemptIdRef.current) return;
      finalize();
    };
    recognition.onerror = (ev) => {
      if (attemptId !== attemptIdRef.current) return;
      capturedEvaluation = evaluateRecognitionError(ev?.error ?? "unknown", targetWord, {
        confusable,
      });
      finalize();
    };

    try {
      recognition.start();
    } catch {
      if (recognitionRef.current === recognition) recognitionRef.current = null;
      if (attemptId === attemptIdRef.current) {
        capturedEvaluation = evaluateRecognitionError("start-failed", targetWord, { confusable });
        finalize();
      }
    }
  }

  // Start Recording & Recognition
  async function startRecording() {
    if (startingRef.current || isBusy) return;
    if (recordingSupport && !recordingSupport.supported) return;
    startingRef.current = true;
    stopReferenceSpeech();
    stopTakeAudioElement();
    setTakePlayback("idle");
    setPlaybackError(null);
    setEvaluation(null);
    abortRecognition();
    const attemptId = attemptIdRef.current + 1;
    attemptIdRef.current = attemptId;
    try {
      const started = await startRecorder();
      if (!started || attemptId !== attemptIdRef.current) return;
      startRecognition(attemptId);
    } finally {
      if (attemptId === attemptIdRef.current) startingRef.current = false;
    }
  }

  // Stop Recording
  function stopRecording() {
    if (recorderStatus !== "recording") return;
    stopRecorder();
  }

  function cancelRecordingRequest() {
    resetAttempt();
  }

  // Next / Done handler
  function handleNextWord() {
    if (isBusy) return;
    resetAttempt();
    if (currentIndex < challenges.length - 1) {
      setCurrentIndex((prev) => prev + 1);
    } else {
      onComplete();
    }
  }

  function handleExit() {
    if (isBusy) return;
    resetAttempt();
    onExit();
  }

  // Listen back to recorded take
  async function togglePlayRecord() {
    if (!audioUrl || recorderStatus !== "ready") return;
    stopReferenceSpeech();
    if (takePlayback === "starting") return;
    if (takePlayback === "playing") {
      audioElemRef.current?.pause();
      setTakePlayback("idle");
      return;
    }

    let audio = audioElemRef.current;
    if (!audio || audio.src !== audioUrl) {
      stopTakeAudioElement();
      audio = new Audio(audioUrl);
      audioElemRef.current = audio;
      audio.onended = () => {
        if (audioElemRef.current === audio) setTakePlayback("idle");
      };
      audio.onerror = () => {
        if (audioElemRef.current === audio) {
          setTakePlayback("idle");
          setPlaybackError("This recording could not be played. Try recording again.");
        }
      };
    }

    setPlaybackError(null);
    setTakePlayback("starting");
    try {
      await audio.play();
      if (audioElemRef.current === audio) setTakePlayback("playing");
    } catch {
      if (audioElemRef.current === audio) {
        setTakePlayback("idle");
        setPlaybackError("Playback was blocked or failed. Tap Listen to My Take again.");
      }
    }
  }

  // Vocabulary bridge
  const addToVocabMutation = useMutation({
    mutationFn: async () =>
      await genCardFn({
        data: {
          word: currentChallenge.targetWord,
          sourceType: "pronunciation",
          sourceRef: currentChallenge.targetWord,
          sourceContext: "AI-assisted pronunciation practice",
        },
      }),
    onSuccess: (card) => {
      setCardGenerated(true);
      setCardAlreadyExists(true);
      qc.invalidateQueries({ queryKey: ["cards"] });
      qc.invalidateQueries({ queryKey: ["stats"] });
      qc.invalidateQueries({ queryKey: ["daily_count"] });
      toast.success(`Full vocabulary card for "${card.word}" is ready in your Library!`);
    },
    onError: (err) =>
      toast.error(
        clientErrorMessage(err, "Could not generate the vocabulary card. Please try again."),
      ),
  });

  return (
    <div className="max-w-3xl mx-auto space-y-6 animate-in fade-in duration-300">
      {/* Session Top Bar */}
      <div className="flex items-center justify-between">
        <button
          onClick={handleExit}
          disabled={isBusy}
          className="flex items-center gap-1.5 text-xs text-neutral-400 hover:text-white transition px-2.5 py-1.5 rounded-lg hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <ChevronLeft size={16} /> <span>Back to input</span>
        </button>

        <span className="label-mono text-[10px] text-[var(--color-gold)] border border-[var(--color-gold)]/30 px-2 py-0.5 rounded-full">
          {isAiGenerated ? "AI-GENERATED ANALYSIS" : "CUSTOM WORD"}
        </span>
      </div>

      {/* Target Word Main Card */}
      <div className="glass-panel p-8 rounded-3xl text-center space-y-6 border border-white/10 relative overflow-hidden">
        {/* Category Tag */}
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/5 border border-white/10 text-xs font-mono text-[var(--color-gold)]">
          <span>{currentChallenge.categoryLabel}</span>
        </div>

        {/* Word + IPA */}
        <div className="space-y-2">
          <h2 className="text-5xl font-black text-white tracking-tight">
            {currentChallenge.targetWord}
          </h2>
          {currentChallenge.ipa.source === "ai_suggestion" ? (
            <div className="space-y-1.5">
              {currentChallenge.ipa.suggestion ? (
                <p className="text-lg font-mono text-amber-300/80">
                  {currentChallenge.ipa.suggestion}
                </p>
              ) : (
                <p className="text-sm text-neutral-400">
                  No reliable AI transcription suggestion was provided for this input.
                </p>
              )}
              <p className="mx-auto max-w-xl text-[11px] leading-relaxed text-neutral-400">
                <span className="font-semibold text-amber-300">AI transcription suggestion</span>
                {currentChallenge.ipa.accent
                  ? ` · suggested accent: ${currentChallenge.ipa.accent}`
                  : " · accent not specified"}{" "}
                — not a verified phonetic reference.
              </p>
            </div>
          ) : (
            <div className="space-y-1">
              <div className="flex flex-wrap items-center justify-center gap-3 text-sm font-mono text-amber-300/80">
                <span>US reference: {currentChallenge.ipa.us}</span>
                <span>UK reference: {currentChallenge.ipa.uk}</span>
              </div>
              {currentChallenge.ipa.note && (
                <p className="mx-auto max-w-xl text-[11px] leading-relaxed text-neutral-400">
                  {currentChallenge.ipa.note}
                </p>
              )}
            </div>
          )}
        </div>

        {isAiGenerated && (
          <div className="mx-auto flex max-w-xl items-start justify-center gap-2.5 rounded-xl border border-amber-500/25 bg-amber-500/5 p-3 text-left text-[11px] leading-relaxed text-amber-100/80">
            <Info size={15} className="mt-0.5 shrink-0 text-amber-400" />
            <span>
              This analysis is AI-generated guidance, not a verified phonetic reference, dictionary
              audio, or an evaluation of your voice. Check the uncertainty notes before relying on a
              detail.
            </span>
          </div>
        )}

        {/* Stress Note (shown when present) */}
        {currentChallenge.stressNote && (
          <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-purple-500/10 border border-purple-500/30 text-xs text-purple-200">
            <Activity size={14} className="text-purple-400 shrink-0" />
            <span className="leading-relaxed">
              <span className="font-semibold">
                {isAiGenerated ? "AI stress suggestion:" : "Stress note:"}
              </span>{" "}
              {currentChallenge.stressNote}
            </span>
          </div>
        )}

        {/* Browser TTS audio */}
        <div className="flex flex-col items-center justify-center gap-2">
          <span className="label-mono text-[10px] tracking-wider text-neutral-400">
            BROWSER VOICE (en-US)
          </span>
          <button
            id="btn-hear-reference"
            onClick={playReferenceAudio}
            aria-busy={referencePlayback === "speaking"}
            className="btn-crimson font-audiowide text-xs tracking-wider uppercase px-5 py-2.5 rounded-xl flex items-center gap-2 shadow-lg transition-all"
          >
            <Volume2 size={16} />
            <span>
              {referencePlayback === "speaking" ? "Speaking…" : "🔊 Hear it with browser voice"}
            </span>
          </button>
          <p className="mx-auto max-w-md text-[11px] leading-relaxed text-neutral-500">
            Played by your device's browser speech synthesis. Voice and accent vary and this is not
            native-speaker or dictionary audio.
          </p>
          {referencePlayback === "error" && (
            <p role="alert" className="text-xs text-amber-300">
              Browser voice could not be played in this browser.
            </p>
          )}
        </div>

        {/* Articulation Tip */}
        <div className="p-3.5 rounded-xl bg-white/5 border border-white/10 text-xs text-neutral-300 text-left">
          <div className="flex items-start gap-2.5">
            <Info size={16} className="text-amber-400 shrink-0 mt-0.5" />
            <p className="leading-relaxed">
              <span className="font-semibold text-amber-300">
                {isAiGenerated ? "AI articulation suggestion:" : "Articulation Tip:"}
              </span>{" "}
              {currentChallenge.tip}
            </p>
          </div>
          {analysis && <PronunciationAnalysisDetails analysis={analysis} />}
        </div>

        {/* Recording Controls */}
        <div className="pt-2 space-y-4">
          <div className="flex justify-center gap-3">
            {recorderStatus === "requesting" || recorderStatus === "recording" ? (
              <button
                id={recorderStatus === "recording" ? "btn-stop-recording" : "btn-cancel-recording"}
                onClick={recorderStatus === "recording" ? stopRecording : cancelRecordingRequest}
                className="px-6 py-3 rounded-2xl bg-amber-500 hover:bg-amber-400 text-black font-semibold text-sm flex items-center gap-2 shadow-[0_0_20px_rgba(245,158,11,0.4)] transition-all motion-safe:animate-pulse cursor-pointer"
              >
                <MicOff size={18} />
                <span>
                  {recorderStatus === "requesting"
                    ? "Cancel microphone request…"
                    : "Stop Recording…"}
                </span>
              </button>
            ) : (
              <button
                id="btn-say-it"
                onClick={() => void startRecording()}
                disabled={isBusy || !(recordingSupport?.supported ?? false)}
                className="px-6 py-3 rounded-2xl bg-red-600 hover:bg-red-500 text-white font-semibold text-sm flex items-center gap-2 shadow-[0_0_20px_rgba(220,38,38,0.4)] transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Mic size={18} />
                <span>{recorderStatus === "stopping" ? "Finishing recording…" : "🎙️ Say it"}</span>
              </button>
            )}
          </div>

          {recordingSupport && !recordingSupport.supported && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-white/5 border border-white/10 text-xs text-neutral-300 text-left"
            >
              {recordingSupport.reason?.message ??
                "Audio recording is not supported in this browser."}
            </div>
          )}

          {recorderError && (
            <div
              role="alert"
              className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200 text-left flex items-start gap-2.5"
            >
              <AlertTriangle size={16} className="text-amber-400 shrink-0 mt-0.5" />
              <p className="leading-relaxed">{recorderError.message}</p>
            </div>
          )}

          {/* Feedback */}
          {evaluation && (
            <div className="animate-in fade-in slide-in-from-bottom-2 duration-300 space-y-3">
              {evaluation.outcome === "recognized_correctly" && (
                <div className="p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs flex items-center gap-3 text-left">
                  <CheckCircle2 size={22} className="text-emerald-400 shrink-0" />
                  <div>
                    <p className="font-bold text-sm">
                      Recognized as "{currentChallenge.targetWord}"
                    </p>
                    <p className="text-emerald-400/80 mt-0.5">
                      The speech recognizer matched the target word — a practical lexical proxy, not
                      a phonological score.
                    </p>
                  </div>
                </div>
              )}

              {evaluation.outcome === "recognized_differently" && (
                <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs flex items-start gap-3 text-left">
                  <AlertTriangle size={22} className="text-amber-400 shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <p className="font-bold text-sm">
                      {evaluation.matchedConfusable && currentChallenge.confusablePair
                        ? `Recognition heard "${currentChallenge.confusablePair}"`
                        : "The recognizer heard a different word or phrase"}
                    </p>
                    <p className="text-amber-200/90 leading-relaxed">
                      {evaluation.matchedConfusable && currentChallenge.confusablePair
                        ? currentChallenge.tip
                        : "This is a transcription difference, not a phonological score — want to try again?"}
                    </p>
                    {evaluation.transcript && (
                      <p className="text-amber-200/80">
                        Recognized:{" "}
                        <span className="font-mono text-amber-300">"{evaluation.transcript}"</span>
                      </p>
                    )}
                  </div>
                </div>
              )}

              {evaluation.outcome === "inconclusive" && (
                <div className="p-4 rounded-2xl bg-white/5 border border-white/10 text-neutral-300 text-xs flex items-center gap-3 text-left">
                  <HelpCircle size={22} className="text-neutral-400 shrink-0" />
                  <div>
                    <p className="font-bold text-sm">
                      {evaluation.reason === "recognition_error"
                        ? "Speech recognition could not complete — want to try again?"
                        : evaluation.reason === "no_final_result"
                          ? "The recognizer did not return a final result — want to try again?"
                          : evaluation.reason === "malformed_result"
                            ? "The browser returned an unusable recognition result — want to try again?"
                            : evaluation.reason === "invalid_expected"
                              ? "This target cannot be evaluated as a word or phrase."
                              : "The recognizer did not return usable speech — want to try again?"}
                    </p>
                    {evaluation.transcript && (
                      <p className="text-neutral-400 mt-0.5">
                        Recognized:{" "}
                        <span className="font-mono text-amber-300">"{evaluation.transcript}"</span>
                      </p>
                    )}
                  </div>
                </div>
              )}

              {/* Vocabulary bridge */}
              {cardAlreadyExists === false && !cardGenerated && (
                <div className="animate-in fade-in duration-200">
                  <button
                    id="btn-add-to-vocabulary"
                    onClick={() => addToVocabMutation.mutate()}
                    disabled={addToVocabMutation.isPending}
                    className="w-full flex items-center justify-center gap-2.5 px-4 py-3 rounded-xl border border-emerald-500/30 bg-emerald-500/5 hover:bg-emerald-500/10 text-emerald-300 hover:text-emerald-200 text-xs font-semibold transition-all duration-200 disabled:opacity-50"
                  >
                    {addToVocabMutation.isPending ? (
                      <>
                        <Loader2 size={14} className="animate-spin" />
                        Generating full vocabulary card…
                      </>
                    ) : (
                      <>
                        <Plus size={14} />+ Also add to my vocabulary
                      </>
                    )}
                  </button>
                  <p className="mt-2 text-[11px] leading-relaxed text-neutral-500 text-center">
                    Reuses this analysis' AI transcription suggestion in your Library card; it stays
                    labelled as an unverified AI suggestion.
                  </p>
                </div>
              )}

              {cardGenerated && (
                <div className="flex items-center gap-2 text-xs text-emerald-400/80 justify-center">
                  <CheckCircle2 size={13} />
                  <span>Added to your Library — full card ready!</span>
                </div>
              )}
            </div>
          )}

          {/* Fallback note if SpeechRecognition unsupported */}
          {!speechSupported && (
            <div className="p-3 rounded-xl bg-white/5 border border-white/10 text-xs text-neutral-400 text-left">
              ℹ️ Speech recognition is unavailable in this browser. You can still record up to{" "}
              {MAX_RECORDING_SECONDS} seconds, listen back, and review the pitch chart below — no
              pronunciation score is calculated.
            </div>
          )}

          {/* Audio Take Playback */}
          {audioUrl && (
            <div className="flex flex-col items-center gap-2 pt-2">
              <button
                onClick={() => void togglePlayRecord()}
                disabled={takePlayback === "starting" || isBusy}
                aria-pressed={takePlayback === "playing"}
                className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-xs text-white flex items-center gap-2 border border-white/10 transition disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {takePlayback === "playing" ? <Pause size={14} /> : <Play size={14} />}
                <span>
                  {takePlayback === "starting"
                    ? "Starting…"
                    : takePlayback === "playing"
                      ? "Pause Take"
                      : "Listen to My Take"}
                </span>
              </button>
              {playbackError && (
                <p role="alert" className="text-xs text-amber-300">
                  {playbackError}
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Pitch Contour Chart */}
      {audioBlob && (
        <div className="animate-in fade-in duration-300">
          <Suspense
            fallback={
              <div className="glass-panel p-4 mt-3 text-xs text-muted-foreground">
                Loading pitch chart…
              </div>
            }
          >
            <PitchContourChart blob={audioBlob} />
          </Suspense>
        </div>
      )}

      {/* Footer */}
      <div className="flex items-center justify-between pt-2">
        <button
          onClick={resetAttempt}
          disabled={isBusy}
          className="px-4 py-2.5 rounded-xl border border-white/10 bg-white/5 hover:bg-white/10 text-xs text-neutral-300 hover:text-white flex items-center gap-1.5 transition disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <RotateCcw size={14} />
          <span>🔁 Try Again</span>
        </button>

        <button
          id="btn-next-word"
          onClick={handleNextWord}
          disabled={isBusy}
          className="btn-crimson font-audiowide text-xs tracking-wider uppercase px-6 py-2.5 rounded-xl flex items-center gap-2 shadow-lg disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <span>{currentIndex < challenges.length - 1 ? "Next Word →" : "Done ✓"}</span>
        </button>
      </div>
    </div>
  );
}

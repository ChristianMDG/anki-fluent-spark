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
  type PronunciationCoachContext,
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
  evaluateSpeechRecognitionEvent,
  type PronunciationEvaluation,
} from "@/lib/pronunciation-evaluation";
import {
  capturePronunciationAttemptContext,
  PronunciationRecognitionCoordinator,
  RECOGNITION_STOP_GRACE_MS,
  canNavigateFromPronunciationAttempt,
  isPronunciationAttemptLocked,
  resolvePracticeAttemptSaveOwner,
  resolvePronunciationAttemptFeedback,
  shouldApplyPracticeSaveResponse,
  type PracticeAttemptOwnerBinding,
  type PronunciationAttemptContext,
  type PronunciationPracticeSavePhase,
} from "@/lib/pronunciation-attempt";
const PitchContourChart = lazy(() =>
  import("@/components/fluency/PitchContourChart").then((m) => ({
    default: m.PitchContourChart,
  })),
);
import { analyzePronunciationChallenge, generateVocabCard } from "@/lib/vocab.functions";
import { lookupPronunciationReference } from "@/lib/pronunciation-reference.functions";
import { findExistingCardByWord } from "@/lib/queries";
import { PronunciationHistoryPanel } from "@/components/PronunciationHistoryPanel";
import {
  buildCompletedPracticeSessionInput,
  createPendingPracticeAttempt,
  createPracticeClientEventId,
  markPracticeAttemptEvaluationFinal,
  markPracticeAttemptRecordingCompleted,
  markPracticeAttemptSaveFailed,
  markPracticeAttemptSaved,
  markPracticeAttemptSaving,
  resolvePronunciationPracticeResume,
  type PendingPracticeAttempt,
} from "@/lib/pronunciation-history";
import {
  PRONUNCIATION_HISTORY_QUERY_KEY,
  savePronunciationPracticeSession,
} from "@/lib/pronunciation-history-data";
import {
  beginPronunciationSave,
  buildPronunciationCardSaveRequest,
  createPronunciationLibrarySaveState,
  resolvePronunciationExistingCheck,
  resolvePronunciationExistingCheckFailure,
  resolvePronunciationSaveError,
  resolvePronunciationSaveSuccess,
  type PronunciationLibrarySaveState,
} from "@/lib/pronunciation-library-save";
import {
  buildPronunciationReferenceLookupRequest,
  buildPronunciationReferenceQueryKey,
  describePronunciationReferenceAccent,
  formatPronunciationReferenceTargetAccent,
  getPronunciationReferenceValidationDisclosure,
  hasPronunciationReferenceContext,
  type PronunciationReferenceClientEntry,
  type PronunciationReferenceClientResult,
  type PronunciationReferenceContext,
} from "@/lib/pronunciation-reference-view";
import {
  applyPronunciationContextAnalysisFailure,
  applyPronunciationContextAnalysisSuccess,
  beginPronunciationContextChange,
  createPronunciationContextSession,
  getDisplayedPronunciationAnalysis,
  isCurrentPronunciationContextRequest,
  isPronunciationContextError,
  isPronunciationContextLoading,
  type PronunciationContextAnalysisRequest,
  type PronunciationContextSessionState,
} from "@/lib/pronunciation-context-session";
import { comparePronunciationReferenceWithAnalysis } from "@/lib/pronunciation-coherence";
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
  BookOpenCheck,
  ExternalLink,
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

/**
 * Neutral challenge used while a context-specific analysis is loading or has
 * failed. It keeps the word available for recording/TTS but carries no old
 * IPA, stress, tip or confusable from a different context.
 */
function buildContextPlaceholderChallenge(
  base: PronunciationChallengeBase,
): PronunciationChallengeBase {
  return {
    id: base.id,
    category: base.category,
    categoryLabel: base.categoryLabel,
    targetWord: base.targetWord,
    ipa: { source: "ai_suggestion", suggestion: null, accent: null },
    tip: "",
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
    onSuccess: (result, wordOrPhrase) => {
      qc.invalidateQueries({ queryKey: ["custom-pronunciation-items"] });
      if (result.reference) {
        qc.setQueryData(buildPronunciationReferenceQueryKey(wordOrPhrase, {}), result.reference);
      }
      const challenge = buildCustomPronunciationChallenge(
        `custom-${Date.now()}`,
        wordOrPhrase.trim(),
        result.analysis,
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

  function handleHistoryPractice(word: string) {
    if (analysisMutation.isPending) return;
    const plan = resolvePronunciationPracticeResume(word, recentItems);
    if (plan.kind === "cached") {
      const cachedAnalysis = pronunciationAnalysisFromCacheRow(plan.item, plan.item.word_or_phrase);
      if (cachedAnalysis) {
        handleRecentSelect(plan.item);
        return;
      }
    }
    const cleanWord = plan.kind === "analyse" ? plan.word : word.trim();
    if (!cleanWord) return;
    analysisMutation.mutate(cleanWord);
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
          Type any English word or expression. Each lookup keeps three layers separate: an external{" "}
          <span className="text-sky-300">documentary reference</span> (source, validation state,
          accent and licensed audio when available), a clearly labelled{" "}
          <span className="text-amber-300">AI-generated pedagogical suggestion</span> (Gemini), and{" "}
          <span className="text-neutral-200">browser text-to-speech</span> for practice. AI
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
            the uncertainty notes and verify important details elsewhere. The separate documentary
            reference section uses external sources and never treats AI output as a verified
            reference.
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

      <PronunciationHistoryPanel
        onPracticeWord={handleHistoryPractice}
        isStartingPractice={analysisMutation.isPending}
      />

      {/* Previously analysed — cached AI analyses, not practice activity */}
      {(recentLoading || recentItems.length > 0) && (
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <Clock size={15} className="text-[var(--color-gold)]" />
            Previously analysed (cached)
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
            Click any word to reopen its cached AI analysis — no new AI call needed. Reopening a
            cached analysis is not a practice session.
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
      ["Airflow", analysis.placement.airflow],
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
// DOCUMENTARY PRONUNCIATION REFERENCE
// ===========================================================================

function DocumentaryReferencePanel({
  word,
  analysis,
  context,
  onContextChange,
  contextLocked,
  isAnalysisPending,
  referenceResult,
  isReferencePending,
  isReferenceError,
  isReferenceFetching,
  onRetryReference,
}: {
  word: string;
  analysis?: PronunciationAnalysis | null;
  context: PronunciationReferenceContext;
  onContextChange: (next: PronunciationReferenceContext) => void;
  contextLocked: boolean;
  isAnalysisPending: boolean;
  referenceResult: PronunciationReferenceClientResult | undefined;
  isReferencePending: boolean;
  isReferenceError: boolean;
  isReferenceFetching: boolean;
  onRetryReference: () => void;
}) {
  return (
    <section
      id="documentary-pronunciation-reference"
      className="glass-panel p-6 rounded-3xl border border-sky-500/25 bg-sky-500/[0.03] space-y-4 text-left"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2 label-mono text-[11px] tracking-wider text-sky-300">
            <BookOpenCheck size={16} /> 1 · DOCUMENTARY REFERENCE
          </div>
          <p className="text-[11px] leading-relaxed text-neutral-400 max-w-2xl">
            External source data (Wiktionary / CMUdict). This section is kept separate from the
            Gemini pedagogical suggestion and from browser text-to-speech. Validation state and
            source provenance are shown exactly as recorded — candidate and derived entries are
            never presented as verified.
          </p>
        </div>
        <span className="text-[10px] font-semibold uppercase tracking-wider text-sky-200 border border-sky-400/30 bg-sky-400/10 rounded-full px-2.5 py-1">
          Not AI-generated
        </span>
      </div>

      {isReferencePending ? (
        <div className="flex items-center gap-2.5 text-xs text-sky-200/80">
          <Loader2 size={14} className="animate-spin" />
          <span>
            {isAnalysisPending
              ? "Loading the documentary reference for the selected context…"
              : "Looking up external documentary references…"}
          </span>
        </div>
      ) : isReferenceError || !referenceResult ? (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-xs text-amber-200 space-y-2">
          <p className="font-semibold text-amber-300">
            Documentary pronunciation reference is temporarily unavailable.
          </p>
          <p className="leading-relaxed text-amber-100/80">
            No documentary entry is shown for now. You can still use the clearly labelled AI
            suggestion and browser voice below.
          </p>
          <button
            type="button"
            onClick={onRetryReference}
            className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-400/10 px-2.5 py-1.5 font-semibold text-amber-200 hover:bg-amber-400/20 transition"
          >
            <RotateCcw size={12} /> Retry documentary lookup
          </button>
        </div>
      ) : (
        <DocumentaryReferenceResult
          result={referenceResult}
          analysis={analysis}
          context={context}
          onContextChange={onContextChange}
          contextLocked={contextLocked}
          isRefreshing={isReferenceFetching}
          isAnalysisPending={isAnalysisPending}
        />
      )}
    </section>
  );
}

function DocumentaryReferenceResult({
  result,
  analysis,
  context,
  onContextChange,
  contextLocked,
  isRefreshing,
  isAnalysisPending,
}: {
  result: PronunciationReferenceClientResult;
  analysis?: PronunciationAnalysis | null;
  context: PronunciationReferenceContext;
  onContextChange: (next: PronunciationReferenceContext) => void;
  contextLocked: boolean;
  isRefreshing: boolean;
  isAnalysisPending: boolean;
}) {
  const entries = result.entries;
  const variantOptions = Array.from(
    new Set(
      entries
        .map((entry) => entry.grammaticalVariant)
        .filter((value): value is string => Boolean(value)),
    ),
  );
  const accentOptions = Array.from(
    new Set(
      entries
        .map((entry) => entry.accent.targetAccent)
        .filter(
          (
            value,
          ): value is NonNullable<PronunciationReferenceClientEntry["accent"]["targetAccent"]> =>
            value !== null,
        ),
    ),
  );
  const senseOptions = Array.from(
    new Set(entries.map((entry) => entry.sense).filter((value): value is string => Boolean(value))),
  );
  const hasContext = hasPronunciationReferenceContext(context);
  const candidateIdSet = new Set(result.ambiguousCandidateIds);
  const candidates =
    result.status === "ambiguous"
      ? entries.filter((entry) => candidateIdSet.has(entry.id))
      : entries;
  const resolvedEntry =
    result.status === "resolved" && result.resolvedEntryId
      ? (entries.find((entry) => entry.id === result.resolvedEntryId) ?? null)
      : null;
  const remainingEntries = resolvedEntry
    ? entries.filter((entry) => entry.id !== resolvedEntry.id)
    : [];

  const contextControls = (
    <ReferenceContextControls
      variants={variantOptions}
      accents={accentOptions}
      senses={senseOptions}
      context={context}
      disabled={contextLocked}
      onChange={onContextChange}
    />
  );

  if (result.status === "unavailable" || result.status === "error") {
    return (
      <div className="space-y-3 text-xs">
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 space-y-2">
          <p className="font-semibold text-amber-300">
            No documentary pronunciation source is available for this word right now.
          </p>
          <p className="leading-relaxed text-amber-100/80">
            External providers may be temporarily unreachable. This does not affect the AI
            suggestion or browser TTS below, which remain separate and clearly labelled.
          </p>
          {result.providers.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {result.providers.map((provider) => (
                <span
                  key={`${provider.provider}-${provider.status}`}
                  className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] text-neutral-300"
                  title={provider.error?.message ?? provider.status}
                >
                  {provider.providerLabel}: {provider.status}
                  {provider.error ? ` (${provider.error.code})` : ""}
                </span>
              ))}
            </div>
          )}
          {result.issues.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-4 leading-relaxed text-amber-100/80">
              {result.issues.map((issue, index) => (
                <li key={`${index}-${issue}`}>{issue}</li>
              ))}
            </ul>
          )}
        </div>
        <ReferenceComparisonNotice
          result={result}
          analysis={analysis}
          pending={isAnalysisPending}
        />
      </div>
    );
  }

  if (result.status === "invalid_word") {
    return (
      <div className="space-y-3 text-xs">
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-amber-100/80 space-y-1">
          <p className="font-semibold text-amber-300">
            This input cannot be looked up as a documentary reference.
          </p>
          <p className="leading-relaxed">
            Enter a single English word or short expression. The AI suggestion and browser TTS below
            remain separate and unchanged.
          </p>
        </div>
        <ReferenceComparisonNotice
          result={result}
          analysis={analysis}
          pending={isAnalysisPending}
        />
      </div>
    );
  }

  if (result.status === "not_found") {
    return (
      <div className="space-y-3 text-xs">
        <div className="rounded-xl border border-white/10 bg-white/5 p-3 text-neutral-300">
          <p className="font-semibold text-white">
            {entries.length > 0
              ? "No documentary variant matches the selected context."
              : "No documentary pronunciation reference was found for this word."}
          </p>
          <p className="mt-1 leading-relaxed text-neutral-400">
            {entries.length > 0
              ? "Choose another context or show all available variants. No variant is selected automatically."
              : "Try another spelling, or rely on the clearly labelled AI suggestion below while keeping its limits in mind."}
          </p>
          {result.providers.some((provider) => provider.status === "error") && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {result.providers
                .filter((provider) => provider.status === "error")
                .map((provider) => (
                  <span
                    key={provider.provider}
                    className="rounded-full border border-amber-400/20 bg-amber-400/5 px-2 py-0.5 text-[10px] text-amber-200"
                  >
                    {provider.providerLabel}: unavailable
                  </span>
                ))}
            </div>
          )}
        </div>
        <ReferenceComparisonNotice
          result={result}
          analysis={analysis}
          pending={isAnalysisPending}
        />
        {entries.length > 0 && (
          <>
            {contextControls}
            <div className="space-y-2">
              {entries.map((entry) => (
                <ReferenceEntryCard key={entry.id} entry={entry} />
              ))}
            </div>
          </>
        )}
      </div>
    );
  }

  if (result.status === "ambiguous") {
    return (
      <div className="space-y-3 text-xs">
        <div className="rounded-xl border border-sky-400/30 bg-sky-400/5 p-3">
          <p className="font-semibold text-sky-200">
            Context needed — {candidates.length || entries.length} variants available
          </p>
          <p className="mt-1 leading-relaxed text-neutral-300">
            No variant is chosen automatically. The source keeps grammatical and dialectal
            distinctions separate; select a context option below or check each variant.
          </p>
        </div>
        <ReferenceComparisonNotice
          result={result}
          analysis={analysis}
          pending={isAnalysisPending}
        />
        {contextControls}
        <div className="space-y-2">
          {candidates.map((entry) => (
            <ReferenceEntryCard key={entry.id} entry={entry} />
          ))}
        </div>
      </div>
    );
  }

  // resolved
  return (
    <div className="space-y-3 text-xs">
      {hasContext && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-400/20 bg-sky-400/5 px-3 py-2 text-[11px] text-sky-100/80">
          <span>
            Context applied:
            {context.grammaticalVariant
              ? ` grammatical variant "${context.grammaticalVariant}"`
              : ""}
            {context.grammaticalVariant && (context.accent || context.sense) ? " · " : ""}
            {context.accent
              ? ` accent "${formatPronunciationReferenceTargetAccent(context.accent)}"`
              : ""}
            {context.accent && context.sense ? " · " : ""}
            {context.sense ? ` sense "${context.sense}"` : ""}
          </span>
          <button
            type="button"
            onClick={() => onContextChange({})}
            disabled={contextLocked}
            className="rounded-lg border border-sky-300/30 bg-sky-300/10 px-2 py-1 font-semibold text-sky-100 hover:bg-sky-300/20 transition disabled:opacity-40 disabled:cursor-not-allowed"
          >
            Show all variants
          </button>
        </div>
      )}
      {resolvedEntry ? (
        <ReferenceEntryCard entry={resolvedEntry} highlighted />
      ) : (
        <p className="text-neutral-400">
          The resolved documentary variant could not be displayed safely.
        </p>
      )}
      <ReferenceComparisonNotice result={result} analysis={analysis} pending={isAnalysisPending} />
      {(remainingEntries.length > 0 || entries.length > 1) && (
        <div className="space-y-2">
          {contextControls}
          {remainingEntries.length > 0 && (
            <details className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
              <summary className="cursor-pointer text-[11px] font-semibold text-neutral-300">
                Other variants available in the source ({remainingEntries.length})
              </summary>
              <div className="mt-2 space-y-2">
                {remainingEntries.map((entry) => (
                  <ReferenceEntryCard key={entry.id} entry={entry} />
                ))}
              </div>
            </details>
          )}
        </div>
      )}
      {isRefreshing && (
        <p className="flex items-center gap-1.5 text-[11px] text-neutral-400">
          <Loader2 size={11} className="animate-spin" /> Updating reference…
        </p>
      )}
    </div>
  );
}

function ReferenceComparisonNotice({
  result,
  analysis,
  pending = false,
}: {
  result: PronunciationReferenceClientResult;
  analysis?: PronunciationAnalysis | null;
  pending?: boolean;
}) {
  if (pending) {
    return (
      <div
        data-reference-comparison="pending"
        className="rounded-xl border border-white/10 bg-white/[0.03] p-3 text-[11px] text-neutral-400"
      >
        <p className="font-semibold text-white/90">AI suggestion vs documentary reference</p>
        <p className="leading-relaxed">
          Refreshing the AI suggestion for the selected context; the comparison will update when the
          analysis matches the current context.
        </p>
      </div>
    );
  }

  const comparison = comparePronunciationReferenceWithAnalysis({
    reference: result,
    analysis,
  });
  const tone =
    comparison.status === "aligned"
      ? "border-emerald-400/25 bg-emerald-400/[0.05] text-emerald-100/80"
      : comparison.status === "accent_difference" || comparison.status === "reference_ambiguous"
        ? "border-sky-400/25 bg-sky-400/[0.05] text-sky-100/80"
        : comparison.status === "possible_divergence" ||
            comparison.status === "unclassified_difference"
          ? "border-amber-400/30 bg-amber-400/[0.05] text-amber-100/80"
          : "border-white/10 bg-white/[0.03] text-neutral-400";

  return (
    <div
      data-reference-comparison={comparison.status}
      className={`rounded-xl border p-3 text-[11px] space-y-1 ${tone}`}
    >
      <p className="font-semibold text-white/90">AI suggestion vs documentary reference</p>
      <p className="leading-relaxed">{comparison.summary}</p>
      <p className="leading-relaxed opacity-90">{comparison.detail}</p>
    </div>
  );
}

function ReferenceContextControls({
  variants,
  accents,
  senses,
  context,
  disabled = false,
  onChange,
}: {
  variants: readonly string[];
  accents: readonly NonNullable<PronunciationReferenceClientEntry["accent"]["targetAccent"]>[];
  senses: readonly string[];
  context: PronunciationReferenceContext;
  disabled?: boolean;
  onChange: (next: PronunciationReferenceContext) => void;
}) {
  const hasContext = hasPronunciationReferenceContext(context);
  if (variants.length === 0 && accents.length === 0 && senses.length === 0 && !hasContext) {
    return null;
  }

  return (
    <div className="rounded-xl border border-white/10 bg-white/[0.04] p-3 space-y-2 text-[11px]">
      <p className="font-semibold text-neutral-200">
        Refine by context (optional — also refreshes the AI suggestion)
      </p>
      {disabled && (
        <p className="leading-relaxed text-neutral-400">
          Context is locked while this pronunciation attempt is recording or being saved.
        </p>
      )}
      {variants.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-neutral-400">Grammatical:</span>
          {variants.map((variant) => {
            const active = context.grammaticalVariant === variant;
            return (
              <button
                key={variant}
                type="button"
                aria-pressed={active}
                disabled={disabled}
                onClick={() =>
                  onChange({
                    ...context,
                    grammaticalVariant: active ? undefined : variant,
                  })
                }
                className={`rounded-lg border px-2 py-1 transition disabled:opacity-40 disabled:cursor-not-allowed ${
                  active
                    ? "border-sky-300/50 bg-sky-400/20 text-sky-100"
                    : "border-white/10 bg-white/5 text-neutral-300 hover:bg-white/10"
                }`}
              >
                {variant}
              </button>
            );
          })}
        </div>
      )}
      {accents.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-neutral-400">Classified accent:</span>
          {accents.map((accent) => {
            const active = context.accent === accent;
            return (
              <button
                key={accent}
                type="button"
                aria-pressed={active}
                disabled={disabled}
                onClick={() =>
                  onChange({
                    ...context,
                    accent: active ? undefined : accent,
                  })
                }
                className={`rounded-lg border px-2 py-1 transition disabled:opacity-40 disabled:cursor-not-allowed ${
                  active
                    ? "border-sky-300/50 bg-sky-400/20 text-sky-100"
                    : "border-white/10 bg-white/5 text-neutral-300 hover:bg-white/10"
                }`}
              >
                {accent === "general_american" ? "General American (US)" : "SSBE (UK)"}
              </button>
            );
          })}
        </div>
      )}
      {senses.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-neutral-400">Sense:</span>
          {senses.map((sense) => {
            const active = context.sense === sense;
            return (
              <button
                key={sense}
                type="button"
                aria-pressed={active}
                disabled={disabled}
                onClick={() =>
                  onChange({
                    ...context,
                    sense: active ? undefined : sense,
                  })
                }
                className={`rounded-lg border px-2 py-1 transition disabled:opacity-40 disabled:cursor-not-allowed ${
                  active
                    ? "border-sky-300/50 bg-sky-400/20 text-sky-100"
                    : "border-white/10 bg-white/5 text-neutral-300 hover:bg-white/10"
                }`}
              >
                {sense}
              </button>
            );
          })}
        </div>
      )}
      {variants.length === 0 && accents.length === 0 && senses.length === 0 && (
        <p className="leading-relaxed text-neutral-400">
          This source does not label grammatical, accent or sense variants. Ask which meaning or
          usage is intended rather than assuming one pronunciation.
        </p>
      )}
      {hasContext && (
        <button
          type="button"
          onClick={() => onChange({})}
          disabled={disabled}
          className="rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-neutral-300 hover:bg-white/10 transition disabled:opacity-40 disabled:cursor-not-allowed"
        >
          Clear context / show all variants
        </button>
      )}
    </div>
  );
}

function ReferenceEntryCard({
  entry,
  highlighted = false,
}: {
  entry: PronunciationReferenceClientEntry;
  highlighted?: boolean;
}) {
  const validation = getPronunciationReferenceValidationDisclosure(entry.validation.state);
  const accent = describePronunciationReferenceAccent(entry.accent);
  const validationTone = validation.verified
    ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-200"
    : entry.validation.state === "derived_reference"
      ? "border-amber-400/40 bg-amber-400/10 text-amber-200"
      : "border-orange-400/40 bg-orange-400/10 text-orange-200";

  return (
    <article
      className={`rounded-xl border p-3.5 space-y-2.5 ${
        highlighted ? "border-sky-400/40 bg-sky-400/[0.07]" : "border-white/10 bg-white/[0.03]"
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-base text-white">
              {entry.transcription?.ipa ?? "IPA not provided"}
            </span>
            {entry.transcription?.type && (
              <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] text-neutral-300">
                {entry.transcription.type}
              </span>
            )}
            {entry.grammaticalVariant && (
              <span className="rounded-full border border-sky-400/25 bg-sky-400/10 px-2 py-0.5 text-[10px] text-sky-200">
                {entry.grammaticalVariant}
              </span>
            )}
            {entry.sense && (
              <span className="rounded-full border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] text-neutral-300">
                sense: {entry.sense}
              </span>
            )}
          </div>
          <p className="text-[11px] text-neutral-300">
            <span className="font-semibold">Accent:</span>{" "}
            <span className={accent.classified ? "text-emerald-200" : "text-neutral-200"}>
              {accent.label}
            </span>
            {accent.detail ? <span className="text-neutral-400"> — {accent.detail}</span> : null}
          </p>
        </div>
        <span
          className={`rounded-full border px-2.5 py-1 text-[10px] font-semibold ${validationTone}`}
        >
          {validation.label}
        </span>
      </div>

      <p className="text-[11px] leading-relaxed text-neutral-400">{validation.detail}</p>

      <div className="space-y-1 border-t border-white/10 pt-2.5 text-[11px] text-neutral-400">
        <p>
          <span className="font-semibold text-neutral-300">Source:</span>{" "}
          <a
            href={entry.source.sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-sky-300 underline decoration-sky-400/40 hover:text-sky-200"
          >
            {entry.source.providerLabel}
            <ExternalLink size={10} />
          </a>
          {entry.source.revision ? (
            <span className="text-neutral-500"> · revision {entry.source.revision}</span>
          ) : null}
        </p>
        {entry.source.license ? (
          <p>
            <span className="font-semibold text-neutral-300">License:</span>{" "}
            {entry.source.license.url ? (
              <a
                href={entry.source.license.url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-sky-300 underline decoration-sky-400/40 hover:text-sky-200"
              >
                {entry.source.license.name}
              </a>
            ) : (
              entry.source.license.name
            )}{" "}
            ({entry.source.license.id})
          </p>
        ) : (
          <p>License not specified by this source.</p>
        )}
        {entry.source.attribution ? (
          <p>
            <span className="font-semibold text-neutral-300">Attribution:</span>{" "}
            {entry.source.attribution.text}
          </p>
        ) : (
          <p>Attribution not specified by this source.</p>
        )}
      </div>

      <div className="border-t border-white/10 pt-2.5 text-[11px] text-neutral-400 space-y-2">
        {entry.audio.status === "available" ? (
          entry.audio.files.map((file, index) => (
            <div
              key={`${file.url}-${index}`}
              className="rounded-lg border border-sky-400/20 bg-sky-400/[0.04] p-2.5 space-y-1.5"
            >
              <p className="font-semibold text-sky-200">External source audio (licensed)</p>
              <audio controls preload="none" src={file.url} className="h-9 w-full" />
              <p className="text-[10px] leading-relaxed text-neutral-400">
                License:{" "}
                {file.license.url ? (
                  <a
                    href={file.license.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-sky-300 underline decoration-sky-400/40 hover:text-sky-200"
                  >
                    {file.license.name}
                  </a>
                ) : (
                  file.license.name
                )}{" "}
                ({file.license.id}) · Attribution: {file.attribution.text}
                {file.sourcePageUrl ? (
                  <>
                    {" · "}
                    <a
                      href={file.sourcePageUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-sky-300 underline decoration-sky-400/40 hover:text-sky-200"
                    >
                      file page
                    </a>
                  </>
                ) : null}
              </p>
            </div>
          ))
        ) : entry.audio.status === "unusable" ? (
          <p>
            External audio in this source is not offered because its license or attribution could
            not be verified.
          </p>
        ) : entry.audio.status === "unknown" ? (
          <p>Audio availability could not be determined from this source.</p>
        ) : (
          <p>No external audio in this source.</p>
        )}
      </div>
    </article>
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
  const baseChallenge = challenges[currentIndex];
  const analyzeFn = useServerFn(analyzePronunciationChallenge);
  const [contextSession, setContextSession] = useState<PronunciationContextSessionState>(() =>
    createPronunciationContextSession(baseChallenge.targetWord),
  );
  const contextSessionRef = useRef(contextSession);
  const attemptLockedRef = useRef(false);
  const startingRef = useRef(false);
  const commitContextSession = useCallback((next: PronunciationContextSessionState) => {
    contextSessionRef.current = next;
    setContextSession(next);
  }, []);
  // The context key contains the current word; never derive presentation from
  // a previous word's session state during the render before its reset effect.
  const activeContextSession =
    contextSession.word === baseChallenge.targetWord
      ? contextSession
      : createPronunciationContextSession(baseChallenge.targetWord);

  // A context-specific re-analysis stays local to this session: the word-only
  // cache is preserved and the server validates/returns AI-suggestion data only.
  // The same server call also returns the reference for this exact context so
  // the panel can reuse it instead of issuing a second lookup.
  const reanalysisMutation = useMutation({
    mutationFn: async (variables: { request: PronunciationContextAnalysisRequest }) =>
      await analyzeFn({
        data: {
          wordOrPhrase: variables.request.word,
          context: variables.request.context,
        },
      }),
  });

  const displayedAnalysis = getDisplayedPronunciationAnalysis(
    activeContextSession,
    baseChallenge.analysis,
  );
  const currentChallenge = displayedAnalysis
    ? buildCustomPronunciationChallenge(
        baseChallenge.id,
        baseChallenge.targetWord,
        displayedAnalysis,
      )
    : buildContextPlaceholderChallenge(baseChallenge);
  const analysis = displayedAnalysis;
  const isContextAnalysisPending = isPronunciationContextLoading(activeContextSession);
  const isContextAnalysisError = isPronunciationContextError(activeContextSession);
  const isAiGenerated =
    analysis?.source === "ai_suggestion" || currentChallenge.ipa.source === "ai_suggestion";

  // The reference lookup lives at session level so the save payload can keep
  // the resolved documentary context, while the panel below only renders it.
  const lookupReferenceFn = useServerFn(lookupPronunciationReference);
  const referenceQuery = useQuery({
    queryKey: buildPronunciationReferenceQueryKey(
      currentChallenge.targetWord,
      activeContextSession.context,
    ),
    queryFn: async () =>
      await lookupReferenceFn({
        data: buildPronunciationReferenceLookupRequest(
          currentChallenge.targetWord,
          activeContextSession.context,
        ),
      }),
    enabled: Boolean(currentChallenge.targetWord.trim()) && !isContextAnalysisPending,
    retry: false,
    staleTime: 5 * 60_000,
  });

  function handleReferenceContextChange(next: PronunciationReferenceContext) {
    if (attemptLockedRef.current || startingRef.current) return;
    const transition = beginPronunciationContextChange(
      contextSessionRef.current,
      baseChallenge.targetWord,
      next,
    );
    commitContextSession(transition.state);
    const request = transition.request;
    if (!request) return;

    reanalysisMutation.mutate(
      { request },
      {
        onSuccess: (result) => {
          const current = contextSessionRef.current;
          if (!isCurrentPronunciationContextRequest(current, request)) return;
          if (result.reference) {
            qc.setQueryData(
              buildPronunciationReferenceQueryKey(request.word, request.context),
              result.reference,
            );
          }
          const applied = applyPronunciationContextAnalysisSuccess(current, request, {
            analysis: result.analysis,
            reference: result.reference,
          });
          if (applied.accepted) commitContextSession(applied.state);
        },
        onError: (error) => {
          const current = contextSessionRef.current;
          if (!isCurrentPronunciationContextRequest(current, request)) return;
          const message = clientErrorMessage(
            error,
            "Could not refresh the AI suggestion for this context.",
          );
          const applied = applyPronunciationContextAnalysisFailure(current, request, message);
          if (!applied.accepted) return;
          commitContextSession(applied.state);
          toast.error(
            `${message} No previous AI suggestion is shown because it does not match the selected context.`,
          );
        },
      },
    );
  }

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
  const attemptRuntimeRef = useRef<{
    attemptId: number;
    coordinator: PronunciationRecognitionCoordinator;
    timeoutId: ReturnType<typeof setTimeout> | null;
  } | null>(null);
  const attemptContextRef = useRef<{
    attemptId: number;
    context: PronunciationAttemptContext;
  } | null>(null);
  const practiceAttemptOwnerRef = useRef<PracticeAttemptOwnerBinding | null>(null);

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
  const [saveState, setSaveState] = useState<PronunciationLibrarySaveState>(() =>
    createPronunciationLibrarySaveState(baseChallenge.targetWord),
  );
  const saveLockRef = useRef(false);
  const saveAttemptRef = useRef(0);
  const currentWordRef = useRef(currentChallenge.targetWord);
  currentWordRef.current = currentChallenge.targetWord;
  const genCardFn = useServerFn(generateVocabCard);

  // Practice history persistence (one session per completed recorded take).
  type PracticeSaveViewState =
    | { status: "idle" }
    | { status: "finalizing" }
    | { status: "saving" }
    | { status: "saved"; sessionId: string }
    | { status: "error"; message: string };
  const [practiceSaveView, setPracticeSaveView] = useState<PracticeSaveViewState>({
    status: "idle",
  });
  const pendingPracticeAttemptRef = useRef<PendingPracticeAttempt | null>(null);

  const savePhase: PronunciationPracticeSavePhase =
    practiceSaveView.status === "finalizing"
      ? "finalizing"
      : practiceSaveView.status === "saving"
        ? "saving"
        : practiceSaveView.status === "saved"
          ? "saved"
          : practiceSaveView.status === "error"
            ? "error"
            : "idle";
  const attemptLifecycle = { recorderStatus, savePhase };
  const canNavigateAttempt = canNavigateFromPronunciationAttempt(attemptLifecycle);
  const isAttemptLocked = isPronunciationAttemptLocked(attemptLifecycle);
  attemptLockedRef.current = isAttemptLocked;

  const clearAttemptRuntime = useCallback(() => {
    const runtime = attemptRuntimeRef.current;
    if (runtime?.timeoutId !== null && runtime?.timeoutId !== undefined) {
      clearTimeout(runtime.timeoutId);
    }
    attemptRuntimeRef.current = null;
  }, []);

  const flushPracticeAttempt = useCallback(
    async (attempt: PendingPracticeAttempt) => {
      const current = pendingPracticeAttemptRef.current;
      if (!current || current.attemptId !== attempt.attemptId || current.saved || current.saving) {
        return;
      }
      const input = buildCompletedPracticeSessionInput(current);
      if (!input) return;

      pendingPracticeAttemptRef.current = markPracticeAttemptSaving(current);
      setPracticeSaveView({ status: "saving" });

      const isCurrentAttempt = () =>
        shouldApplyPracticeSaveResponse({
          attemptId: current.attemptId,
          attemptWord: current.word,
          activeAttemptId: attemptIdRef.current,
          pendingAttemptId: pendingPracticeAttemptRef.current?.attemptId ?? null,
          currentWord: currentWordRef.current,
        });

      try {
        const binding = await resolvePracticeAttemptSaveOwner({
          attemptId: current.attemptId,
          storedBinding: practiceAttemptOwnerRef.current,
          getAuthenticatedUserId: async () => {
            const {
              data: { user },
              error,
            } = await supabase.auth.getUser();
            if (error) {
              throw new Error(clientErrorMessage(error, "Could not verify your account."));
            }
            return user?.id ?? null;
          },
        });
        practiceAttemptOwnerRef.current = binding;
        const outcome = await savePronunciationPracticeSession(input, {
          userId: binding.userId,
        });
        qc.invalidateQueries({ queryKey: PRONUNCIATION_HISTORY_QUERY_KEY });
        if (isCurrentAttempt()) {
          const latest = pendingPracticeAttemptRef.current;
          if (latest && latest.attemptId === current.attemptId) {
            pendingPracticeAttemptRef.current = markPracticeAttemptSaved(latest);
            setPracticeSaveView({ status: "saved", sessionId: outcome.session.id });
          }
        }
      } catch (err) {
        const message = clientErrorMessage(
          err,
          "Could not save this practice session. It was not recorded.",
        );
        if (isCurrentAttempt()) {
          const latest = pendingPracticeAttemptRef.current;
          if (latest && latest.attemptId === current.attemptId) {
            pendingPracticeAttemptRef.current = markPracticeAttemptSaveFailed(latest);
            setPracticeSaveView({ status: "error", message });
            toast.error(message);
          }
        }
      }
    },
    [qc],
  );

  const applyPracticeEvaluationFinalization = useCallback(
    (
      attemptId: number,
      finalization: { finalized: boolean; evaluation: PronunciationEvaluation | null },
    ) => {
      if (!finalization.finalized) return;
      const current = pendingPracticeAttemptRef.current;
      if (!current || current.attemptId !== attemptId || current.evaluationFinalized) return;
      if (!current.recordingCompleted) return;

      const runtime = attemptRuntimeRef.current;
      if (runtime?.attemptId === attemptId && runtime.timeoutId !== null) {
        clearTimeout(runtime.timeoutId);
        runtime.timeoutId = null;
      }

      let updated = current;
      if (current.recognitionAvailable) {
        const finalEvaluation =
          finalization.evaluation ?? evaluateSpeechRecognitionEvent(null, current.word);
        if (current.evaluationFinalized) return;
        updated = markPracticeAttemptEvaluationFinal(updated, finalEvaluation);
        setEvaluation(finalEvaluation);
        if (finalEvaluation.outcome === "recognized_correctly") {
          resultsRef.current.recognizedCorrectly += 1;
        } else if (finalEvaluation.outcome === "recognized_differently") {
          resultsRef.current.recognizedDifferently += 1;
        } else {
          resultsRef.current.inconclusive += 1;
        }
      }
      pendingPracticeAttemptRef.current = updated;
      void flushPracticeAttempt(updated);
    },
    [flushPracticeAttempt],
  );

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
    attemptLockedRef.current = false;
    abortRecognition();
    stopTakeAudioElement();
    setTakePlayback("idle");
    setPlaybackError(null);
    stopReferenceSpeech();
    resetRecorder();
    setEvaluation(null);
    pendingPracticeAttemptRef.current = null;
    attemptContextRef.current = null;
    practiceAttemptOwnerRef.current = null;
    clearAttemptRuntime();
    setPracticeSaveView({ status: "idle" });
  }, [
    abortRecognition,
    clearAttemptRuntime,
    resetRecorder,
    stopReferenceSpeech,
    stopTakeAudioElement,
  ]);

  // Reset session-local reference context / contextual analysis with the word.
  useEffect(() => {
    commitContextSession(createPronunciationContextSession(baseChallenge.targetWord));
  }, [currentIndex, baseChallenge.id, baseChallenge.targetWord, commitContextSession]);

  // Check whether a card already exists for this word. This only drives the
  // initial UX state; the server repeats the canonical check on save.
  useEffect(() => {
    const word = currentChallenge.targetWord;
    saveAttemptRef.current += 1;
    saveLockRef.current = false;
    setSaveState(createPronunciationLibrarySaveState(word));
    let cancelled = false;
    (async () => {
      try {
        const existing = await findExistingCardByWord(word);
        if (cancelled) return;
        setSaveState((prev) => resolvePronunciationExistingCheck(prev, word, existing));
      } catch {
        if (cancelled) return;
        setSaveState((prev) => resolvePronunciationExistingCheckFailure(prev, word));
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
    if (recorderStatus === "error" || recorderStatus === "idle") {
      abortRecognition();
      clearAttemptRuntime();
      if (recorderStatus === "error") {
        pendingPracticeAttemptRef.current = null;
        attemptContextRef.current = null;
        practiceAttemptOwnerRef.current = null;
      }
      return;
    }
    if (recorderStatus !== "stopping" && recorderStatus !== "ready") return;
    const recognition = recognitionRef.current;
    if (!recognition) return;
    try {
      recognition.stop();
    } catch {
      // ignore
    }
  }, [recorderStatus, abortRecognition, clearAttemptRuntime]);

  // A completed recorded take is a real practice attempt. MediaRecorder is the
  // source of truth for the end of the take: finalize the lexical evaluation
  // only once the recording completed, using a result captured before or after
  // that completion. Never show or persist a premature evaluation.
  useEffect(() => {
    if (recorderStatus !== "ready") return;
    const current = pendingPracticeAttemptRef.current;
    if (!current || current.attemptId !== attemptIdRef.current || current.recordingCompleted) {
      return;
    }
    const runtime = attemptRuntimeRef.current;
    if (!runtime || runtime.attemptId !== current.attemptId) {
      let updated = markPracticeAttemptRecordingCompleted(current);
      if (updated.recognitionAvailable) {
        updated = markPracticeAttemptEvaluationFinal(
          updated,
          evaluateSpeechRecognitionEvent(null, updated.word),
        );
        setEvaluation(updated.evaluation);
      }
      pendingPracticeAttemptRef.current = updated;
      void flushPracticeAttempt(updated);
      return;
    }

    const completed = markPracticeAttemptRecordingCompleted(current);
    pendingPracticeAttemptRef.current = completed;
    const finalization = runtime.coordinator.onRecordingCompleted();
    if (finalization.finalized) {
      applyPracticeEvaluationFinalization(current.attemptId, finalization);
      return;
    }

    setPracticeSaveView({ status: "finalizing" });
    if (runtime.timeoutId === null) {
      runtime.timeoutId = setTimeout(() => {
        const active = attemptRuntimeRef.current;
        if (!active || active.attemptId !== current.attemptId) return;
        active.timeoutId = null;
        const timedOut = active.coordinator.onRecognitionStopTimeout();
        applyPracticeEvaluationFinalization(current.attemptId, timedOut);
      }, RECOGNITION_STOP_GRACE_MS);
    }
  }, [recorderStatus, applyPracticeEvaluationFinalization, flushPracticeAttempt]);

  // Release speech, playback, recognition and microphone resources when the
  // exercise changes or the session unmounts.
  useEffect(() => {
    setEvaluation(null);
    setTakePlayback("idle");
    setPlaybackError(null);
    setReferencePlayback("idle");
    pendingPracticeAttemptRef.current = null;
    attemptContextRef.current = null;
    practiceAttemptOwnerRef.current = null;
    clearAttemptRuntime();
    setPracticeSaveView({ status: "idle" });

    return () => {
      attemptIdRef.current += 1;
      startingRef.current = false;
      pendingPracticeAttemptRef.current = null;
      attemptContextRef.current = null;
      practiceAttemptOwnerRef.current = null;
      clearAttemptRuntime();
      abortRecognition();
      speechTokenRef.current += 1;
      stopEnglishSpeech();
      stopTakeAudioElement();
      resetRecorder();
    };
  }, [
    currentChallenge.targetWord,
    abortRecognition,
    clearAttemptRuntime,
    resetRecorder,
    stopTakeAudioElement,
  ]);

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

  function notifyRecognitionFinalization(
    attemptId: number,
    coordinator: PronunciationRecognitionCoordinator,
    finalization: { finalized: boolean; evaluation: PronunciationEvaluation | null },
  ) {
    if (attemptId !== attemptIdRef.current) return;
    const runtime = attemptRuntimeRef.current;
    if (!runtime || runtime.attemptId !== attemptId || runtime.coordinator !== coordinator) return;
    if (!finalization.finalized) return;
    applyPracticeEvaluationFinalization(attemptId, finalization);
  }

  function startRecognition(
    attemptId: number,
    coordinator: PronunciationRecognitionCoordinator,
    feedback: { targetWord: string; confusablePair: string | null },
  ) {
    abortRecognition();
    const RecognitionCtor = getSpeechRecognitionCtor();
    if (!RecognitionCtor) return;

    let recognition: SpeechRecognitionLike;
    try {
      recognition = new RecognitionCtor();
    } catch {
      if (attemptId === attemptIdRef.current) {
        notifyRecognitionFinalization(
          attemptId,
          coordinator,
          coordinator.onRecognitionError("unavailable"),
        );
      }
      return;
    }
    recognition.lang = "en-US";
    recognition.interimResults = false;
    recognition.maxAlternatives = 3;
    recognitionRef.current = recognition;

    recognition.onresult = (ev) => {
      if (attemptId !== attemptIdRef.current) return;
      notifyRecognitionFinalization(attemptId, coordinator, coordinator.onRecognitionResult(ev));
    };
    recognition.onend = () => {
      if (attemptId !== attemptIdRef.current) return;
      if (recognitionRef.current === recognition) recognitionRef.current = null;
      notifyRecognitionFinalization(attemptId, coordinator, coordinator.onRecognitionEnd());
    };
    recognition.onerror = (ev) => {
      if (attemptId !== attemptIdRef.current) return;
      notifyRecognitionFinalization(
        attemptId,
        coordinator,
        coordinator.onRecognitionError(ev?.error ?? "unknown"),
      );
    };

    try {
      recognition.start();
    } catch {
      if (recognitionRef.current === recognition) recognitionRef.current = null;
      if (attemptId === attemptIdRef.current) {
        notifyRecognitionFinalization(
          attemptId,
          coordinator,
          coordinator.onRecognitionError("start-failed"),
        );
      }
    }
  }

  // Start Recording & Recognition
  async function startRecording() {
    if (startingRef.current || isBusy || isAttemptLocked) return;
    if (isContextAnalysisPending || isPronunciationContextLoading(contextSessionRef.current)) {
      return;
    }
    if (recordingSupport && !recordingSupport.supported) return;
    startingRef.current = true;
    attemptLockedRef.current = true;
    stopReferenceSpeech();
    stopTakeAudioElement();
    setTakePlayback("idle");
    setPlaybackError(null);
    setEvaluation(null);
    abortRecognition();
    clearAttemptRuntime();
    attemptContextRef.current = null;
    practiceAttemptOwnerRef.current = null;

    const capturedContext = capturePronunciationAttemptContext({
      word: currentChallenge.targetWord,
      context: activeContextSession.context,
      analysis,
      reference: referenceQuery.data ?? null,
      confusablePair: currentChallenge.confusablePair ?? null,
      tip: currentChallenge.tip,
    });
    const targetWord = capturedContext.feedback.targetWord;
    const attemptId = attemptIdRef.current + 1;
    attemptIdRef.current = attemptId;
    try {
      const started = await startRecorder();
      if (!started || attemptId !== attemptIdRef.current) return;
      const recognitionAvailable = getSpeechRecognitionCtor() !== null;
      const coordinator = new PronunciationRecognitionCoordinator({
        word: targetWord,
        confusable: capturedContext.feedback.confusablePair,
        recognitionAvailable,
      });
      attemptContextRef.current = { attemptId, context: capturedContext };
      attemptRuntimeRef.current = { attemptId, coordinator, timeoutId: null };
      pendingPracticeAttemptRef.current = createPendingPracticeAttempt({
        attemptId,
        clientEventId: createPracticeClientEventId(),
        word: targetWord,
        snapshot: capturedContext.practiceSnapshot,
        recognitionAvailable,
      });
      setPracticeSaveView({ status: "idle" });
      startRecognition(attemptId, coordinator, capturedContext.feedback);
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
    if (!canNavigateAttempt || startingRef.current) return;
    resetAttempt();
    if (currentIndex < challenges.length - 1) {
      setCurrentIndex((prev) => prev + 1);
    } else {
      onComplete();
    }
  }

  function handleExit() {
    if (!canNavigateAttempt || startingRef.current) return;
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

  function handleRetryPracticeSave() {
    const attempt = pendingPracticeAttemptRef.current;
    if (!attempt || attempt.saved || attempt.saving) return;
    void flushPracticeAttempt(attempt);
  }

  // Vocabulary bridge
  async function handleAddToLibrary() {
    const word = currentChallenge.targetWord;
    if (saveLockRef.current) return;
    const transition = beginPronunciationSave(saveState, word);
    if (!transition.allowed) return;

    const attempt = saveAttemptRef.current + 1;
    saveAttemptRef.current = attempt;
    saveLockRef.current = true;
    setSaveState(transition.state);
    try {
      const request = buildPronunciationCardSaveRequest({
        word,
        context: activeContextSession.context,
        analysis,
        reference: referenceQuery.data ?? null,
      });
      const result = (await genCardFn({ data: request })) as {
        id?: string;
        word?: string;
        alreadyExists?: boolean;
      };
      const alreadyExists = result.alreadyExists === true;

      if (!alreadyExists) {
        qc.invalidateQueries({ queryKey: ["cards"] });
        qc.invalidateQueries({ queryKey: ["stats"] });
        qc.invalidateQueries({ queryKey: ["daily_count"] });
      }
      if (currentWordRef.current === word) {
        setSaveState((prev) =>
          resolvePronunciationSaveSuccess(prev, word, { card: result, alreadyExists }),
        );
        if (alreadyExists) {
          toast.info(`"${result.word ?? word}" is already in your Library`);
        } else {
          toast.success(
            `Full vocabulary card for "${result.word ?? word}" is ready in your Library!`,
          );
        }
      }
    } catch (err) {
      const message = clientErrorMessage(
        err,
        "Could not generate the vocabulary card. Please try again.",
      );
      if (currentWordRef.current === word) {
        setSaveState((prev) => resolvePronunciationSaveError(prev, word, message));
        toast.error(message);
      }
    } finally {
      if (saveAttemptRef.current === attempt) saveLockRef.current = false;
    }
  }

  const effectiveSaveState =
    saveState.word === currentChallenge.targetWord
      ? saveState
      : createPronunciationLibrarySaveState(currentChallenge.targetWord);
  const feedbackContext = resolvePronunciationAttemptFeedback(
    attemptContextRef.current,
    attemptIdRef.current,
    {
      targetWord: currentChallenge.targetWord,
      confusablePair: currentChallenge.confusablePair,
      tip: currentChallenge.tip,
    },
  );

  return (
    <div className="max-w-3xl mx-auto space-y-6 animate-in fade-in duration-300">
      {/* Session Top Bar */}
      <div className="flex items-center justify-between">
        <button
          onClick={handleExit}
          disabled={!canNavigateAttempt}
          className="flex items-center gap-1.5 text-xs text-neutral-400 hover:text-white transition px-2.5 py-1.5 rounded-lg hover:bg-white/10 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <ChevronLeft size={16} /> <span>Back to input</span>
        </button>

        <span className="label-mono text-[10px] text-[var(--color-gold)] border border-[var(--color-gold)]/30 px-2 py-0.5 rounded-full">
          {isAiGenerated ? "AI-GENERATED ANALYSIS" : "CUSTOM WORD"}
        </span>
      </div>

      {/* 1. Documentary reference (external sources, not AI) */}
      <DocumentaryReferencePanel
        key={baseChallenge.targetWord}
        word={currentChallenge.targetWord}
        analysis={analysis}
        context={activeContextSession.context}
        onContextChange={handleReferenceContextChange}
        contextLocked={isAttemptLocked}
        isAnalysisPending={isContextAnalysisPending}
        referenceResult={referenceQuery.data}
        isReferencePending={referenceQuery.isPending}
        isReferenceError={referenceQuery.isError}
        isReferenceFetching={referenceQuery.isFetching}
        onRetryReference={() => void referenceQuery.refetch()}
      />

      {/* 2. Target Word Main Card — AI suggestion + practice controls */}
      <div className="glass-panel p-8 rounded-3xl text-center space-y-6 border border-white/10 relative overflow-hidden">
        {/* Category Tag */}
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/5 border border-white/10 text-xs font-mono text-[var(--color-gold)]">
          <span>{currentChallenge.categoryLabel}</span>
        </div>

        <div className="flex items-center justify-center gap-2 label-mono text-[10px] tracking-wider text-amber-300">
          <Sparkles size={12} /> 2 · PEDAGOGICAL ANALYSIS — AI SUGGESTION
        </div>

        {isContextAnalysisPending && (
          <div
            role="status"
            data-context-analysis-state="loading_analysis"
            className="mx-auto max-w-xl rounded-xl border border-amber-400/25 bg-amber-400/5 p-3 text-[11px] leading-relaxed text-amber-100/80"
          >
            <p className="flex items-center justify-center gap-1.5 font-semibold text-amber-200">
              <Loader2 size={12} className="animate-spin" /> Refreshing the AI suggestion for the
              selected context…
            </p>
            <p className="mt-1">
              The previous analysis is hidden because it does not match the newly selected context.
            </p>
          </div>
        )}

        {isContextAnalysisError && (
          <div
            role="alert"
            data-context-analysis-state="error"
            className="mx-auto max-w-xl rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-[11px] leading-relaxed text-amber-100/80"
          >
            <p className="flex items-center justify-center gap-1.5 font-semibold text-amber-200">
              <AlertTriangle size={13} /> Could not refresh the AI suggestion for this context.
            </p>
            <p className="mt-1">
              {activeContextSession.error ??
                "The pronunciation analysis request failed. Please try again."}{" "}
              No previous AI suggestion is shown because it does not match the selected context.
            </p>
          </div>
        )}

        {/* Word + IPA */}
        <div className="space-y-2">
          <h2 className="text-5xl font-black text-white tracking-tight">
            {currentChallenge.targetWord}
          </h2>
          {analysis &&
            (currentChallenge.ipa.source === "ai_suggestion" ? (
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
            ))}
        </div>

        {analysis && isAiGenerated && (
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
        {analysis && currentChallenge.stressNote && (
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

        {/* Browser TTS audio — synthetic voice, never a native recording */}
        <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-white/10 bg-white/[0.03] p-4">
          <span className="label-mono text-[10px] tracking-wider text-neutral-300">
            3 · BROWSER TEXT-TO-SPEECH (TTS)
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
            Synthetic browser speech synthesis (TTS) in your device's voice — never a native-speaker
            recording, dictionary audio, or editorial phonetic reference. Voice and accent vary by
            device.
          </p>
          {referencePlayback === "error" && (
            <p role="alert" className="text-xs text-amber-300">
              Browser voice could not be played in this browser.
            </p>
          )}
        </div>

        {/* Articulation Tip */}
        {analysis && (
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
            <PronunciationAnalysisDetails analysis={analysis} />
          </div>
        )}

        {/* Library bridge — independent of recording, SpeechRecognition and evaluation */}
        <section
          aria-label="Save to Library"
          className="rounded-2xl border border-emerald-500/25 bg-emerald-500/[0.04] p-4 text-left space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 label-mono text-[10px] tracking-wider text-emerald-300">
              <BookOpenCheck size={14} /> 4 · SAVE TO LIBRARY
            </div>
            {hasPronunciationReferenceContext(activeContextSession.context) && (
              <span className="text-[10px] text-neutral-400">Selected context will be saved</span>
            )}
          </div>
          <p className="text-[11px] leading-relaxed text-neutral-400">
            Available without microphone, speech recognition or a pronunciation evaluation. Any IPA
            from the AI analysis stays labelled as an unverified AI suggestion.
          </p>

          {effectiveSaveState.status === "checking" && (
            <div role="status" className="flex items-center gap-2 text-xs text-neutral-300">
              <Loader2 size={14} className="animate-spin" /> Checking your Library…
            </div>
          )}
          {effectiveSaveState.status === "already_present" && (
            <div role="status" className="flex items-start gap-2 text-xs text-emerald-300">
              <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-emerald-400" />
              <span>
                “{effectiveSaveState.cardWord ?? currentChallenge.targetWord}” is already in your
                Library — no duplicate was created.
              </span>
            </div>
          )}
          {effectiveSaveState.status === "saved" && (
            <div role="status" className="flex items-start gap-2 text-xs text-emerald-300">
              <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-emerald-400" />
              <span>Added to your Library — full card ready!</span>
            </div>
          )}
          {(effectiveSaveState.status === "ready" ||
            effectiveSaveState.status === "saving" ||
            effectiveSaveState.status === "error") && (
            <>
              <button
                id="btn-add-to-vocabulary"
                type="button"
                onClick={() => void handleAddToLibrary()}
                disabled={effectiveSaveState.status === "saving"}
                aria-busy={effectiveSaveState.status === "saving"}
                className="w-full flex items-center justify-center gap-2.5 px-4 py-3 rounded-xl border border-emerald-500/30 bg-emerald-500/5 hover:bg-emerald-500/10 text-emerald-300 hover:text-emerald-200 text-xs font-semibold transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {effectiveSaveState.status === "saving" ? (
                  <>
                    <Loader2 size={14} className="animate-spin" /> Adding to Library…
                  </>
                ) : effectiveSaveState.status === "error" ? (
                  <>
                    <RotateCcw size={14} /> Try adding to Library again
                  </>
                ) : (
                  <>
                    <Plus size={14} /> Add to my Library
                  </>
                )}
              </button>
              {effectiveSaveState.status === "error" && (
                <p role="alert" className="text-[11px] leading-relaxed text-amber-200">
                  {effectiveSaveState.error ??
                    "Could not generate the vocabulary card. Please try again."}
                </p>
              )}
              <p className="text-[11px] leading-relaxed text-neutral-500">
                Saves the word or expression, selected context and provenance. It does not depend on
                the audio take or speech evaluation.
              </p>
            </>
          )}
        </section>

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
                disabled={
                  isAttemptLocked ||
                  isContextAnalysisPending ||
                  !(recordingSupport?.supported ?? false)
                }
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
                      Recognized as "{feedbackContext.targetWord}"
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
                      {evaluation.matchedConfusable && feedbackContext.confusablePair
                        ? `Recognition heard "${feedbackContext.confusablePair}"`
                        : "The recognizer heard a different word or phrase"}
                    </p>
                    <p className="text-amber-200/90 leading-relaxed">
                      {evaluation.matchedConfusable && feedbackContext.confusablePair
                        ? feedbackContext.tip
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
                        ? evaluation.recognitionError === "no-speech"
                          ? "No speech was detected — want to try again?"
                          : "Speech recognition could not complete — want to try again?"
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
            </div>
          )}

          {/* Practice history save state — failure never claims the session was saved */}
          {practiceSaveView.status !== "idle" && (
            <div
              role={practiceSaveView.status === "error" ? "alert" : "status"}
              className={`rounded-xl border p-3 text-xs text-left space-y-2 ${
                practiceSaveView.status === "error"
                  ? "border-amber-500/30 bg-amber-500/5 text-amber-200"
                  : practiceSaveView.status === "saved"
                    ? "border-emerald-500/25 bg-emerald-500/5 text-emerald-300"
                    : "border-white/10 bg-white/5 text-neutral-300"
              }`}
            >
              {practiceSaveView.status === "finalizing" && (
                <div className="flex items-center gap-2">
                  <Loader2 size={14} className="animate-spin" />
                  <span>Finalizing speech recognition for this take…</span>
                </div>
              )}
              {practiceSaveView.status === "saving" && (
                <div className="flex items-center gap-2">
                  <Loader2 size={14} className="animate-spin" />
                  <span>Saving this practice session to your history…</span>
                </div>
              )}
              {practiceSaveView.status === "saved" && (
                <div className="flex items-center gap-2">
                  <CheckCircle2 size={14} className="shrink-0 text-emerald-400" />
                  <span>Practice session saved to your history.</span>
                </div>
              )}
              {practiceSaveView.status === "error" && (
                <>
                  <div className="flex items-start gap-2">
                    <AlertTriangle size={14} className="mt-0.5 shrink-0 text-amber-400" />
                    <div className="space-y-1">
                      <p className="font-semibold">This practice session was not saved.</p>
                      <p className="leading-relaxed text-amber-100/80">
                        {practiceSaveView.message}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleRetryPracticeSave}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-400/10 px-2.5 py-1.5 font-semibold text-amber-200 transition hover:bg-amber-400/20"
                  >
                    <RotateCcw size={12} /> Retry saving session
                  </button>
                </>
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
          disabled={!canNavigateAttempt}
          className="px-4 py-2.5 rounded-xl border border-white/10 bg-white/5 hover:bg-white/10 text-xs text-neutral-300 hover:text-white flex items-center gap-1.5 transition disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <RotateCcw size={14} />
          <span>🔁 Try Again</span>
        </button>

        <button
          id="btn-next-word"
          onClick={handleNextWord}
          disabled={!canNavigateAttempt}
          className="btn-crimson font-audiowide text-xs tracking-wider uppercase px-6 py-2.5 rounded-xl flex items-center gap-2 shadow-lg disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <span>{currentIndex < challenges.length - 1 ? "Next Word →" : "Done ✓"}</span>
        </button>
      </div>
    </div>
  );
}

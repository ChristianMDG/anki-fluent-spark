import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  HelpCircle,
  History,
  Loader2,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Volume2,
} from "lucide-react";
import {
  PRONUNCIATION_HISTORY_QUERY_KEY,
  fetchPronunciationHistory,
} from "@/lib/pronunciation-history-data";
import {
  formatPronunciationReferenceTargetAccent,
  getPronunciationReferenceValidationDisclosure,
} from "@/lib/pronunciation-reference-view";
import type {
  PronunciationLexicalOutcome,
  PronunciationWordProgress,
} from "@/lib/pronunciation-history";

interface PronunciationHistoryPanelProps {
  onPracticeWord: (word: string) => void;
  isStartingPractice: boolean;
}

function outcomeLabel(outcome: PronunciationLexicalOutcome): string {
  switch (outcome) {
    case "recognized_correctly":
      return "Recognized correctly";
    case "recognized_differently":
      return "Recognized differently";
    case "inconclusive":
      return "Inconclusive";
    case "unavailable":
      return "Not evaluated";
  }
}

function outcomeClasses(outcome: PronunciationLexicalOutcome): string {
  switch (outcome) {
    case "recognized_correctly":
      return "border-emerald-500/30 bg-emerald-500/10 text-emerald-300";
    case "recognized_differently":
      return "border-amber-500/30 bg-amber-500/10 text-amber-200";
    case "inconclusive":
      return "border-white/10 bg-white/5 text-neutral-300";
    case "unavailable":
      return "border-sky-500/20 bg-sky-500/5 text-sky-200";
  }
}

function formatPracticeDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Unknown date";
  return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    const message = error.message.trim();
    if (message && !/gateway|lovable|api key|bearer|stack/i.test(message)) return message;
  }
  return "Could not load your pronunciation practice history. Please try again.";
}

function WordProgressCard({
  progress,
  onPracticeWord,
  isStartingPractice,
}: {
  progress: PronunciationWordProgress;
  onPracticeWord: (word: string) => void;
  isStartingPractice: boolean;
}) {
  const referenceDisclosure = progress.referenceStatus
    ? getPronunciationReferenceValidationDisclosure(progress.referenceStatus)
    : null;

  return (
    <article className="rounded-2xl border border-white/10 bg-white/[0.03] p-4 space-y-3 text-left">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-base font-semibold text-white break-words">{progress.word}</h3>
          <p className="text-[11px] text-neutral-400">
            Last practiced {formatPracticeDate(progress.lastPracticedAt)} · {progress.sessionCount}{" "}
            {progress.sessionCount === 1 ? "session" : "sessions"} · first{" "}
            {formatPracticeDate(progress.firstPracticedAt)}
          </p>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-semibold ${outcomeClasses(
            progress.lastLexicalOutcome,
          )}`}
        >
          <span>Last lexical result:</span>
          <span>{outcomeLabel(progress.lastLexicalOutcome)}</span>
        </span>
      </div>

      <div className="flex flex-wrap gap-1.5 text-[10px]">
        {progress.selectedAccent && (
          <span className="rounded-lg border border-sky-500/25 bg-sky-500/5 px-2 py-1 text-sky-200">
            Accent: {formatPronunciationReferenceTargetAccent(progress.selectedAccent)}
          </span>
        )}
        {progress.grammaticalVariant && (
          <span className="rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-neutral-300">
            Variant: {progress.grammaticalVariant}
          </span>
        )}
        {progress.sense && (
          <span className="rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-neutral-300">
            Sense: {progress.sense}
          </span>
        )}
        {!progress.selectedAccent && !progress.grammaticalVariant && !progress.sense && (
          <span className="rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-neutral-500">
            No selected context recorded
          </span>
        )}
      </div>

      <div className="space-y-1 text-[11px] leading-relaxed text-neutral-400">
        <p>
          <span className="text-neutral-300">Documentary reference:</span>{" "}
          {referenceDisclosure && progress.referenceSource
            ? `${referenceDisclosure.label} (${progress.referenceSource})`
            : "No resolved documentary reference recorded"}
        </p>
        <p>
          <span className="text-neutral-300">AI suggestion:</span>{" "}
          {progress.aiSuggestionAvailable
            ? progress.aiSuggestionIpa
              ? `${progress.aiSuggestionIpa} — AI suggestion, not a verified reference`
              : "AI analysis available, but no IPA suggestion was provided"
            : "No AI suggestion recorded"}
        </p>
        <p>
          <span className="text-neutral-300">Session outcomes:</span>{" "}
          {progress.outcomeCounts.recognizedCorrectly} correct ·{" "}
          {progress.outcomeCounts.recognizedDifferently} different ·{" "}
          {progress.outcomeCounts.inconclusive} inconclusive · {progress.outcomeCounts.unavailable}{" "}
          not evaluated
        </p>
      </div>

      <button
        type="button"
        onClick={() => onPracticeWord(progress.word)}
        disabled={isStartingPractice}
        className="inline-flex items-center gap-2 rounded-xl border border-[var(--color-gold)]/30 bg-[var(--color-gold)]/5 px-3.5 py-2 text-xs font-semibold text-[var(--color-gold)] transition hover:bg-[var(--color-gold)]/10 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {isStartingPractice ? (
          <>
            <Loader2 size={14} className="animate-spin" /> Opening…
          </>
        ) : (
          <>
            <RotateCcw size={14} /> Practice this word again
          </>
        )}
      </button>
    </article>
  );
}

export function PronunciationHistoryPanel({
  onPracticeWord,
  isStartingPractice,
}: PronunciationHistoryPanelProps) {
  const historyQuery = useQuery({
    queryKey: PRONUNCIATION_HISTORY_QUERY_KEY,
    queryFn: async () => await fetchPronunciationHistory(),
    staleTime: 15_000,
    retry: false,
  });

  return (
    <section
      id="pronunciation-history"
      aria-label="Pronunciation practice history"
      className="glass-panel rounded-2xl border border-white/10 p-5 space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-sm font-semibold text-white">
            <History size={16} className="text-[var(--color-gold)]" />
            Practice history
          </div>
          <p className="max-w-2xl text-[11px] leading-relaxed text-neutral-400">
            One session is recorded when a recorded take finishes. Analysing a word, reading a
            reference or opening this history does not count as practice. Lexical recognition is a
            browser proxy, not a phonetic score, and these indicators do not reuse FSRS or Library
            mastery.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void historyQuery.refetch()}
          disabled={historyQuery.isFetching}
          className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-[11px] text-neutral-300 transition hover:bg-white/10 disabled:opacity-50"
        >
          <RefreshCw size={12} className={historyQuery.isFetching ? "animate-spin" : ""} />
          Refresh
        </button>
      </div>

      {historyQuery.isPending && (
        <div role="status" className="flex items-center gap-2.5 text-xs text-neutral-300">
          <Loader2 size={14} className="animate-spin" />
          Loading practice history…
        </div>
      )}

      {historyQuery.isError && (
        <div
          role="alert"
          className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3.5 text-xs text-amber-200 space-y-2"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle size={15} className="mt-0.5 shrink-0 text-amber-400" />
            <p className="leading-relaxed">{errorMessage(historyQuery.error)}</p>
          </div>
          <button
            type="button"
            onClick={() => void historyQuery.refetch()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-400/10 px-2.5 py-1.5 font-semibold text-amber-200 transition hover:bg-amber-400/20"
          >
            <RefreshCw size={12} /> Retry loading history
          </button>
        </div>
      )}

      {historyQuery.isSuccess && historyQuery.data.summary.totalSessions === 0 && (
        <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4 text-xs text-neutral-400 space-y-1">
          <div className="flex items-center gap-2 font-semibold text-neutral-200">
            <Clock size={14} className="text-neutral-400" />
            No pronunciation practice recorded yet
          </div>
          <p className="leading-relaxed">
            Analyse a word, then record a take with “Say it”. Opening an analysis or saving a card
            to Library does not create a practice session.
          </p>
        </div>
      )}

      {historyQuery.isSuccess && historyQuery.data.summary.totalSessions > 0 && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
              <p className="text-[10px] uppercase tracking-wide text-neutral-500">
                Words practiced
              </p>
              <p className="mt-1 text-xl font-bold text-white">
                {historyQuery.data.summary.wordsPracticed}
              </p>
            </div>
            <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
              <p className="text-[10px] uppercase tracking-wide text-neutral-500">Sessions</p>
              <p className="mt-1 text-xl font-bold text-white">
                {historyQuery.data.summary.totalSessions}
              </p>
            </div>
            <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
              <p className="text-[10px] uppercase tracking-wide text-neutral-500">
                Sessions · last 7 days
              </p>
              <p className="mt-1 text-xl font-bold text-white">
                {historyQuery.data.summary.sessionsLast7Days}
              </p>
            </div>
            <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
              <p className="text-[10px] uppercase tracking-wide text-neutral-500">
                Sessions · last 30 days
              </p>
              <p className="mt-1 text-xl font-bold text-white">
                {historyQuery.data.summary.sessionsLast30Days}
              </p>
            </div>
          </div>

          <div className="rounded-xl border border-white/10 bg-white/[0.02] p-3.5">
            <p className="text-[11px] font-semibold text-neutral-200">
              Lexical recognition outcomes (session counts)
            </p>
            <div className="mt-2 flex flex-wrap gap-2 text-[11px]">
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/25 bg-emerald-500/5 px-2.5 py-1.5 text-emerald-300">
                <CheckCircle2 size={12} /> Correct:{" "}
                {historyQuery.data.summary.outcomeCounts.recognizedCorrectly}
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/25 bg-amber-500/5 px-2.5 py-1.5 text-amber-200">
                <AlertTriangle size={12} /> Different:{" "}
                {historyQuery.data.summary.outcomeCounts.recognizedDifferently}
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-neutral-300">
                <HelpCircle size={12} /> Inconclusive:{" "}
                {historyQuery.data.summary.outcomeCounts.inconclusive}
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/20 bg-sky-500/5 px-2.5 py-1.5 text-sky-200">
                <Volume2 size={12} /> Not evaluated:{" "}
                {historyQuery.data.summary.outcomeCounts.unavailable}
              </span>
            </div>
            <p className="mt-2 text-[10px] leading-relaxed text-neutral-500">
              Counts only. No phonetic accuracy percentage, mastery score or accent-native
              progression is calculated from these outcomes.
            </p>
          </div>

          <div className="space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-neutral-200">
              <Sparkles size={13} className="text-[var(--color-gold)]" />
              Worked words ({historyQuery.data.words.length})
            </div>
            {historyQuery.data.words.map((progress) => (
              <WordProgressCard
                key={progress.wordKey}
                progress={progress}
                onPracticeWord={onPracticeWord}
                isStartingPractice={isStartingPractice}
              />
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

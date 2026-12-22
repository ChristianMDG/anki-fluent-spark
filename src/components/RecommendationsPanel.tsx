import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  Bookmark,
  BookmarkCheck,
  Check,
  Loader2,
  Play,
  RefreshCw,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Volume2,
  X,
  Clock3,
} from "lucide-react";
import { toast } from "sonner";
import type { CardRow } from "@/components/VocabCard";
import {
  fetchLearnerPreferences,
  fetchRecommendations,
  markRecommendationLearning,
  saveLearnerPreferences,
  saveRecommendation,
  skipRecommendation,
  unsaveRecommendation,
  type RecommendationRow,
} from "@/lib/recommendations-data";
import { generateVocabularyRecommendations } from "@/lib/recommendations.functions";
import { generateVocabCard } from "@/lib/vocab.functions";
import { computeNewWordBudget } from "@/lib/recommendations";
import { findExistingCardByWord, startCardLearning } from "@/lib/queries";
import { isCardStarted } from "@/lib/library";
import { invalidateCardAggregates, prependLibraryCard } from "@/lib/card-cache";
import { speakEnglish } from "@/lib/speech";

interface RecommendationsPanelProps {
  /** Started cards currently due (drives new-word pacing). */
  dueCount: number;
  overdueCount: number;
  /** Recent recall accuracy from review history, when enough logs exist. */
  recentReviewAccuracy?: number | null;
  recentReviewCount?: number;
  /** Started words still in active learning, counted against today's workload. */
  alreadyLearningNewCount?: number;
  /** Called when a recommendation is turned into a ready library card. */
  onCardReady?: (card: CardRow) => void;
}

const AVAILABLE_MINUTE_OPTIONS = [10, 20, 30, 45, 60, 90] as const;
const AVAILABLE_MINUTES_STORAGE_KEY = "fluent-spark:available-minutes";

function readStoredAvailableMinutes(): number {
  if (typeof window === "undefined") return 20;
  try {
    const raw = window.localStorage.getItem(AVAILABLE_MINUTES_STORAGE_KEY);
    const parsed = raw ? Number(raw) : 20;
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 240) return Math.round(parsed);
  } catch {
    // Storage can be unavailable in privacy modes; keep the default.
  }
  return 20;
}

const KIND_LABELS: Record<string, string> = {
  word: "Word",
  expression: "Expression",
  collocation: "Collocation",
  phrasal_verb: "Phrasal verb",
  conversational_pattern: "Conversation pattern",
};

function parseList(value: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of value.split(/[,\n]/)) {
    const clean = raw.trim().replace(/\s+/g, " ").slice(0, 60);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out.slice(0, 12);
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function formatCreatedAt(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  return date.toLocaleDateString();
}

export function RecommendationsPanel({
  dueCount,
  overdueCount,
  recentReviewAccuracy = null,
  recentReviewCount = 0,
  alreadyLearningNewCount = 0,
  onCardReady,
}: RecommendationsPanelProps) {
  const qc = useQueryClient();
  const generateRecommendationsFn = useServerFn(generateVocabularyRecommendations);
  const generateCardFn = useServerFn(generateVocabCard);

  const [showPrefs, setShowPrefs] = useState(false);
  const [interestsText, setInterestsText] = useState("");
  const [goalsText, setGoalsText] = useState("");
  const prefsHydrated = useRef(false);
  const [availableMinutes, setAvailableMinutes] = useState<number>(20);

  useEffect(() => {
    setAvailableMinutes(readStoredAvailableMinutes());
  }, []);

  function updateAvailableMinutes(next: number) {
    if (!Number.isFinite(next)) return;
    setAvailableMinutes(next);
    try {
      window.localStorage.setItem(AVAILABLE_MINUTES_STORAGE_KEY, String(next));
    } catch {
      // Best-effort preference only.
    }
  }

  const recQuery = useQuery({
    queryKey: ["recommendations"],
    queryFn: fetchRecommendations,
    staleTime: 30_000,
    retry: false,
  });

  const prefsQuery = useQuery({
    queryKey: ["learner-preferences"],
    queryFn: fetchLearnerPreferences,
    staleTime: 5 * 60_000,
    retry: false,
  });

  useEffect(() => {
    if (prefsQuery.data && !prefsHydrated.current) {
      setInterestsText(prefsQuery.data.interests.join(", "));
      setGoalsText(prefsQuery.data.learning_goals.join(", "));
      prefsHydrated.current = true;
    }
  }, [prefsQuery.data]);

  const generateMutation = useMutation({
    mutationFn: (force: boolean) => generateRecommendationsFn({ data: { force } }),
    onSuccess: (result) => {
      void qc.invalidateQueries({ queryKey: ["recommendations"] });
      if (result.generated > 0) {
        toast.success(
          `${result.generated} new suggestion${result.generated === 1 ? "" : "s"} ready`,
        );
      } else if (result.cooldown) {
        toast.info("Your current suggestions are already up to date.");
      } else {
        toast.info("No new suggestions matched your level and library right now.");
      }
    },
    onError: (err) =>
      toast.error(errorMessage(err, "Could not load vocabulary suggestions. Please try again.")),
  });

  const learnMutation = useMutation({
    mutationFn: async (rec: RecommendationRow) => {
      const existing = await findExistingCardByWord(rec.word);
      let card: CardRow;
      let createdNew = false;
      if (existing) {
        card = existing;
      } else {
        card = (await generateCardFn({
          data: {
            word: rec.word,
            level: rec.level ?? undefined,
            sourceType: "recommendation",
            sourceRef: rec.id,
            sourceContext: rec.reason || rec.definition,
          },
        })) as CardRow;
        createdNew = true;
      }
      // Reuse the existing learning entry point; never touch FSRS fields.
      const wasStarted = isCardStarted(card);
      if (!wasStarted) {
        await startCardLearning(card.id);
        card = {
          ...card,
          card_state: "learning",
          learning_step: 0,
          due_at: new Date().toISOString(),
        };
      }
      await markRecommendationLearning(rec.id, card.id);
      return { card, createdNew, existing: Boolean(existing), wasStarted };
    },
    onSuccess: ({ card, createdNew, existing, wasStarted }) => {
      if (createdNew) prependLibraryCard(qc, card);
      void qc.invalidateQueries({ queryKey: ["recommendations"] });
      void qc.invalidateQueries({ queryKey: ["cards", "list"] });
      invalidateCardAggregates(qc);
      onCardReady?.(card);
      toast.success(
        existing && wasStarted
          ? `"${card.word}" is already in your library`
          : existing && !createdNew
            ? `"${card.word}" is already in your library — marked for learning`
            : `"${card.word}" added to your review queue`,
      );
    },
    onError: (err) =>
      toast.error(errorMessage(err, "Could not add this word to your learning cards.")),
  });

  const skipMutation = useMutation({
    mutationFn: (rec: RecommendationRow) => skipRecommendation(rec.id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["recommendations"] });
      toast.success("Skipped — future suggestions will adapt.");
    },
    onError: (err) => toast.error(errorMessage(err, "Could not skip this suggestion.")),
  });

  const saveMutation = useMutation({
    mutationFn: (rec: RecommendationRow) =>
      rec.status === "saved" ? unsaveRecommendation(rec.id) : saveRecommendation(rec.id),
    onSuccess: (_, rec) => {
      void qc.invalidateQueries({ queryKey: ["recommendations"] });
      toast.success(
        rec.status === "saved"
          ? `Removed "${rec.word}" from saved`
          : `Saved "${rec.word}" for later`,
      );
    },
    onError: (err) => toast.error(errorMessage(err, "Could not update this saved suggestion.")),
  });

  const savePrefsMutation = useMutation({
    mutationFn: () =>
      saveLearnerPreferences({
        interests: parseList(interestsText),
        learning_goals: parseList(goalsText),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["learner-preferences"] });
      setShowPrefs(false);
      toast.success("Interests and goals saved — refresh suggestions to apply them.");
    },
    onError: (err) => toast.error(errorMessage(err, "Could not save your interests and goals.")),
  });

  const budget = useMemo(
    () =>
      computeNewWordBudget({
        dueReviewCount: dueCount,
        overdueCount,
        recentReviewAccuracy,
        recentReviewCount,
        availableMinutes,
        alreadyLearningNewCount,
      }),
    [
      dueCount,
      overdueCount,
      recentReviewAccuracy,
      recentReviewCount,
      availableMinutes,
      alreadyLearningNewCount,
    ],
  );

  const recommendations = useMemo(() => recQuery.data ?? [], [recQuery.data]);
  const savedRecs = useMemo(
    () =>
      recommendations
        .filter((rec) => rec.status === "saved")
        .sort((a, b) => (b.saved_at ?? b.created_at).localeCompare(a.saved_at ?? a.created_at)),
    [recommendations],
  );
  const newestBatch = useMemo(() => {
    const open = recommendations.filter((rec) => rec.status === "new");
    if (open.length === 0) return [];
    const latest = open.reduce(
      (max, rec) => (rec.created_at > max ? rec.created_at : max),
      open[0].created_at,
    );
    return open
      .filter((rec) => rec.created_at === latest)
      .sort((a, b) => a.rank - b.rank || b.score - a.score);
  }, [recommendations]);
  const visibleNew = newestBatch.slice(0, budget.maxNew);
  const hiddenNewCount = Math.max(0, newestBatch.length - visibleNew.length);
  const visibleRecs = [...savedRecs, ...visibleNew];

  const anyPending = learnMutation.isPending || skipMutation.isPending || saveMutation.isPending;
  const canGenerate = budget.maxNew > 0;
  const generationPending = generateMutation.isPending;

  return (
    <section className="glass-panel p-4 md:p-5 space-y-4" aria-labelledby="new-words-heading">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <p className="label-mono text-[color:var(--color-gold)]">Recommended for you</p>
          <h2 id="new-words-heading" className="text-xl font-bold mt-1 flex items-center gap-2">
            <Sparkles size={18} className="text-[color:var(--color-gold)]" />
            New Words
          </h2>
          <p className="text-xs text-muted-foreground mt-1 max-w-2xl">
            Real vocabulary scored for your level, goals and review history. Nothing enters your
            review queue until you press <span className="text-foreground">Learn</span>.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Clock3 size={13} aria-hidden="true" />
            <span>Time today</span>
            <select
              aria-label="Study time available today in minutes"
              value={availableMinutes}
              onChange={(e) => {
                const next = Number(e.target.value);
                if (Number.isFinite(next)) updateAvailableMinutes(next);
              }}
              className="glass-panel-soft rounded-md px-2 py-1.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-[color:var(--color-crimson-glow)]"
            >
              {[...new Set([...AVAILABLE_MINUTE_OPTIONS, availableMinutes])]
                .sort((a, b) => a - b)
                .map((minutes) => (
                  <option key={minutes} value={minutes}>
                    {minutes} min
                  </option>
                ))}
            </select>
          </label>
          <button
            type="button"
            onClick={() => setShowPrefs((open) => !open)}
            aria-expanded={showPrefs}
            className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-lg border border-[color:var(--color-border)] text-muted-foreground hover:text-foreground hover:border-[color:var(--color-gold)]/40 transition"
          >
            <SlidersHorizontal size={13} />
            Interests &amp; goals
          </button>
          <button
            type="button"
            onClick={() => generateMutation.mutate(true)}
            disabled={generationPending || !canGenerate}
            title={
              canGenerate
                ? "Generate a fresh batch of suggestions"
                : "Clear your review backlog before asking for more new words"
            }
            className="flex items-center gap-1.5 text-xs px-3 py-2 rounded-lg border border-[color:var(--color-border)] text-muted-foreground hover:text-foreground hover:border-[color:var(--color-gold)]/40 transition disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <RefreshCw size={13} className={generationPending ? "animate-spin" : ""} />
            Refresh suggestions
          </button>
        </div>
      </div>

      {showPrefs && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (savePrefsMutation.isPending) return;
            savePrefsMutation.mutate();
          }}
          className="glass-panel-soft rounded-xl p-4 space-y-3 border border-[color:var(--color-border)]/60"
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="text-sm font-medium">Your interests &amp; learning goals</p>
              <p className="text-[11px] text-muted-foreground">
                Used to compute contextual relevance
                {prefsQuery.data ? ` · current level ${prefsQuery.data.current_level}` : ""}.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowPrefs(false)}
              aria-label="Close preferences"
              className="p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-white/5"
            >
              <X size={14} />
            </button>
          </div>

          <div className="grid md:grid-cols-2 gap-3">
            <label className="block space-y-1 text-xs">
              <span className="label-mono text-muted-foreground">Interests</span>
              <input
                value={interestsText}
                onChange={(e) => setInterestsText(e.target.value)}
                placeholder="travel, technology, cooking"
                maxLength={400}
                className="w-full glass-panel-soft px-3 py-2 rounded-lg text-sm focus:outline-none focus:ring-1 focus:ring-[color:var(--color-crimson-glow)]"
              />
              <span className="text-[10px] text-muted-foreground">Comma-separated</span>
            </label>
            <label className="block space-y-1 text-xs">
              <span className="label-mono text-muted-foreground">Learning goals</span>
              <input
                value={goalsText}
                onChange={(e) => setGoalsText(e.target.value)}
                placeholder="job interviews, small talk, business meetings"
                maxLength={400}
                className="w-full glass-panel-soft px-3 py-2 rounded-lg text-sm focus:outline-none focus:ring-1 focus:ring-[color:var(--color-crimson-glow)]"
              />
              <span className="text-[10px] text-muted-foreground">Comma-separated</span>
            </label>
          </div>

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowPrefs(false)}
              className="text-xs px-3 py-2 rounded-lg text-muted-foreground hover:text-foreground"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={savePrefsMutation.isPending}
              className="btn-crimson text-xs px-4 py-2 rounded-lg flex items-center gap-1.5 disabled:opacity-50"
            >
              {savePrefsMutation.isPending ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <Check size={13} />
              )}
              Save preferences
            </button>
          </div>
        </form>
      )}

      {budget.message && (
        <div className="rounded-xl border border-amber-500/25 bg-amber-500/5 px-4 py-3 text-xs text-amber-200 flex items-center justify-between gap-3 flex-wrap">
          <span>{budget.message}</span>
          {budget.maxNew === 0 && (
            <Link to="/review" className="underline underline-offset-2 hover:text-white">
              Go to Review
            </Link>
          )}
        </div>
      )}

      {recQuery.isError ? (
        <div
          role="alert"
          className="glass-panel-soft rounded-xl p-4 border-l-4 border-l-amber-500 text-sm text-amber-200 space-y-2"
        >
          <p>{errorMessage(recQuery.error, "Could not load New Words suggestions.")}</p>
          <button
            type="button"
            onClick={() => void recQuery.refetch()}
            className="text-xs underline underline-offset-2 hover:text-white"
          >
            Try again
          </button>
        </div>
      ) : recQuery.isLoading ? (
        <div className="grid md:grid-cols-2 gap-4" aria-busy="true">
          <div className="glass-panel-soft rounded-xl h-48 animate-pulse" />
          <div className="glass-panel-soft rounded-xl h-48 animate-pulse" />
        </div>
      ) : visibleRecs.length > 0 ? (
        <>
          <div className="grid md:grid-cols-2 gap-4">
            {visibleRecs.map((rec) => {
              const recSaved = rec.status === "saved";
              const learnPending =
                learnMutation.isPending && learnMutation.variables?.id === rec.id;
              const skipPending = skipMutation.isPending && skipMutation.variables?.id === rec.id;
              const savePending = saveMutation.isPending && saveMutation.variables?.id === rec.id;
              return (
                <article
                  key={rec.id}
                  className="glass-panel-soft rounded-xl p-4 flex flex-col gap-3 border border-white/10"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-lg font-bold text-white break-words">{rec.word}</h3>
                      <div className="flex flex-wrap items-center gap-2 mt-1 text-[10px] label-mono text-muted-foreground">
                        {rec.level && (
                          <span className="text-[color:var(--color-gold)] border border-[color:var(--color-gold)]/40 bg-[color:var(--color-gold)]/10 rounded px-1.5 py-0.5">
                            {rec.level}
                          </span>
                        )}
                        <span className="border border-white/10 rounded px-1.5 py-0.5">
                          {KIND_LABELS[rec.kind] ?? rec.kind}
                        </span>
                        {rec.ipa && (
                          <span className="font-mono normal-case text-[11px]">{rec.ipa}</span>
                        )}
                        {rec.pos && <span>{rec.pos}</span>}
                        {recSaved && (
                          <span className="text-emerald-300 border border-emerald-500/30 bg-emerald-500/10 rounded px-1.5 py-0.5 flex items-center gap-1">
                            <BookmarkCheck size={10} /> Saved
                          </span>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => speakEnglish(rec.word)}
                      title="Pronounce"
                      aria-label={`Pronounce ${rec.word}`}
                      className="p-1.5 rounded-md text-muted-foreground hover:text-[color:var(--color-gold)] hover:bg-white/5 transition shrink-0"
                    >
                      <Volume2 size={14} />
                    </button>
                  </div>

                  <div className="space-y-2 text-sm">
                    <p className="text-neutral-200 leading-relaxed break-words">{rec.definition}</p>
                    {rec.french && (
                      <p className="text-[color:var(--color-gold)] text-sm break-words">
                        {rec.french}
                      </p>
                    )}
                    {rec.example && (
                      <div className="pl-3 border-l-2 border-white/10">
                        <p className="label-mono text-[9px] tracking-[0.15em] text-muted-foreground/60">
                          EXAMPLE
                        </p>
                        <p className="text-neutral-300 italic break-words">{rec.example}</p>
                        {rec.example_translation && (
                          <p className="text-xs text-muted-foreground mt-0.5 break-words">
                            {rec.example_translation}
                          </p>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] label-mono">
                    <span className="rounded-md border border-sky-500/25 bg-sky-500/5 text-sky-200 px-2 py-0.5">
                      Usefulness {rec.utility}/100
                    </span>
                    <span className="rounded-md border border-emerald-500/25 bg-emerald-500/5 text-emerald-200 px-2 py-0.5">
                      Speaking {rec.speaking_usefulness}/100
                    </span>
                    {recSaved && rec.saved_at && (
                      <span className="text-muted-foreground">
                        saved {formatCreatedAt(rec.saved_at)}
                      </span>
                    )}
                  </div>

                  <div className="mt-auto space-y-3">
                    <div className="rounded-lg bg-[color:var(--color-gold)]/5 border border-[color:var(--color-gold)]/20 px-3 py-2 text-xs text-[color:var(--color-gold)] flex gap-2">
                      <Sparkles size={13} className="shrink-0 mt-0.5" />
                      <span className="break-words">
                        <span className="font-medium">Why: </span>
                        {rec.reason || "Matched to your level and learning history"}
                      </span>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        disabled={anyPending}
                        onClick={() => learnMutation.mutate(rec)}
                        className="btn-crimson rounded-lg px-3 py-2 text-xs font-medium flex items-center gap-1.5 disabled:opacity-50"
                      >
                        {learnPending ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : (
                          <Play size={12} />
                        )}
                        {learnPending ? "Adding…" : "Learn"}
                      </button>
                      <button
                        type="button"
                        disabled={anyPending}
                        onClick={() => saveMutation.mutate(rec)}
                        aria-pressed={recSaved}
                        className={`rounded-lg px-3 py-2 text-xs border flex items-center gap-1.5 transition disabled:opacity-50 ${
                          recSaved
                            ? "border-[color:var(--color-gold)]/50 bg-[color:var(--color-gold)]/10 text-[color:var(--color-gold)]"
                            : "border-[color:var(--color-border)] text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {savePending ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : recSaved ? (
                          <BookmarkCheck size={13} />
                        ) : (
                          <Bookmark size={13} />
                        )}
                        {recSaved ? "Saved" : "Save for later"}
                      </button>
                      <button
                        type="button"
                        disabled={anyPending}
                        onClick={() => skipMutation.mutate(rec)}
                        className="rounded-lg px-3 py-2 text-xs border border-[color:var(--color-border)] text-muted-foreground hover:text-red-300 hover:border-red-500/30 hover:bg-red-500/5 flex items-center gap-1.5 transition disabled:opacity-50"
                      >
                        {skipPending ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : (
                          <SkipForward size={13} />
                        )}
                        Skip
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>

          {hiddenNewCount > 0 && (
            <p className="text-[11px] text-muted-foreground">
              {hiddenNewCount} more new suggestion{hiddenNewCount === 1 ? "" : "s"} held back to
              keep your review load balanced.
            </p>
          )}
        </>
      ) : budget.maxNew === 0 ? (
        <div className="glass-panel-soft rounded-xl p-5 text-center text-sm text-muted-foreground">
          New words are paused while your review backlog is high. Clear your due reviews first.
        </div>
      ) : (
        <div className="glass-panel-soft rounded-xl p-6 text-center space-y-3">
          <p className="text-sm text-muted-foreground">
            No suggestions yet. Generate a small batch of real vocabulary matched to your level
            {prefsQuery.data?.interests.length
              ? ` and interests (${prefsQuery.data.interests.slice(0, 3).join(", ")})`
              : ""}
            .
          </p>
          <button
            type="button"
            onClick={() => generateMutation.mutate(false)}
            disabled={generationPending || !canGenerate}
            className="btn-crimson rounded-lg px-4 py-2 text-sm inline-flex items-center gap-2 disabled:opacity-50"
          >
            {generationPending ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <Sparkles size={14} />
            )}
            {generationPending ? "Finding suggestions…" : "Get suggestions"}
          </button>
        </div>
      )}
    </section>
  );
}

import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { generateVocabCard } from "@/lib/vocab.functions";
import { VocabCard, type CardRow } from "@/components/VocabCard";
import { VirtualCardGrid } from "@/components/VirtualCardGrid";
import { RecommendationsPanel } from "@/components/RecommendationsPanel";
import { VocabMasteryModal } from "@/components/VocabMasteryModal";
import { summarizeReviewWorkload } from "@/lib/review-session";
import {
  deleteAllCards,
  deleteCardById,
  fetchCardsByIds,
  fetchLibraryCards,
  findExistingCardByWord,
  markCardsExported,
  QUERY_FRESHNESS,
} from "@/lib/queries";
import {
  clearLibraryCaches,
  invalidateCardAggregates,
  invalidateExportBadges,
  markCardsExportedInCache,
  prependLibraryCard,
  removeLibraryCardFromCache,
} from "@/lib/card-cache";
import {
  clearLibraryFiltersSearch,
  describeLibraryEmptyState,
  filterLibraryCards,
  getCardLifecycleStatus,
  groupCardsByLevel,
  isCardStarted,
  librarySearchSchema,
  selectLibraryViewSearch,
  sortLibraryCards,
  summarizeLibrary,
  toggleDueFilterSearch,
  toggleFlaggedFilterSearch,
  type LibraryEmptyActionKind,
  type LibraryFilter,
  type LibrarySearch,
  type LibrarySort,
  type LibraryView,
} from "@/lib/library";
import {
  MASTERY_STAGE_LABELS,
  assessVocabularyMastery,
  buildVocabularyAssessments,
  summarizeMasteryStages,
  summarizeRecentRecallAccuracy,
  type MasteryStage,
} from "@/lib/mastery";
import {
  EMPTY_VOCABULARY_EVIDENCE,
  VOCABULARY_EVIDENCE_FRESHNESS,
  VOCABULARY_EVIDENCE_QUERY_KEY,
  fetchVocabularyEvidence,
} from "@/lib/mastery-data";
import { afterPaint, perfMark, perfMeasure } from "@/lib/perf";
import { toast } from "sonner";
import {
  Sparkles,
  Trash2,
  Search,
  X,
  Loader2,
  ArrowDownAZ,
  Clock,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  AlertTriangle,
  Download,
  Flag,
} from "lucide-react";
import { confirmDialog } from "@/components/ConfirmDialog";
import { downloadTsv, toExportableCard } from "@/lib/tsv-export";

export const Route = createFileRoute("/_authenticated/library")({
  loader: async ({ context }) => {
    await context.queryClient.ensureQueryData({
      queryKey: ["cards", "list"],
      queryFn: fetchLibraryCards,
    });
  },
  component: GeneratePage,
  validateSearch: (s) => librarySearchSchema.parse(s),
});

function canAutofocusComposer(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(min-width: 768px) and (pointer: fine)").matches;
}

function GeneratePage() {
  const genFn = useServerFn(generateVocabCard);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const search = Route.useSearch();
  const view: LibraryView = search.view ?? "all";
  const filter: LibraryFilter = search.filter ?? "all";
  const sort: LibrarySort = search.sort ?? "recent";
  const dueOnly = search.due === "1";
  const flaggedOnly = search.review === "1";
  const stageFilter = search.stage as MasteryStage | undefined;
  const urlQuery = search.q ?? "";

  const inputRef = useRef<HTMLInputElement>(null);
  const [word, setWord] = useState("");
  const [currentCard, setCurrentCard] = useState<CardRow | null>(null);
  const [q, setQ] = useState(urlQuery);
  const [debouncedQ, setDebouncedQ] = useState(urlQuery);
  const [closedGroups, setClosedGroups] = useState<Set<string>>(new Set());
  const [exporting, setExporting] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [layoutTick, setLayoutTick] = useState(0);
  const [practiceCard, setPracticeCard] = useState<CardRow | null>(null);
  const libraryPerfDone = useRef(false);

  useEffect(() => {
    if (canAutofocusComposer()) inputRef.current?.focus({ preventScroll: true });
    perfMark("library:mount");
  }, []);

  // Keep local search input in sync with external URL changes (back/forward,
  // shared links) without clobbering whitespace the user is still typing.
  useEffect(() => {
    setQ((prev) => (prev.trim() === urlQuery ? prev : urlQuery));
    setDebouncedQ(urlQuery);
  }, [urlQuery]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQ(q);
      const nextQ = q.trim();
      if (nextQ !== (search.q ?? "")) {
        navigate({
          to: "/library",
          search: (prev) => ({ ...prev, q: nextQ || undefined }),
          replace: true,
        });
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [q, search.q, navigate]);

  // Keep other sections' virtualizers aligned when the viewport width changes.
  useEffect(() => {
    let raf = 0;
    const onResize = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => setLayoutTick((t) => t + 1));
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      cancelAnimationFrame(raf);
    };
  }, []);

  const history = useQuery({
    queryKey: ["cards", "list"],
    queryFn: fetchLibraryCards,
    staleTime: QUERY_FRESHNESS.libraryList,
    placeholderData: keepPreviousData,
  });

  // Multi-signal mastery evidence. Kept separate from FSRS card rows and
  // degrades to empty evidence before migration 0007 is applied.
  const evidenceQuery = useQuery({
    queryKey: VOCABULARY_EVIDENCE_QUERY_KEY,
    queryFn: fetchVocabularyEvidence,
    staleTime: VOCABULARY_EVIDENCE_FRESHNESS,
    retry: false,
  });
  const evidence = evidenceQuery.data ?? EMPTY_VOCABULARY_EVIDENCE;

  // Dev-only perf: time from Library mount until the first virtualized rows paint.
  useEffect(() => {
    if (!history.data || libraryPerfDone.current) return;
    libraryPerfDone.current = true;
    return afterPaint(() => {
      perfMeasure("library:first-interactive", "library:mount", `${history.data.length} cards`);
    });
  }, [history.data]);

  const gen = useMutation({
    mutationFn: async (cleanWord: string) => {
      // Check for an exact case-insensitive duplicate before paying for an AI
      // generation; an existing card is surfaced instead of creating a clone.
      const existing = await findExistingCardByWord(cleanWord);
      if (existing) return { card: existing, existing: true };
      const card = (await genFn({ data: { word: cleanWord } })) as CardRow;
      return { card, existing: false };
    },
    onSuccess: ({ card, existing }, submittedWord) => {
      setCurrentCard(card);
      setWord((prev) => (prev.trim() === submittedWord.trim() ? "" : prev));
      if (existing) {
        toast.info(`"${card.word}" is already in your library`);
      } else {
        prependLibraryCard(qc, card);
        invalidateCardAggregates(qc);
        toast.success(`Card for "${card.word}" ready`);
      }
      if (canAutofocusComposer()) inputRef.current?.focus({ preventScroll: true });
    },
    onError: (err) =>
      toast.error(err instanceof Error ? err.message : "Could not generate the card."),
  });

  async function deleteCard(id: string) {
    try {
      await deleteCardById(id);
      removeLibraryCardFromCache(qc, id);
      invalidateCardAggregates(qc);
      setCurrentCard((prev) => (prev?.id === id ? null : prev));
      setPracticeCard((prev) => (prev?.id === id ? null : prev));
      toast.success("Card deleted");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete the card.");
    }
  }

  async function clearAllCards() {
    if (clearing) return;
    const total = history.data?.length ?? 0;
    const ok = await confirmDialog({
      title: "Delete all your cards?",
      description: `${total} cards and their lessons will be permanently deleted. This cannot be undone.`,
      confirmLabel: "Delete everything",
    });
    if (!ok) return;
    setClearing(true);
    try {
      await deleteAllCards();
      clearLibraryCaches(qc);
      invalidateCardAggregates(qc);
      setCurrentCard(null);
      setPracticeCard(null);
      setClosedGroups(new Set());
      setQ("");
      setDebouncedQ("");
      navigate({ to: "/library", search: {}, replace: true });
      toast.success("All cards deleted");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not clear the library.");
    } finally {
      setClearing(false);
    }
  }

  function updateSearch(patch: Partial<LibrarySearch>) {
    navigate({
      to: "/library",
      search: (prev) => ({ ...prev, ...patch }),
      replace: true,
    });
  }

  function replaceSearch(updater: (prev: LibrarySearch) => LibrarySearch) {
    navigate({
      to: "/library",
      search: (prev) => updater(prev),
      replace: true,
    });
  }

  function clearSearchInput() {
    setQ("");
    setDebouncedQ("");
  }

  function clearFilters() {
    clearSearchInput();
    replaceSearch(clearLibraryFiltersSearch);
  }

  function handleEmptyAction(kind: LibraryEmptyActionKind) {
    const sortPatch: LibrarySearch = search.sort ? { sort: search.sort } : {};
    if (kind === "clear-filters") {
      clearFilters();
      return;
    }
    clearSearchInput();
    if (kind === "show-due") {
      replaceSearch(() => ({ ...sortPatch, due: "1" }));
      return;
    }
    if (kind === "show-flagged") {
      replaceSearch(() => ({ ...sortPatch, review: "1" }));
      return;
    }
    if (kind === "show-stage" && stageFilter) {
      replaceSearch(() => ({ ...sortPatch, stage: stageFilter }));
      return;
    }
    replaceSearch(() => sortPatch);
  }

  const listData = useMemo(() => history.data ?? [], [history.data]);
  const masteryByCardId = useMemo(() => {
    if (evidenceQuery.isPending) return null;
    return buildVocabularyAssessments(listData, evidence);
  }, [listData, evidence, evidenceQuery.isPending]);
  const masteryStageCounts = useMemo(
    () => (masteryByCardId ? summarizeMasteryStages(listData, masteryByCardId) : null),
    [listData, masteryByCardId],
  );
  const summary = useMemo(
    () => summarizeLibrary(listData, new Date(), masteryByCardId ?? undefined),
    [listData, masteryByCardId],
  );
  const overdueCount = useMemo(
    () => summarizeReviewWorkload(listData, new Date()).overdue,
    [listData],
  );
  const recentRecallAccuracy = useMemo(
    () => summarizeRecentRecallAccuracy(evidence.reviewLogs, new Date(), 14),
    [evidence],
  );
  const alreadyLearningNewCount = useMemo(
    () =>
      listData.filter((card) => isCardStarted(card) && getCardLifecycleStatus(card) === "learning")
        .length,
    [listData],
  );
  const totalCount = summary.total;
  // The composer preview keeps the full generated row (heavy lesson fields),
  // while the cached list row refreshes its lifecycle/export fields. Merge the
  // two so "Start learning" or a fresh review is reflected immediately.
  const liveCurrentCard = useMemo(() => {
    if (!currentCard) return null;
    const cached = listData.find((c) => c.id === currentCard.id);
    return cached ? { ...currentCard, ...cached } : currentCard;
  }, [currentCard, listData]);
  const currentAssessment = useMemo(() => {
    if (!liveCurrentCard) return null;
    if (masteryByCardId?.has(liveCurrentCard.id)) {
      return masteryByCardId.get(liveCurrentCard.id) ?? null;
    }
    if (!masteryByCardId) return null;
    return assessVocabularyMastery(liveCurrentCard, evidence);
  }, [liveCurrentCard, masteryByCardId, evidence]);
  const practiceAssessment = useMemo(() => {
    if (!practiceCard) return null;
    return masteryByCardId?.get(practiceCard.id) ?? assessVocabularyMastery(practiceCard, evidence);
  }, [practiceCard, masteryByCardId, evidence]);

  const viewTabs: { key: LibraryView; label: string; count: number }[] = [
    { key: "all", label: "All Words", count: summary.total },
    { key: "new", label: "New Words", count: summary.new },
    { key: "learning", label: "Learning", count: summary.learning + summary.review },
    { key: "mastered", label: "Mastered", count: summary.mastered },
  ];

  const filtered = useMemo(
    () =>
      sortLibraryCards(
        filterLibraryCards(listData, {
          query: debouncedQ,
          view,
          filter,
          dueOnly,
          flaggedOnly,
          masteryByCardId: masteryByCardId ?? undefined,
          stage: stageFilter,
        }),
        sort,
      ),
    [listData, debouncedQ, view, filter, dueOnly, flaggedOnly, masteryByCardId, stageFilter, sort],
  );

  async function exportFiltered() {
    if (exporting) return;
    if (filtered.length === 0) {
      toast.info("No cards to export");
      return;
    }
    setExporting(true);
    try {
      // The list holds light rows; fetch the full 13-field rows for export only.
      const fullById = await fetchCardsByIds(filtered.map((c) => c.id));
      const rows = filtered.map((c) => fullById.get(c.id)).filter((c): c is CardRow => !!c);
      if (rows.length === 0) {
        toast.info("No cards to export");
        return;
      }
      const ids = rows.map((c) => c.id);
      downloadTsv(rows.map(toExportableCard));
      try {
        await markCardsExported(ids);
        markCardsExportedInCache(qc, ids);
        const exportedIds = new Set(ids);
        setCurrentCard((prev) =>
          prev && exportedIds.has(prev.id) ? { ...prev, exported: true } : prev,
        );
        invalidateExportBadges(qc);
        toast.success(`${rows.length} card(s) exported`);
      } catch (err) {
        qc.invalidateQueries({ queryKey: ["cards", "list"] });
        invalidateExportBadges(qc);
        toast.error(
          `File downloaded, but the export queue could not be updated: ${
            err instanceof Error ? err.message : "unknown error"
          }`,
        );
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Export failed");
    } finally {
      setExporting(false);
    }
  }

  // While actively searching or using flat quick filters, a flat list is faster
  // to scan than level folders. Otherwise the library reads as collapsible CEFR folders.
  const isSearching = q.trim().length > 0 || debouncedQ.trim().length > 0;
  const groups = useMemo(() => {
    if (isSearching || dueOnly || flaggedOnly || stageFilter) return null;
    return groupCardsByLevel(filtered);
  }, [filtered, isSearching, dueOnly, flaggedOnly, stageFilter]);

  function toggleGroup(key: string) {
    setClosedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
    setLayoutTick((t) => t + 1);
  }

  const allGroupKeys = groups?.map((g) => g.key) ?? [];
  const allOpen = allGroupKeys.length > 0 && allGroupKeys.every((k) => !closedGroups.has(k));

  function toggleAllGroups() {
    setClosedGroups(allOpen ? new Set(allGroupKeys) : new Set());
    setLayoutTick((t) => t + 1);
  }

  const hasActiveFilters =
    !!debouncedQ.trim() || filter !== "all" || dueOnly || flaggedOnly || !!stageFilter;

  const emptyState = useMemo(() => {
    if (filtered.length > 0) return null;
    return describeLibraryEmptyState({
      summary,
      query: debouncedQ,
      view,
      filter,
      dueOnly,
      flaggedOnly,
      stage: stageFilter ?? null,
      stageCounts: masteryStageCounts,
    });
  }, [
    filtered.length,
    summary,
    debouncedQ,
    view,
    filter,
    dueOnly,
    flaggedOnly,
    stageFilter,
    masteryStageCounts,
  ]);

  return (
    <div className="max-w-5xl mx-auto space-y-8 animate-in fade-in slide-in-from-bottom-2 duration-300">
      {/* Composer */}
      <section>
        <div className="flex items-baseline justify-between mb-3">
          <div>
            <p className="label-mono text-[color:var(--color-gold)]">Step 1</p>
            <h1 className="text-3xl font-bold mt-1">Pick your word</h1>
          </div>
          <p className="text-xs text-muted-foreground hidden md:block">
            <kbd className="px-1.5 py-0.5 rounded bg-white/5 border border-[color:var(--color-border)] font-mono">
              Enter
            </kbd>{" "}
            to generate
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            const cleanWord = word.trim();
            if (!cleanWord || gen.isPending) return;
            gen.mutate(cleanWord);
          }}
          className="glass-panel p-4 md:p-5"
        >
          <div className="flex flex-col md:flex-row gap-3">
            <div className="relative flex-1">
              <label htmlFor="library-composer-word" className="sr-only">
                English word or expression
              </label>
              <input
                id="library-composer-word"
                ref={inputRef}
                value={word}
                onChange={(e) => setWord(e.target.value)}
                placeholder="An English word or expression…"
                className="w-full glass-panel-soft pl-4 pr-10 py-3 rounded-lg focus:outline-none focus:ring-2 focus:ring-[color:var(--color-crimson-glow)] transition"
                required
                maxLength={200}
                autoComplete="off"
              />
              {word && !gen.isPending && (
                <button
                  type="button"
                  onClick={() => {
                    setWord("");
                    inputRef.current?.focus();
                  }}
                  aria-label="Clear word"
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-white/5"
                >
                  <X size={14} />
                </button>
              )}
            </div>
            <button
              type="submit"
              disabled={!word.trim() || gen.isPending}
              className="btn-crimson rounded-lg px-6 py-3 font-medium flex items-center justify-center gap-2 min-w-[140px]"
            >
              {gen.isPending ? (
                <>
                  <Loader2 size={16} className="animate-spin" /> Generating…
                </>
              ) : (
                <>
                  <Sparkles size={16} /> Generate
                </>
              )}
            </button>
          </div>
        </form>
      </section>

      {/* Current card / loading skeleton */}
      {gen.isPending && !currentCard && <CardSkeleton />}

      {liveCurrentCard && (
        <section className="w-full [container-type:inline-size]">
          <div className="flex items-baseline justify-between mb-3">
            <p className="label-mono text-[color:var(--color-gold)]">Your card</p>
            <button
              type="button"
              onClick={() => setCurrentCard(null)}
              className="text-xs text-muted-foreground hover:text-foreground transition flex items-center gap-1"
            >
              <X size={12} /> Dismiss
            </button>
          </div>
          <div className="w-full min-w-0">
            <VocabCard
              key={liveCurrentCard.id}
              card={liveCurrentCard}
              layout="sidebar"
              onDelete={(card) => deleteCard(card.id)}
              assessment={currentAssessment}
              onPractice={(card) => setPracticeCard(card)}
            />
          </div>
        </section>
      )}

      {/* New Words — explainable recommendations (nothing auto-added to reviews) */}
      <RecommendationsPanel
        dueCount={summary.due}
        overdueCount={overdueCount}
        recentReviewAccuracy={recentRecallAccuracy.accuracy}
        recentReviewCount={recentRecallAccuracy.attempts}
        alreadyLearningNewCount={alreadyLearningNewCount}
        onCardReady={(card) => setCurrentCard(card)}
      />

      {/* Library */}
      <section>
        {history.isError && (
          <div
            className="glass-panel p-4 mb-4 border-l-4 border-l-amber-500 bg-black/40 space-y-2"
            role="alert"
          >
            <p className="text-sm text-amber-200">
              Could not load your library:{" "}
              {history.error instanceof Error ? history.error.message : "unknown error"}
            </p>
            <button
              type="button"
              onClick={() => void history.refetch()}
              className="text-xs underline text-amber-200 hover:text-white"
            >
              Try again
            </button>
          </div>
        )}
        <div className="flex items-end justify-between gap-3 flex-wrap mb-4">
          <div>
            <p className="label-mono text-[color:var(--color-gold)]">Library</p>
            <h2 className="text-xl font-bold mt-1">
              {filtered.length} / {totalCount} cards
              {summary.due > 0 && (
                <span className="ml-2 text-sm font-normal text-[color:var(--color-gold)]">
                  · {summary.due} due
                </span>
              )}
            </h2>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void exportFiltered()}
              disabled={exporting}
              className="btn-crimson rounded-lg px-4 py-2 text-sm flex items-center gap-2 disabled:opacity-60"
            >
              {exporting ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
              {exporting ? "Exporting…" : "Export selection"}
            </button>
            {totalCount > 0 && (
              <button
                type="button"
                onClick={() => void clearAllCards()}
                disabled={clearing}
                className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-red-400 transition px-3 py-2 rounded-md hover:bg-red-500/5 disabled:opacity-50"
              >
                {clearing ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
                {clearing ? "Clearing…" : "Clear all"}
              </button>
            )}
          </div>
        </div>

        {totalCount > 0 && (
          <>
            <div className="flex items-center gap-2 flex-wrap mb-4">
              <div
                role="group"
                aria-label="Library view"
                className="flex gap-1 glass-panel-soft p-1 rounded-lg overflow-x-auto max-w-full"
              >
                {viewTabs.map((tab) => (
                  <button
                    type="button"
                    key={tab.key}
                    onClick={() => replaceSearch((prev) => selectLibraryViewSearch(prev, tab.key))}
                    aria-pressed={view === tab.key}
                    className={`px-3 py-1.5 rounded-md text-xs transition flex items-center gap-1.5 whitespace-nowrap ${
                      view === tab.key
                        ? "bg-[color:var(--color-crimson)]/40 text-foreground font-medium"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {tab.label}
                    <span className="text-[10px] opacity-60 font-mono">{tab.count}</span>
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5 sm:ml-auto">
                <button
                  type="button"
                  onClick={() => replaceSearch((prev) => toggleDueFilterSearch(prev, !dueOnly))}
                  aria-pressed={dueOnly}
                  title="Show cards whose next review is due now"
                  className={`flex items-center gap-1.5 text-xs px-3 py-2 rounded-lg border transition ${
                    dueOnly
                      ? "border-amber-500/60 bg-amber-500/15 text-amber-300"
                      : "border-[color:var(--color-border)] text-muted-foreground hover:text-foreground hover:border-amber-500/30 hover:text-amber-300"
                  }`}
                >
                  <Clock size={13} /> Due now
                  {summary.due > 0 && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded-full font-mono bg-amber-500/15 text-amber-300">
                      {summary.due}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    replaceSearch((prev) => toggleFlaggedFilterSearch(prev, !flaggedOnly))
                  }
                  aria-pressed={flaggedOnly}
                  title="Show cards you manually flagged for review"
                  className={`flex items-center gap-1.5 text-xs px-3 py-2 rounded-lg border transition ${
                    flaggedOnly
                      ? "border-amber-500/60 bg-amber-500/15 text-amber-300"
                      : "border-[color:var(--color-border)] text-muted-foreground hover:text-foreground hover:border-amber-500/30 hover:text-amber-300"
                  }`}
                >
                  <Flag size={13} /> Flagged
                  {summary.flagged > 0 && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded-full font-mono bg-amber-500/15 text-amber-300">
                      {summary.flagged}
                    </span>
                  )}
                </button>
              </div>
            </div>

            <div className="sticky top-0 z-10 -mx-1 px-1 py-2 mb-4 bg-[color:var(--background)]/80 backdrop-blur-md space-y-3">
              <div className="flex items-center gap-2 flex-wrap">
                <div className="relative flex-1 min-w-[200px]">
                  <label htmlFor="library-search" className="sr-only">
                    Search library
                  </label>
                  <Search
                    size={14}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
                  />
                  <input
                    id="library-search"
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                    placeholder="Search word, IPA, definition, French…"
                    maxLength={200}
                    className="w-full glass-panel-soft pl-9 pr-8 py-2 rounded-lg text-sm focus:outline-none focus:ring-1 focus:ring-[color:var(--color-crimson-glow)]"
                  />
                  {q && (
                    <button
                      type="button"
                      onClick={() => setQ("")}
                      aria-label="Clear search"
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-white/5"
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>

                <div
                  role="group"
                  aria-label="Filter by export status"
                  className="flex gap-1 glass-panel-soft p-1 rounded-lg"
                >
                  {(
                    [
                      ["all", "All", summary.total],
                      ["queued", "Queued", summary.queued],
                      ["exported", "Exported", summary.exported],
                    ] as const
                  ).map(([key, label, count]) => (
                    <button
                      type="button"
                      key={key}
                      onClick={() => updateSearch({ filter: key === "all" ? undefined : key })}
                      aria-pressed={filter === key}
                      className={`px-3 py-1.5 rounded-md text-xs label-mono transition flex items-center gap-1.5 ${
                        filter === key
                          ? "bg-[color:var(--color-crimson)]/40 text-foreground"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {label}
                      <span className="text-[10px] opacity-60">{count}</span>
                    </button>
                  ))}
                </div>

                {masteryStageCounts && (
                  <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <span className="label-mono text-[10px] text-muted-foreground">Path</span>
                    <select
                      aria-label="Filter by mastery stage"
                      value={stageFilter ?? ""}
                      onChange={(e) =>
                        updateSearch({
                          stage: (e.target.value || undefined) as MasteryStage | undefined,
                        })
                      }
                      className="glass-panel-soft rounded-lg px-2 py-2 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-[color:var(--color-crimson-glow)]"
                    >
                      <option value="">All stages</option>
                      {(
                        [
                          "new",
                          "recognition",
                          "comprehension",
                          "recall",
                          "production",
                          "mastered",
                        ] as const
                      ).map((stage) => (
                        <option key={stage} value={stage}>
                          {MASTERY_STAGE_LABELS[stage]} ({masteryStageCounts[stage]})
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                <div
                  role="group"
                  aria-label="Sort cards"
                  className="flex gap-1 glass-panel-soft p-1 rounded-lg"
                >
                  <button
                    type="button"
                    onClick={() => updateSearch({ sort: undefined })}
                    title="Sort by most recent"
                    aria-label="Sort by most recent"
                    aria-pressed={sort === "recent"}
                    className={`p-1.5 rounded-md transition ${
                      sort === "recent"
                        ? "bg-[color:var(--color-crimson)]/40 text-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <Clock size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={() => updateSearch({ sort: "alpha" })}
                    title="Sort alphabetically"
                    aria-label="Sort alphabetically"
                    aria-pressed={sort === "alpha"}
                    className={`p-1.5 rounded-md transition ${
                      sort === "alpha"
                        ? "bg-[color:var(--color-crimson)]/40 text-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <ArrowDownAZ size={14} />
                  </button>
                </div>

                {groups && groups.length > 1 && (
                  <button
                    type="button"
                    onClick={toggleAllGroups}
                    className="flex items-center gap-1.5 label-mono text-[10px] tracking-wider text-muted-foreground hover:text-foreground glass-panel-soft px-3 py-2 rounded-lg transition"
                  >
                    {allOpen ? <ChevronsDownUp size={13} /> : <ChevronsUpDown size={13} />}
                    {allOpen ? "Collapse all" : "Expand all"}
                  </button>
                )}
              </div>

              {hasActiveFilters && (
                <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground pl-1">
                  <span>
                    {filtered.length} result{filtered.length !== 1 ? "s" : ""}
                  </span>
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="hover:text-foreground underline underline-offset-2"
                  >
                    Clear filters
                  </button>
                </div>
              )}
            </div>
          </>
        )}

        {history.isLoading ? (
          <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">
            <CardSkeleton compact />
            <CardSkeleton compact />
            <CardSkeleton compact />
          </div>
        ) : history.isError && listData.length === 0 ? (
          <div className="glass-panel-soft p-10 text-center">
            <p className="text-sm text-muted-foreground">
              Your library could not be loaded. Use “Try again” above.
            </p>
          </div>
        ) : emptyState ? (
          <div className="glass-panel-soft p-10 text-center space-y-3">
            {emptyState.reason === "nothing-due" || emptyState.reason === "no-flagged" ? (
              <p className="text-2xl" aria-hidden="true">
                ✅
              </p>
            ) : emptyState.reason === "due-hidden" ||
              emptyState.reason === "flagged-hidden" ||
              emptyState.reason === "stage-hidden" ? (
              <p className="text-2xl" aria-hidden="true">
                ⚠️
              </p>
            ) : emptyState.reason === "no-cards" ? null : (
              <p className="text-2xl" aria-hidden="true">
                🧭
              </p>
            )}
            <p className="text-sm font-medium text-white">{emptyState.title}</p>
            <p className="text-xs text-muted-foreground max-w-xl mx-auto leading-relaxed">
              {emptyState.description}
            </p>
            {emptyState.actions.length > 0 && (
              <div className="flex items-center justify-center gap-2 flex-wrap pt-1">
                {emptyState.actions.map((action) => (
                  <button
                    type="button"
                    key={action.kind}
                    onClick={() => handleEmptyAction(action.kind)}
                    className={
                      action.kind === "show-all" || action.kind === "clear-filters"
                        ? "text-xs px-3 py-2 rounded-lg border border-[color:var(--color-border)] text-muted-foreground hover:text-foreground hover:bg-white/5 transition"
                        : "btn-crimson rounded-lg px-3 py-2 text-xs font-medium"
                    }
                  >
                    {action.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : isSearching || stageFilter || !groups ? (
          <VirtualCardGrid
            cards={filtered}
            onDelete={deleteCard}
            layoutTick={layoutTick}
            masteryByCardId={masteryByCardId}
            onPractice={(card) => setPracticeCard(card)}
          />
        ) : (
          <div className="space-y-2.5">
            {groups.map(({ key, cards }) => {
              const isOpen = !closedGroups.has(key);
              return (
                <div key={key} className="glass-panel-soft rounded-xl overflow-hidden">
                  <button
                    type="button"
                    onClick={() => toggleGroup(key)}
                    aria-expanded={isOpen}
                    className="w-full flex items-center gap-3 px-4 py-3 hover:bg-white/[0.03] transition"
                  >
                    <ChevronRight
                      size={14}
                      className={`text-muted-foreground shrink-0 transition-transform ${
                        isOpen ? "rotate-90" : ""
                      }`}
                    />
                    <span
                      className="w-8 h-8 shrink-0 flex items-center justify-center bg-gradient-to-br from-[color:var(--color-gold)]/25 to-[color:var(--color-gold)]/5 border border-[color:var(--color-gold)]/50 text-[color:var(--color-gold)] label-mono text-[10px] font-bold"
                      style={{
                        clipPath: "polygon(25% 0%, 75% 0%, 100% 50%, 75% 100%, 25% 100%, 0% 50%)",
                      }}
                    >
                      {key === "Other" ? "?" : key}
                    </span>
                    <span className="font-semibold text-sm text-left">
                      {key === "Other" ? "No level" : `Level ${key}`}
                    </span>
                    <span className="text-xs text-muted-foreground ml-auto label-mono">
                      {cards.length} card{cards.length !== 1 ? "s" : ""}
                    </span>
                  </button>

                  {isOpen && (
                    <div className="px-4 pb-4 pt-1 animate-in fade-in slide-in-from-top-1 duration-200">
                      <VirtualCardGrid
                        cards={cards}
                        onDelete={deleteCard}
                        layoutTick={layoutTick}
                        masteryByCardId={masteryByCardId}
                        onPractice={(card) => setPracticeCard(card)}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {practiceCard && practiceAssessment && (
        <VocabMasteryModal
          key={practiceCard.id}
          card={practiceCard}
          assessment={practiceAssessment}
          pool={listData}
          onClose={() => setPracticeCard(null)}
        />
      )}
    </div>
  );
}

function CardSkeleton({ compact = false }: { compact?: boolean }) {
  return (
    <div
      className={`glass-panel p-6 space-y-4 animate-pulse relative overflow-hidden ${
        compact ? "h-[540px]" : ""
      }`}
    >
      <div className="absolute -top-10 -right-10 w-32 h-32 bg-[color:var(--color-crimson)]/10 rounded-full blur-2xl pointer-events-none" />
      <div className="flex items-center gap-3 relative">
        <div className="h-7 w-40 bg-white/5 rounded" />
        <div className="h-7 w-10 bg-white/5 rounded" />
      </div>
      <div className="h-3 w-24 bg-white/5 rounded relative" />
      <div className="space-y-2 relative">
        <div className="h-3 bg-white/5 rounded w-full" />
        <div className="h-3 bg-white/5 rounded w-5/6" />
        {!compact && <div className="h-3 bg-white/5 rounded w-4/6" />}
      </div>
      {!compact && (
        <p className="text-xs text-muted-foreground pt-2 flex items-center gap-2 relative">
          <Loader2 size={12} className="animate-spin" /> Generating your card…
        </p>
      )}
    </div>
  );
}

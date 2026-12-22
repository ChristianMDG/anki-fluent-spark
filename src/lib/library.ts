import { z } from "zod";
import type { CardRow } from "@/components/VocabCard";
import { formatDelayLabel } from "./fsrs-scheduler";
import { frenchHtmlToText, frenchTextToHtml } from "./parse-card";
import { MASTERY_STAGE_LABELS, type MasteryAssessment, type MasteryStage } from "./mastery";

// ---------------------------------------------------------------------------
// Constants & types
// ---------------------------------------------------------------------------

export const CEFR_LEVELS = ["A1", "A2", "B1", "B2", "C1", "C2"] as const;
export type CefrLevel = (typeof CEFR_LEVELS)[number];

/** Display order of the level folders; anything unknown falls into "Other". */
export const LEVEL_ORDER = [...CEFR_LEVELS, "Other"] as const;
export type LevelGroupKey = (typeof LEVEL_ORDER)[number];

/** Main Library views (Learning groups the active Learning + Review states). */
export const LIBRARY_VIEWS = ["all", "new", "learning", "mastered"] as const;
export type LibraryView = (typeof LIBRARY_VIEWS)[number];

export const LIBRARY_VIEW_LABELS: Record<LibraryView, string> = {
  all: "All Words",
  new: "New Words",
  learning: "Learning",
  mastered: "Mastered",
};

/** Export-queue filter kept alongside the learning lifecycle views. */
export const LIBRARY_FILTERS = ["all", "queued", "exported"] as const;
export type LibraryFilter = (typeof LIBRARY_FILTERS)[number];

export const LIBRARY_SORTS = ["recent", "alpha"] as const;
export type LibrarySort = (typeof LIBRARY_SORTS)[number];

/**
 * Learning lifecycle derived from real FSRS fields (never stored separately).
 * - new: added but not yet started.
 * - learning: started, in initial learning / relearning steps.
 * - review: in the FSRS review state, below the mastery threshold.
 * - mastered: consolidated according to the pedagogical threshold below.
 */
export const CARD_LIFECYCLE_STATUSES = ["new", "learning", "review", "mastered"] as const;
export type CardLifecycleStatus = (typeof CARD_LIFECYCLE_STATUSES)[number];

/** FSRS stability (days) required before a card can be considered mastered. */
export const MASTERED_MIN_STABILITY_DAYS = 21;
/** At least three reviews: a single successful review is never "mastered". */
export const MASTERED_MIN_REPETITIONS = 3;

// ---------------------------------------------------------------------------
// Route search schema (validated, never throws on hand-edited URLs)
// ---------------------------------------------------------------------------

const libraryFilterSchema = z.enum(LIBRARY_FILTERS);
const libraryViewSchema = z.enum(LIBRARY_VIEWS);
const librarySortSchema = z.enum(LIBRARY_SORTS);

export const librarySearchSchema = z.object({
  view: libraryViewSchema.optional().catch(undefined),
  q: z.string().trim().min(1).max(200).optional().catch(undefined),
  filter: libraryFilterSchema.optional().catch(undefined),
  sort: librarySortSchema.optional().catch(undefined),
  due: z.enum(["1"]).optional().catch(undefined),
  review: z.enum(["1"]).optional().catch(undefined),
  stage: z
    .enum(["new", "recognition", "comprehension", "recall", "production", "mastered"])
    .optional()
    .catch(undefined),
});

export type LibrarySearch = z.infer<typeof librarySearchSchema>;

/**
 * Selecting a primary view tab must show that view's global counter. Quick
 * status filters from another scope (notably `due=1` + `view=new`, which can
 * never intersect because New Words are not scheduled yet) are cleared so the
 * URL and visible filter buttons stay in sync with the displayed records.
 */
export function selectLibraryViewSearch(prev: LibrarySearch, view: LibraryView): LibrarySearch {
  const next: LibrarySearch = { ...prev };
  if (view === "all") delete next.view;
  else next.view = view;
  delete next.due;
  delete next.review;
  return next;
}

/**
 * Toggle the global "Due now" quick filter. Due cards are started review
 * cards, so enabling it switches to the global due scope instead of keeping a
 * view (such as New Words) or stage filter that would hide due cards.
 */
export function toggleDueFilterSearch(prev: LibrarySearch, enabled: boolean): LibrarySearch {
  const next: LibrarySearch = { ...prev };
  if (enabled) {
    next.due = "1";
    delete next.view;
    delete next.stage;
    delete next.review;
  } else {
    delete next.due;
  }
  return next;
}

/** Toggle the global "Flagged" quick filter (same scope rules as Due now). */
export function toggleFlaggedFilterSearch(prev: LibrarySearch, enabled: boolean): LibrarySearch {
  const next: LibrarySearch = { ...prev };
  if (enabled) {
    next.review = "1";
    delete next.due;
    delete next.view;
    delete next.stage;
  } else {
    delete next.review;
  }
  return next;
}

/** Clear additive filters while keeping the active primary view and sort. */
export function clearLibraryFiltersSearch(prev: LibrarySearch): LibrarySearch {
  const next: LibrarySearch = {};
  if (prev.view) next.view = prev.view;
  if (prev.sort) next.sort = prev.sort;
  return next;
}

// ---------------------------------------------------------------------------
// Normalisation helpers
// ---------------------------------------------------------------------------

/** Case- and accent-insensitive form used for search. */
export function normalizeSearch(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase()
    .trim();
}

export function normalizeLevel(level: string | null | undefined): LevelGroupKey {
  const clean = (level ?? "").trim().toUpperCase();
  return (CEFR_LEVELS as readonly string[]).includes(clean) ? (clean as CefrLevel) : "Other";
}

// ---------------------------------------------------------------------------
// Learning lifecycle (single source of truth for Library + Review)
// ---------------------------------------------------------------------------

type LifecycleFields = Pick<
  CardRow,
  "fsrs_state" | "card_state" | "fsrs_last_review" | "last_reviewed_at"
>;

/**
 * A card is "started" once it entered the review system: either via the FSRS
 * state written by Review, or via the legacy `card_state` marker used when the
 * learner starts a New word from Library.
 */
export function isCardStarted(card: LifecycleFields): boolean {
  if (card.fsrs_state && card.fsrs_state !== "new") return true;
  if (card.card_state && card.card_state !== "new") return true;
  return Boolean(card.fsrs_last_review || card.last_reviewed_at);
}

export function getCardLifecycleStatus(card: CardRow): CardLifecycleStatus {
  if (!isCardStarted(card)) return "new";

  if (card.fsrs_state === "review") {
    const stability = card.fsrs_stability;
    const reviews = card.repetitions ?? 0;
    if (
      stability != null &&
      Number.isFinite(stability) &&
      stability >= MASTERED_MIN_STABILITY_DAYS &&
      reviews >= MASTERED_MIN_REPETITIONS
    ) {
      return "mastered";
    }
    return "review";
  }

  return "learning";
}

/**
 * Library status with the multi-signal mastery assessment applied.
 *
 * FSRS alone can no longer mark a word "Mastered" in Library: mastery needs
 * recognition, comprehension, recall, production and spacing evidence. When no
 * assessment is supplied (legacy callers/tests) we fall back to the FSRS
 * lifecycle above.
 */
export function getCardLibraryStatus(
  card: CardRow,
  assessment?: MasteryAssessment | null,
): CardLifecycleStatus {
  if (!assessment) return getCardLifecycleStatus(card);
  if (assessment.isMastered) return "mastered";
  const base = getCardLifecycleStatus(card);
  // Mastery evidence is a separate record: it does not start FSRS learning.
  // An unstarted card stays New in Library so "Start learning" remains
  // available, while its mastery path shows Recognition practice progress.
  if (base === "mastered") return "review";
  return base;
}

export function getCardLibraryStatusFromMap(
  card: CardRow,
  masteryByCardId?: ReadonlyMap<string, MasteryAssessment>,
): CardLifecycleStatus {
  if (!masteryByCardId) return getCardLifecycleStatus(card);
  return getCardLibraryStatus(card, masteryByCardId.get(card.id));
}

export function isCardDue(card: CardRow, now: Date = new Date()): boolean {
  if (!isCardStarted(card) || !card.due_at) return false;
  const dueMs = new Date(card.due_at).getTime();
  return Number.isFinite(dueMs) && dueMs <= now.getTime();
}

/** Human-readable next-review hint; New cards have no schedule yet. */
export function getNextReviewLabel(card: CardRow, now: Date = new Date()): string {
  if (!isCardStarted(card)) return "Not started";
  if (!card.due_at) return "Not scheduled";
  const dueMs = new Date(card.due_at).getTime();
  if (!Number.isFinite(dueMs)) return "Not scheduled";
  if (dueMs <= now.getTime()) return "Due now";
  return `in ${formatDelayLabel(card.due_at, now)}`;
}

/**
 * Patch used when the learner decides to start a New word: it enters the
 * review queue now without writing any FSRS scheduling metrics. The first
 * grade in Review performs the real FSRS New -> Learning transition.
 */
export interface StartLearningPatch {
  card_state: "learning";
  learning_step: number;
  due_at: string;
}

export function startLearningPatch(now: Date = new Date()): StartLearningPatch {
  return { card_state: "learning", learning_step: 0, due_at: now.toISOString() };
}

export function matchesLibraryView(status: CardLifecycleStatus, view: LibraryView): boolean {
  switch (view) {
    case "all":
      return true;
    case "new":
      return status === "new";
    case "learning":
      // Learning is the active phase: initial steps and FSRS review cards
      // that are not consolidated enough to be Mastered yet.
      return status === "learning" || status === "review";
    case "mastered":
      return status === "mastered";
  }
}

// ---------------------------------------------------------------------------
// Search / filter / sort / group
// ---------------------------------------------------------------------------

export interface LibraryQueryState {
  /** Raw search text (debounced by the caller). */
  query?: string;
  view?: LibraryView;
  filter?: LibraryFilter;
  /** Only started cards whose FSRS due date has arrived. */
  dueOnly?: boolean;
  /** Only cards manually flagged for review (e.g. from Grammar). */
  flaggedOnly?: boolean;
  /** Explainable mastery assessment per card id (enables mastery-based views). */
  masteryByCardId?: ReadonlyMap<string, MasteryAssessment>;
  /** Only cards currently working at this mastery stage. */
  stage?: MasteryStage;
  now?: Date;
}

function stripMarkup(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

// Cards are immutable snapshots in the query cache, so a WeakMap index stays
// valid and avoids re-normalising every field on each keystroke.
const searchIndex = new WeakMap<CardRow, string>();

function cardSearchText(card: CardRow): string {
  const cached = searchIndex.get(card);
  if (cached !== undefined) return cached;
  const text = normalizeSearch(
    [
      card.word,
      card.ipa ?? "",
      card.pos ?? "",
      stripMarkup(card.definition),
      stripMarkup(card.french),
    ].join(" "),
  );
  searchIndex.set(card, text);
  return text;
}

export function filterLibraryCards(cards: readonly CardRow[], state: LibraryQueryState): CardRow[] {
  const view = state.view ?? "all";
  const filter = state.filter ?? "all";
  const needle = normalizeSearch(state.query ?? "");
  const now = state.now ?? new Date();
  const hasQuickFilter = Boolean(state.dueOnly || state.flaggedOnly);

  if (!needle && !hasQuickFilter && !state.stage && view === "all" && filter === "all") {
    return [...cards];
  }

  return cards.filter((card) => {
    if (!matchesLibraryView(getCardLibraryStatusFromMap(card, state.masteryByCardId), view)) {
      return false;
    }
    if (state.stage && state.masteryByCardId) {
      const assessment = state.masteryByCardId.get(card.id);
      if ((assessment?.stage ?? "new") !== state.stage) return false;
    }
    if (filter === "queued" && card.exported) return false;
    if (filter === "exported" && !card.exported) return false;
    if (state.dueOnly && !isCardDue(card, now)) return false;
    if (state.flaggedOnly && !card.needs_review) return false;
    if (needle && !cardSearchText(card).includes(needle)) return false;
    return true;
  });
}

/**
 * `recent` keeps the newest-first order provided by the query; `alpha` sorts
 * by word, ignoring case/diacritics, with the id as a stable tiebreaker.
 */
export function sortLibraryCards(cards: readonly CardRow[], sort: LibrarySort): CardRow[] {
  if (sort === "alpha") {
    return [...cards].sort(
      (a, b) =>
        a.word.localeCompare(b.word, "en", { sensitivity: "base" }) || a.id.localeCompare(b.id),
    );
  }
  return [...cards];
}

export interface LevelGroup {
  key: LevelGroupKey;
  cards: CardRow[];
}

/** Group cards into ordered CEFR folders, dropping empty folders. */
export function groupCardsByLevel(cards: readonly CardRow[]): LevelGroup[] {
  const byLevel = new Map<LevelGroupKey, CardRow[]>();
  for (const card of cards) {
    const key = normalizeLevel(card.level);
    const bucket = byLevel.get(key);
    if (bucket) bucket.push(card);
    else byLevel.set(key, [card]);
  }
  return LEVEL_ORDER.flatMap((key) => {
    const bucket = byLevel.get(key);
    return bucket && bucket.length > 0 ? [{ key, cards: bucket }] : [];
  });
}

export interface LibrarySummary {
  total: number;
  new: number;
  learning: number;
  review: number;
  mastered: number;
  /** Started cards whose next review is due now. */
  due: number;
  /** Cards manually flagged for review. */
  flagged: number;
  queued: number;
  exported: number;
}

/** Aggregated counts derived from the same lifecycle rules as the views. */
export function summarizeLibrary(
  cards: readonly CardRow[],
  now: Date = new Date(),
  masteryByCardId?: ReadonlyMap<string, MasteryAssessment>,
): LibrarySummary {
  const summary: LibrarySummary = {
    total: 0,
    new: 0,
    learning: 0,
    review: 0,
    mastered: 0,
    due: 0,
    flagged: 0,
    queued: 0,
    exported: 0,
  };

  for (const card of cards) {
    summary.total += 1;
    summary[getCardLibraryStatusFromMap(card, masteryByCardId)] += 1;
    if (isCardDue(card, now)) summary.due += 1;
    if (card.needs_review) summary.flagged += 1;
    if (card.exported) summary.exported += 1;
    else summary.queued += 1;
  }

  return summary;
}

// ---------------------------------------------------------------------------
// Empty-state diagnostics (never claim "nothing due" when due cards are hidden)
// ---------------------------------------------------------------------------

export type LibraryEmptyActionKind =
  "show-all" | "show-due" | "show-flagged" | "show-stage" | "clear-filters";

export interface LibraryEmptyAction {
  kind: LibraryEmptyActionKind;
  label: string;
}

export interface LibraryEmptyState {
  reason:
    | "no-cards"
    | "nothing-due"
    | "due-hidden"
    | "no-flagged"
    | "flagged-hidden"
    | "no-mastered"
    | "no-new"
    | "no-learning"
    | "stage-hidden"
    | "no-match";
  title: string;
  description: string;
  actions: LibraryEmptyAction[];
}

export interface LibraryEmptyStateInput {
  summary: LibrarySummary;
  query?: string;
  view?: LibraryView;
  filter?: LibraryFilter;
  dueOnly?: boolean;
  flaggedOnly?: boolean;
  stage?: MasteryStage | null;
  stageCounts?: Record<MasteryStage, number> | null;
}

function activeFilterLabels(
  input: LibraryEmptyStateInput,
  options: { includeDue?: boolean; includeFlagged?: boolean; includeStage?: boolean } = {},
): string[] {
  const labels: string[] = [];
  const includeDue = options.includeDue ?? true;
  const includeFlagged = options.includeFlagged ?? true;
  const includeStage = options.includeStage ?? true;
  if (input.view && input.view !== "all") labels.push(LIBRARY_VIEW_LABELS[input.view]);
  if (includeDue && input.dueOnly) labels.push("Due now");
  if (includeFlagged && input.flaggedOnly) labels.push("Flagged");
  if (includeStage && input.stage) labels.push(`${MASTERY_STAGE_LABELS[input.stage]} stage`);
  if (input.filter === "queued") labels.push("Queued only");
  if (input.filter === "exported") labels.push("Exported only");
  const query = input.query?.trim();
  if (query) labels.push(`search “${query}”`);
  return labels;
}

function plural(count: number, singular: string, pluralWord = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralWord}`;
}

/**
 * Explain an empty Library result from global counters and active filters.
 * The counters stay global; this only explains why the filtered list is empty
 * and offers actions that remove the conflicting constraints.
 */
export function describeLibraryEmptyState(input: LibraryEmptyStateInput): LibraryEmptyState {
  const { summary } = input;
  if (summary.total === 0) {
    return {
      reason: "no-cards",
      title: "No cards yet",
      description: "Generate your first word above — it will appear here as a New Word.",
      actions: [],
    };
  }

  if (input.dueOnly) {
    if (summary.due > 0) {
      const others = activeFilterLabels(input, { includeDue: false });
      const filterText = others.length > 0 ? others.join(" + ") : "other filters";
      const newConflict = input.view === "new";
      return {
        reason: "due-hidden",
        title: `${plural(summary.due, "card")} due now — hidden by other filters`,
        description: newConflict
          ? `New Words have not started review yet, so none can be due. Your other active filters (${filterText}) hide the ${plural(summary.due, "due review card")}.`
          : `Your other active filters (${filterText}) hide the ${plural(summary.due, "due review card")}.`,
        actions: [
          { kind: "show-due", label: `Show ${plural(summary.due, "due card")}` },
          { kind: "show-all", label: `Show all ${summary.total} words` },
        ],
      };
    }
    const others = activeFilterLabels(input, { includeDue: false });
    return {
      reason: "nothing-due",
      title: "Nothing due right now",
      description:
        "No started cards have a review due. Cards you start learning will appear here when their next review is due.",
      actions:
        others.length > 0 ? [{ kind: "show-all", label: `Show all ${summary.total} words` }] : [],
    };
  }

  if (input.flaggedOnly) {
    const others = activeFilterLabels(input, { includeFlagged: false });
    if (summary.flagged > 0) {
      return {
        reason: "flagged-hidden",
        title: `${plural(summary.flagged, "flagged card")} hidden by other filters`,
        description: `Your other active filters (${others.join(" + ") || "other filters"}) hide the ${plural(summary.flagged, "flagged card")}.`,
        actions: [
          { kind: "show-flagged", label: `Show ${plural(summary.flagged, "flagged card")}` },
          { kind: "show-all", label: `Show all ${summary.total} words` },
        ],
      };
    }
    return {
      reason: "no-flagged",
      title: "No flagged cards",
      description: "Use the flag on any card to add it here.",
      actions: [],
    };
  }

  if (input.view === "mastered" && summary.mastered === 0) {
    const learningTotal = summary.learning + summary.review;
    return {
      reason: "no-mastered",
      title: "No Mastered words yet",
      description: `No vocabulary word satisfies every mastery signal yet${learningTotal > 0 ? `; ${plural(learningTotal, "word")} ${learningTotal === 1 ? "is" : "are"} still in Learning` : ""}. Mastery needs recognition, comprehension, both recall directions, sentence production, spaced FSRS review and no repeated recent mistakes.`,
      actions: [{ kind: "show-all", label: `Show all ${summary.total} words` }],
    };
  }

  if (input.view === "new" && summary.new === 0) {
    return {
      reason: "no-new",
      title: "No New Words",
      description: "Every word in your library has started learning.",
      actions: [{ kind: "show-all", label: `Show all ${summary.total} words` }],
    };
  }

  if (input.view === "learning" && summary.learning + summary.review === 0) {
    return {
      reason: "no-learning",
      title: "No words in Learning",
      description: "Start a New Word from the library to move it into Learning and schedule it.",
      actions: [{ kind: "show-all", label: `Show all ${summary.total} words` }],
    };
  }

  if (input.stage && input.stageCounts && input.stageCounts[input.stage] > 0) {
    const others = activeFilterLabels(input, { includeStage: false });
    const stageCount = input.stageCounts[input.stage];
    return {
      reason: "stage-hidden",
      title: `${plural(stageCount, "card")} at this mastery stage hidden by other filters`,
      description: `Your other active filters (${others.join(" + ") || "other filters"}) hide the ${plural(stageCount, "card")} at the ${MASTERY_STAGE_LABELS[input.stage]} stage.`,
      actions: [
        { kind: "show-stage", label: `Show ${plural(stageCount, "card")}` },
        { kind: "show-all", label: `Show all ${summary.total} words` },
      ],
    };
  }

  const active = activeFilterLabels(input);
  return {
    reason: "no-match",
    title: "No cards match these filters",
    description:
      active.length > 0
        ? `Your active filters (${active.join(" + ")}) match none of your ${plural(summary.total, "vocabulary word")}. The global counters above still describe your whole library.`
        : `None of your ${plural(summary.total, "vocabulary word")} match the current filters.`,
    actions: [
      { kind: "clear-filters", label: "Clear filters" },
      { kind: "show-all", label: `Show all ${summary.total} words` },
    ],
  };
}

// ---------------------------------------------------------------------------
// Card editing (validation + mapping to the stored shape)
// ---------------------------------------------------------------------------

export const EDITABLE_LEVELS = ["", ...CEFR_LEVELS] as const;

export const cardEditSchema = z.object({
  word: z
    .string()
    .trim()
    .min(1, "The word or expression is required.")
    .max(200, "Keep the word under 200 characters."),
  ipa: z.string().trim().max(120, "Keep the IPA under 120 characters."),
  pos: z.string().trim().max(60, "Keep the part of speech under 60 characters."),
  level: z.enum(EDITABLE_LEVELS),
  definition: z.string().trim().max(2000, "Keep the definition under 2,000 characters."),
  french: z.string().trim().max(2000, "Keep the translation under 2,000 characters."),
});

export type CardEditValues = z.infer<typeof cardEditSchema>;

/** Column patch applied to Supabase and merged into the cached list row. */
export interface CardContentPatch {
  word: string;
  ipa: string | null;
  pos: string | null;
  level: string | null;
  definition: string | null;
  french: string | null;
}

export function toCardEditValues(card: CardRow): CardEditValues {
  const level = normalizeLevel(card.level);
  return {
    word: card.word,
    ipa: card.ipa ?? "",
    pos: card.pos ?? "",
    level: level === "Other" ? "" : level,
    definition: card.definition ?? "",
    french: frenchHtmlToText(card.french ?? ""),
  };
}

export function toCardContentPatch(values: CardEditValues): CardContentPatch {
  return {
    word: values.word.trim(),
    ipa: values.ipa.trim() || null,
    pos: values.pos.trim() || null,
    level: values.level || null,
    definition: values.definition.trim() || null,
    french: values.french.trim() ? frenchTextToHtml(values.french) : null,
  };
}

/** First error message per field, for inline form feedback. */
export function fieldErrorsFrom(error: z.ZodError): Partial<Record<keyof CardEditValues, string>> {
  const flattened = error.flatten().fieldErrors;
  const pick = (key: keyof CardEditValues) => flattened[key]?.[0];
  return {
    word: pick("word"),
    ipa: pick("ipa"),
    pos: pick("pos"),
    level: pick("level"),
    definition: pick("definition"),
    french: pick("french"),
  };
}

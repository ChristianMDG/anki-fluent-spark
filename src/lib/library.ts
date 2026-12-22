import { z } from "zod";
import type { CardRow } from "@/components/VocabCard";
import { formatDelayLabel } from "./fsrs-scheduler";
import { frenchHtmlToText, frenchTextToHtml } from "./parse-card";
import type { MasteryAssessment, MasteryStage } from "./mastery";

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

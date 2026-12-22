// Explainable vocabulary recommendation engine.
//
// Pure module (no database / React imports) so every scoring rule and feedback
// signal can be unit-tested and reused by the server generator and the UI.
// FSRS scheduling is never modified here: recommendations only carry metadata
// and a deterministic "why".

export const RECOMMENDATION_CEFR_LEVELS = ["A1", "A2", "B1", "B2", "C1", "C2"] as const;
export type RecommendationCefrLevel = (typeof RECOMMENDATION_CEFR_LEVELS)[number];

export const RECOMMENDATION_KINDS = [
  "word",
  "expression",
  "collocation",
  "phrasal_verb",
  "conversational_pattern",
] as const;
export type RecommendationKind = (typeof RECOMMENDATION_KINDS)[number];

/** Multi-word chunks are preferred over isolated words, all else equal. */
export const KIND_PREFERENCE_MULTIPLIER: Record<RecommendationKind, number> = {
  word: 1,
  expression: 1.12,
  collocation: 1.12,
  phrasal_verb: 1.1,
  conversational_pattern: 1.15,
};

export interface RecommendationWeights {
  /** Frequency / practical utility of the item in real English. */
  utility: number;
  /** Compatibility with the learner's current CEFR level. */
  cefr: number;
  /** How well it addresses personal learning needs / review feedback. */
  personalNeeds: number;
  /** Usefulness when speaking (conversational patterns, phrasal verbs...). */
  speakingUsefulness: number;
  /** Fit with interests, goals and recent learning context. */
  contextualRelevance: number;
  /** Variety across topics / kinds within a batch. */
  diversity: number;
}

export const DEFAULT_RECOMMENDATION_WEIGHTS: RecommendationWeights = {
  utility: 0.25,
  cefr: 0.2,
  personalNeeds: 0.2,
  speakingUsefulness: 0.2,
  contextualRelevance: 0.1,
  diversity: 0.05,
};

export const WEIGHT_KEYS: readonly (keyof RecommendationWeights)[] = [
  "utility",
  "cefr",
  "personalNeeds",
  "speakingUsefulness",
  "contextualRelevance",
  "diversity",
];

/** Merge custom weights with defaults and normalise them to sum to 1. */
export function resolveWeights(
  overrides: Partial<RecommendationWeights> = {},
  base: RecommendationWeights = DEFAULT_RECOMMENDATION_WEIGHTS,
): RecommendationWeights {
  const merged = { ...base } as RecommendationWeights;
  for (const key of WEIGHT_KEYS) {
    const value = overrides[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      merged[key] = value;
    }
  }
  const sum = WEIGHT_KEYS.reduce((acc, key) => acc + merged[key], 0);
  if (sum <= 0) return { ...base };
  for (const key of WEIGHT_KEYS) merged[key] = merged[key] / sum;
  return merged;
}

export interface RecommendationCandidate {
  word: string;
  kind: RecommendationKind;
  level: RecommendationCefrLevel | string | null;
  pos?: string | null;
  ipa?: string | null;
  definition: string;
  french?: string | null;
  example?: string | null;
  exampleTranslation?: string | null;
  /** 0..100 estimated everyday frequency / utility. */
  utility: number;
  /** 0..100 estimated usefulness when speaking. */
  speakingUsefulness: number;
  topics: string[];
  tags: string[];
  relatedWords?: string[];
}

export interface RecommendationContext {
  currentLevel: RecommendationCefrLevel;
  /** Normalised library words (new, learning, scheduled, mastered...). */
  libraryWords: ReadonlySet<string>;
  /** Normalised words already scheduled/started (subset, explicit rule). */
  scheduledWords: ReadonlySet<string>;
  /** Normalised words the learner previously skipped. */
  skippedWords: ReadonlySet<string>;
  /** Any word already stored as a recommendation (prevents resurrection). */
  knownRecommendationWords?: ReadonlySet<string>;
  /** Reviews currently due (used to pace new-word exposure). */
  backlogDue?: number;
  /** Recent share of reviews graded good/easy (null when too little data). */
  reviewCompletionRate?: number | null;
  /** Max CEFR distance accepted (default 1: level -1, level, level +1). */
  maxLevelDistance?: number;
  weakPointTags: { tag: string; occurrences: number }[];
  forgottenWords: string[];
  difficultExpressions: string[];
  consistentlyRecalledWords: string[];
  activeUseWords: string[];
  skippedTopics: Record<string, number>;
  skippedKinds: Partial<Record<RecommendationKind, number>>;
  savedTopics?: Record<string, number>;
  savedKinds?: Partial<Record<RecommendationKind, number>>;
  interestKeywords: string[];
  goalKeywords: string[];
  contextKeywords: string[];
}

export interface ScoreBreakdown {
  /** Component sub-scores on a 0..100 scale. */
  utility: number;
  cefr: number;
  personalNeeds: number;
  speakingUsefulness: number;
  contextualRelevance: number;
  diversity: number;
  /** Weighted sum before the multi-word chunk preference. */
  weightedTotal: number;
  kindMultiplier: number;
  /** Final score 0..100 stored with the recommendation. */
  score: number;
  matchedSignals: string[];
}

export interface ScoredRecommendation {
  candidate: RecommendationCandidate;
  normalizedWord: string;
  score: number;
  breakdown: ScoreBreakdown;
  reason: string;
}

export interface RankedCandidate extends ScoredRecommendation {
  rank: number;
}

// ---------------------------------------------------------------------------
// Text normalisation & matching helpers
// ---------------------------------------------------------------------------

/** Canonical form used for duplicate detection and library comparisons. */
export function normalizeLexeme(value: string): string {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[’`]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

const STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "can",
  "could",
  "did",
  "do",
  "does",
  "for",
  "from",
  "had",
  "has",
  "have",
  "he",
  "her",
  "him",
  "his",
  "how",
  "i",
  "if",
  "in",
  "into",
  "is",
  "it",
  "its",
  "me",
  "my",
  "not",
  "of",
  "on",
  "or",
  "our",
  "she",
  "should",
  "so",
  "that",
  "the",
  "their",
  "them",
  "they",
  "this",
  "to",
  "was",
  "we",
  "were",
  "what",
  "when",
  "where",
  "which",
  "who",
  "will",
  "with",
  "would",
  "you",
  "your",
]);

function tokenize(value: string): string[] {
  return normalizeLexeme(value)
    .split(/[^a-z0-9']+/)
    .map((t) => t.replace(/^'+|'+$/g, ""))
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t));
}

function uniqueStrings(values: readonly (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const clean = (value ?? "").trim();
    if (!clean) continue;
    const key = normalizeLexeme(clean);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export function normalizeCandidateKind(value: unknown): RecommendationKind {
  if (typeof value !== "string") return "word";
  const clean = value
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (clean === "phrase" || clean === "idiom" || clean === "expression") return "expression";
  if (clean === "collocation") return "collocation";
  if (clean === "phrasal_verb" || clean === "phrasalverb" || clean === "phrasal") {
    return "phrasal_verb";
  }
  if (
    clean === "conversational_pattern" ||
    clean === "pattern" ||
    clean === "conversation_pattern" ||
    clean === "conversational"
  ) {
    return "conversational_pattern";
  }
  return "word";
}

export function normalizeCandidateLevel(
  value: unknown,
  fallback: RecommendationCefrLevel = "B1",
): RecommendationCefrLevel {
  if (typeof value === "string") {
    const clean = value.trim().toUpperCase();
    // Accept forms like "B1/B2" by taking the first valid CEFR token.
    const match = clean.match(/\b(A1|A2|B1|B2|C1|C2)\b/);
    if (match) return match[1] as RecommendationCefrLevel;
  }
  return fallback;
}

function levelDistance(from: RecommendationCefrLevel, to: RecommendationCefrLevel): number {
  return Math.abs(
    RECOMMENDATION_CEFR_LEVELS.indexOf(to) - RECOMMENDATION_CEFR_LEVELS.indexOf(from),
  );
}

/**
 * Filtering rules: never suggest a word already in the library, already
 * scheduled, skipped before, duplicated, or outside the relevant CEFR band.
 */
export function isCandidateEligible(
  candidate: RecommendationCandidate,
  context: RecommendationContext,
): boolean {
  const key = normalizeLexeme(candidate.word ?? "");
  if (!key || !(candidate.definition ?? "").trim()) return false;

  const level = normalizeCandidateLevel(candidate.level, context.currentLevel);
  const maxDistance = context.maxLevelDistance ?? 1;
  if (levelDistance(context.currentLevel, level) > maxDistance) return false;

  if (context.libraryWords.has(key)) return false;
  if (context.scheduledWords.has(key)) return false;
  if (context.skippedWords.has(key)) return false;
  if (context.knownRecommendationWords?.has(key)) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

function candidateTokens(candidate: RecommendationCandidate): {
  tokens: Set<string>;
  exactRelated: Set<string>;
} {
  const tokens = new Set<string>();
  const add = (value: string) => {
    for (const token of tokenize(value)) tokens.add(token);
  };
  add(candidate.word);
  for (const topic of candidate.topics) add(topic);
  for (const tag of candidate.tags) add(tag);
  for (const related of candidate.relatedWords ?? []) add(related);
  const exactRelated = new Set(
    (candidate.relatedWords ?? []).map((word) => normalizeLexeme(word)).filter(Boolean),
  );
  return { tokens, exactRelated };
}

function matchedTokens(texts: readonly string[], tokens: Set<string>): string[] {
  const matched: string[] = [];
  const seen = new Set<string>();
  for (const text of texts) {
    for (const token of tokenize(text)) {
      if (tokens.has(token) && !seen.has(token)) {
        seen.add(token);
        matched.push(token);
      }
    }
  }
  return matched;
}

function cefrCompatibilityScore(
  candidateLevel: RecommendationCefrLevel,
  currentLevel: RecommendationCefrLevel,
): number {
  const currentIdx = RECOMMENDATION_CEFR_LEVELS.indexOf(currentLevel);
  const candidateIdx = RECOMMENDATION_CEFR_LEVELS.indexOf(candidateLevel);
  const delta = candidateIdx - currentIdx;
  if (delta === 0) return 1;
  // A small stretch (+1) is valuable; a step below reinforces without much gain.
  if (delta === 1) return 0.85;
  if (delta === -1) return 0.55;
  return 0.15;
}

function ratioCapped(count: number, cap = 3): number {
  return Math.min(1, count / cap);
}

function computeDiversityScore(
  candidate: RecommendationCandidate,
  candidateLevel: RecommendationCefrLevel,
  selected: readonly ScoredRecommendation[],
): number {
  if (selected.length === 0) return 0.9;
  let penalty = 0;
  const selectedTopics = new Set(selected.flatMap((item) => item.candidate.topics));
  const repeatedTopics = candidate.topics.filter((topic) => selectedTopics.has(topic)).length;
  penalty += repeatedTopics * 0.3;
  const sameKind = selected.filter((item) => item.candidate.kind === candidate.kind).length;
  penalty += sameKind * 0.12;
  const sameLevel = selected.filter(
    (item) =>
      normalizeCandidateLevel(item.candidate.level, candidateLevel as RecommendationCefrLevel) ===
      candidateLevel,
  ).length;
  penalty += sameLevel * 0.04;
  return clamp01(1 - penalty);
}

function weakPointBoost(
  candidateTokensSet: Set<string>,
  weakPoints: readonly { tag: string; occurrences: number }[],
): { boost: number; matched: string[] } {
  let boost = 0;
  const matched: string[] = [];
  const sorted = [...weakPoints].sort((a, b) => (b.occurrences ?? 0) - (a.occurrences ?? 0));
  for (const point of sorted) {
    const tokens = tokenize(point.tag);
    if (tokens.length === 0) continue;
    const hits = tokens.filter((token) => candidateTokensSet.has(token)).length;
    if (hits === 0) continue;
    const weight = Math.min(1, (point.occurrences ?? 1) / 3);
    boost += 0.22 * weight * (hits / tokens.length);
    if (!matched.includes(point.tag)) matched.push(point.tag);
  }
  return { boost: Math.min(0.5, boost), matched: matched.slice(0, 2) };
}

export function computeCandidateScore(
  candidate: RecommendationCandidate,
  context: RecommendationContext,
  weights: RecommendationWeights = DEFAULT_RECOMMENDATION_WEIGHTS,
  selected: readonly ScoredRecommendation[] = [],
): ScoredRecommendation {
  const normalizedWord = normalizeLexeme(candidate.word);
  const candidateLevel = normalizeCandidateLevel(candidate.level, context.currentLevel);
  const { tokens, exactRelated } = candidateTokens(candidate);
  const matchedSignals: string[] = [];

  // Utility / frequency ------------------------------------------------------
  const utilityScore = clamp01(candidate.utility / 100);

  // CEFR compatibility -------------------------------------------------------
  let cefrScore = cefrCompatibilityScore(candidateLevel, context.currentLevel);
  const levelDelta =
    RECOMMENDATION_CEFR_LEVELS.indexOf(candidateLevel) -
    RECOMMENDATION_CEFR_LEVELS.indexOf(context.currentLevel);
  if (
    levelDelta > 0 &&
    context.reviewCompletionRate != null &&
    context.reviewCompletionRate < 0.6
  ) {
    // Recent recall is shaky: avoid adding a stretch-level item on top.
    cefrScore *= 0.7;
    matchedSignals.push("Keeps the difficulty steady while recall settles");
  }

  // Personal learning needs --------------------------------------------------
  let needs = 0.2;
  const weak = weakPointBoost(tokens, context.weakPointTags);
  if (weak.boost > 0) {
    needs += weak.boost;
    for (const tag of weak.matched) matchedSignals.push(`Targets your weak point: ${tag}`);
  }

  const forgottenKeys = context.forgottenWords.map((word) => normalizeLexeme(word));
  const forgottenMatch = forgottenKeys.find(
    (key) => key && (exactRelated.has(key) || key === normalizedWord),
  );
  if (forgottenMatch) {
    needs += 0.32;
    matchedSignals.push(`Reinforces a word you keep forgetting: ${forgottenMatch}`);
  } else {
    const forgottenTokens = new Set(forgottenKeys.flatMap((key) => tokenize(key)));
    const overlap = [...tokens].filter((token) => forgottenTokens.has(token));
    if (overlap.length > 0) {
      needs += 0.12;
    }
  }

  const difficultKeys = context.difficultExpressions.map((word) => normalizeLexeme(word));
  const difficultMatch = difficultKeys.find(
    (key) => key && (exactRelated.has(key) || key === normalizedWord),
  );
  if (difficultMatch && !matchedSignals.some((signal) => signal.includes(difficultMatch))) {
    needs += 0.14;
    matchedSignals.push(`Complements a tricky expression: ${difficultMatch}`);
  }

  const activeUseTokens = new Set(context.activeUseWords.flatMap((word) => tokenize(word)));
  const activeOverlap = [...tokens].filter((token) => activeUseTokens.has(token));
  if (activeOverlap.length > 0) {
    needs += 0.1;
    matchedSignals.push("Builds on words you already use in speaking");
  }

  const recalledKeys = context.consistentlyRecalledWords.map((word) => normalizeLexeme(word));
  if (recalledKeys.some((key) => key && (exactRelated.has(key) || key === normalizedWord))) {
    // Already well known: do not spend recommendation budget on it.
    needs -= 0.22;
  }

  const skippedTopicMatches = candidate.topics.filter(
    (topic) => (context.skippedTopics[normalizeLexeme(topic)] ?? 0) > 0,
  );
  if (skippedTopicMatches.length > 0) needs -= 0.18;
  const skippedKindCount = context.skippedKinds[candidate.kind] ?? 0;
  if (skippedKindCount > 0) needs -= Math.min(0.22, 0.08 * skippedKindCount);

  const savedTopicMatches = candidate.topics.filter(
    (topic) => (context.savedTopics?.[normalizeLexeme(topic)] ?? 0) > 0,
  );
  if (savedTopicMatches.length > 0) {
    needs += 0.1;
    matchedSignals.push("Similar to suggestions you saved");
  }
  const savedKindCount = context.savedKinds?.[candidate.kind] ?? 0;
  if (savedKindCount > 0) needs += 0.06;
  needs = clamp01(needs);

  // Speaking usefulness ------------------------------------------------------
  let speaking = clamp01(candidate.speakingUsefulness / 100);
  const kindSpeakingBonus: Record<RecommendationKind, number> = {
    word: 0,
    expression: 0.1,
    collocation: 0.08,
    phrasal_verb: 0.1,
    conversational_pattern: 0.15,
  };
  speaking = clamp01(speaking + kindSpeakingBonus[candidate.kind]);

  // Contextual relevance -----------------------------------------------------
  const interestMatches = matchedTokens(context.interestKeywords, tokens);
  const goalMatches = matchedTokens(context.goalKeywords, tokens);
  const contextMatches = matchedTokens(context.contextKeywords, tokens);
  let contextual = 0.2;
  if (interestMatches.length > 0) {
    contextual += 0.25 * Math.min(1, interestMatches.length / 2);
    matchedSignals.push(`Fits your interest: ${interestMatches[0]}`);
  }
  if (goalMatches.length > 0) {
    contextual += 0.25 * Math.min(1, goalMatches.length / 2);
    matchedSignals.push(`Fits your goal: ${goalMatches[0]}`);
  }
  if (contextMatches.length > 0) {
    contextual += 0.2 * Math.min(1, contextMatches.length / 2);
  }
  contextual = clamp01(contextual);

  // Diversity ----------------------------------------------------------------
  const diversityScore = computeDiversityScore(candidate, candidateLevel, selected);

  const effectiveWeights = resolveWeights(weights);
  const weightedTotal = clamp01(
    utilityScore * effectiveWeights.utility +
      cefrScore * effectiveWeights.cefr +
      needs * effectiveWeights.personalNeeds +
      speaking * effectiveWeights.speakingUsefulness +
      contextual * effectiveWeights.contextualRelevance +
      diversityScore * effectiveWeights.diversity,
  );

  const kindMultiplier = KIND_PREFERENCE_MULTIPLIER[candidate.kind] ?? 1;
  const score = Math.round(Math.min(1, weightedTotal * kindMultiplier) * 10000) / 100;

  const breakdown: ScoreBreakdown = {
    utility: Math.round(utilityScore * 100),
    cefr: Math.round(cefrScore * 100),
    personalNeeds: Math.round(needs * 100),
    speakingUsefulness: Math.round(speaking * 100),
    contextualRelevance: Math.round(contextual * 100),
    diversity: Math.round(diversityScore * 100),
    weightedTotal: Math.round(weightedTotal * 10000) / 100,
    kindMultiplier,
    score,
    matchedSignals: matchedSignals.slice(0, 4),
  };

  return {
    candidate,
    normalizedWord,
    score,
    breakdown,
    reason: buildRecommendationReason(candidate, breakdown, context),
  };
}

const KIND_LABELS: Record<RecommendationKind, string> = {
  word: "useful word",
  expression: "everyday expression",
  collocation: "natural collocation",
  phrasal_verb: "phrasal verb",
  conversational_pattern: "conversation pattern",
};

/** Short human-readable "why", built from the actual scoring signals. */
export function buildRecommendationReason(
  candidate: RecommendationCandidate,
  breakdown: ScoreBreakdown,
  context: RecommendationContext,
): string {
  const pieces: string[] = [];
  for (const signal of breakdown.matchedSignals) {
    if (pieces.length >= 2) break;
    if (!pieces.includes(signal)) pieces.push(signal);
  }

  if (pieces.length < 2 && breakdown.utility >= 75) {
    pieces.push("High everyday utility");
  }
  if (pieces.length < 2 && breakdown.speakingUsefulness >= 70) {
    pieces.push(`Useful ${KIND_LABELS[candidate.kind]} in conversation`);
  }
  if (pieces.length < 2 && candidate.kind !== "word") {
    pieces.push(`Practical ${KIND_LABELS[candidate.kind]}`);
  }
  if (pieces.length < 3 && breakdown.cefr >= 80) {
    pieces.push(`Matches your ${context.currentLevel} level`);
  }
  if (pieces.length === 0) {
    pieces.push(`Useful ${KIND_LABELS[candidate.kind]}`);
  }
  return pieces.slice(0, 3).join(" · ");
}

function candidateRankingKey(candidate: RecommendationCandidate): RecommendationCandidate {
  return {
    ...candidate,
    topics: uniqueStrings(candidate.topics).map((topic) => normalizeLexeme(topic)),
    tags: uniqueStrings(candidate.tags).map((tag) => normalizeLexeme(tag)),
    relatedWords: uniqueStrings(candidate.relatedWords ?? []),
  };
}

/** Filter, deduplicate, score and greedily select a diversified shortlist. */
export function rankRecommendations(
  candidates: readonly RecommendationCandidate[],
  context: RecommendationContext,
  options: { weights?: Partial<RecommendationWeights>; limit?: number } = {},
): RankedCandidate[] {
  const weights = resolveWeights(options.weights ?? {});
  const limit = Math.max(1, options.limit ?? 8);

  // Deduplicate the batch first, keeping the richer duplicate.
  const byKey = new Map<string, RecommendationCandidate>();
  for (const raw of candidates) {
    if (!isCandidateEligible(raw, context)) continue;
    const candidate = candidateRankingKey(raw);
    const key = normalizeLexeme(candidate.word);
    if (!key) continue;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, candidate);
    } else {
      const existingScore = existing.utility + existing.speakingUsefulness;
      const nextScore = candidate.utility + candidate.speakingUsefulness;
      if (nextScore > existingScore) byKey.set(key, candidate);
    }
  }

  const remaining = [...byKey.values()];
  const selected: ScoredRecommendation[] = [];

  while (selected.length < limit && remaining.length > 0) {
    let bestIndex = -1;
    let best: ScoredRecommendation | null = null;
    for (let i = 0; i < remaining.length; i++) {
      const scored = computeCandidateScore(remaining[i], context, weights, selected);
      if (
        !best ||
        scored.score > best.score ||
        (scored.score === best.score && scored.normalizedWord < best.normalizedWord)
      ) {
        best = scored;
        bestIndex = i;
      }
    }
    if (!best || bestIndex < 0) break;
    selected.push(best);
    remaining.splice(bestIndex, 1);
  }

  return selected.map((item, index) => ({ ...item, rank: index + 1 }));
}

// ---------------------------------------------------------------------------
// New-word pacing (avoid drowning a learner with a large review backlog)
// ---------------------------------------------------------------------------

export interface NewWordBudget {
  /** Number of non-saved recommendations to surface/learn right now. */
  maxNew: number;
  /** True when reviews must take priority. */
  backlogHigh: boolean;
  message: string;
}

/** Workload planning estimates shown to the learner (never used to alter FSRS). */
export const WORKLOAD_REVIEW_SECONDS = 20;
export const WORKLOAD_NEW_WORD_MINUTES = 2;
export const WORKLOAD_DEFAULT_AVAILABLE_MINUTES = 20;
export const WORKLOAD_LOW_ACCURACY_THRESHOLD = 0.7;
export const WORKLOAD_LOW_ACCURACY_MIN_LOGS = 3;

export function computeNewWordBudget(input: {
  dueReviewCount: number;
  overdueCount?: number;
  /** Recent recall accuracy (0..1) from review history; null under 3 logs. */
  recentReviewAccuracy?: number | null;
  /** Number of recent recall logs behind the accuracy estimate. */
  recentReviewCount?: number;
  /** Study time available today in minutes (default 20). */
  availableMinutes?: number;
  /** New words already started and still in the learning phase. */
  alreadyLearningNewCount?: number;
}): NewWordBudget {
  const due = Math.max(0, Math.floor(input.dueReviewCount || 0));
  const overdue = Math.max(0, Math.floor(input.overdueCount ?? 0));
  const alreadyLearning = Math.max(0, Math.floor(input.alreadyLearningNewCount ?? 0));
  const available =
    input.availableMinutes === undefined || !Number.isFinite(input.availableMinutes)
      ? WORKLOAD_DEFAULT_AVAILABLE_MINUTES
      : Math.max(0, input.availableMinutes);
  const messages: string[] = [];
  let maxNew: number;
  let backlogHigh = false;

  // 1. Due / overdue review backlog (existing pacing rule).
  if (due >= 20) {
    maxNew = 0;
    backlogHigh = true;
    messages.push(
      `You have ${due} reviews due${
        overdue > 0 ? ` (${overdue} overdue)` : ""
      }. Clear your review backlog before adding new words.`,
    );
  } else if (due >= 10) {
    maxNew = 2;
    backlogHigh = true;
    messages.push(`Review backlog is building (${due} due). Only 2 new words are shown for now.`);
  } else if (due >= 5) {
    maxNew = 4;
    messages.push(`${due} reviews due — a smaller set of 4 new words is suggested.`);
  } else {
    maxNew = 10;
  }

  // 2. Today's available time: subtract estimated due-review time, then budget
  // the remaining minutes for new words. FSRS intervals are never touched.
  const dueReviewMinutes = (due * WORKLOAD_REVIEW_SECONDS) / 60;
  const remainingMinutes = Math.max(0, available - dueReviewMinutes);
  const timeCap =
    WORKLOAD_NEW_WORD_MINUTES > 0
      ? Math.floor(remainingMinutes / WORKLOAD_NEW_WORD_MINUTES)
      : maxNew;
  if (timeCap < maxNew) {
    maxNew = Math.max(0, timeCap);
    messages.push(
      `With about ${Math.round(available)} min available today (${due} due review${
        due === 1 ? "" : "s"
      } plus ~${WORKLOAD_NEW_WORD_MINUTES} min per new word), ${maxNew} new word${
        maxNew === 1 ? "" : "s"
      } fit${maxNew === 1 ? "s" : ""}.`,
    );
  }

  // 3. Recent recall accuracy: when recall is weak, protect the review queue.
  const accuracy = input.recentReviewAccuracy;
  const recentCount = Math.max(0, Math.floor(input.recentReviewCount ?? 0));
  if (
    accuracy !== null &&
    accuracy !== undefined &&
    Number.isFinite(accuracy) &&
    recentCount >= WORKLOAD_LOW_ACCURACY_MIN_LOGS &&
    accuracy < WORKLOAD_LOW_ACCURACY_THRESHOLD
  ) {
    const capped = Math.min(maxNew, 2);
    if (capped < maxNew) {
      maxNew = capped;
      messages.push(
        `Recent recall accuracy is low (${Math.round(accuracy * recentCount)} of ${recentCount} correct). Only ${maxNew} new word${
          maxNew === 1 ? "" : "s"
        } shown while you strengthen reviews.`,
      );
    } else if (maxNew > 0) {
      messages.push(
        `Recent recall accuracy is low (${Math.round(accuracy * recentCount)} of ${recentCount} correct) — keep new words light.`,
      );
    }
    if (maxNew <= 2) backlogHigh = true;
  }

  // 4. Already-learning new words count against the remaining workload.
  if (alreadyLearning > 0 && maxNew > 0) {
    const reduced = Math.max(0, maxNew - alreadyLearning);
    if (reduced < maxNew) {
      messages.push(
        reduced === 0
          ? `You already have ${alreadyLearning} word${alreadyLearning === 1 ? "" : "s"} in learning — finish those before adding new ones.`
          : `${alreadyLearning} word${alreadyLearning === 1 ? "" : "s"} already in learning — showing ${reduced} new word${
              reduced === 1 ? "" : "s"
            } instead of ${maxNew}.`,
      );
      maxNew = reduced;
    }
  }

  return {
    maxNew,
    backlogHigh,
    message: messages.join(" "),
  };
}

// ---------------------------------------------------------------------------
// Feedback loop: derive signals from review history, usage and interactions
// ---------------------------------------------------------------------------

export interface ReviewLogSignalInput {
  card_id: string;
  grade: "again" | "hard" | "good" | "easy" | string;
  evidence_type?: string | null;
  reviewed_at?: string | null;
}

export interface CardSignalInput {
  id: string;
  word: string;
  level?: string | null;
  tags?: string[] | null;
  source_context?: string | null;
  fsrs_state?: string | null;
  fsrs_stability?: number | null;
  fsrs_difficulty?: number | null;
  repetitions?: number | null;
  card_state?: string | null;
  needs_review?: boolean | null;
  last_reviewed_at?: string | null;
  fsrs_last_review?: string | null;
}

export interface UsageEventSignalInput {
  card_id: string;
  used_at?: string | null;
}

export interface RecommendationEventSignalInput {
  event_type: string;
  topic?: string | null;
  kind?: string | null;
}

export interface WeakPointSignalInput {
  tag: string;
  occurrences?: number | null;
}

export interface VocabularySignals {
  forgottenWords: string[];
  difficultExpressions: string[];
  consistentlyRecalledWords: string[];
  activeUseWords: string[];
  weakPointTags: { tag: string; occurrences: number }[];
  skippedTopics: Record<string, number>;
  skippedKinds: Partial<Record<RecommendationKind, number>>;
  savedTopics: Record<string, number>;
  savedKinds: Partial<Record<RecommendationKind, number>>;
  /** Share of recall grades that were good/easy (0..1), null under 3 logs. */
  reviewCompletionRate: number | null;
  /** Number of recall-evidence logs used for the rate. */
  reviewLogCount: number;
}

/** Mastery threshold mirrored from the Library lifecycle for signal derivation. */
const SIGNAL_MASTERED_STABILITY_DAYS = 21;
const SIGNAL_MASTERED_MIN_REPS = 3;

export function deriveVocabularySignals(input: {
  cards: readonly CardSignalInput[];
  reviewLogs?: readonly ReviewLogSignalInput[];
  usageEvents?: readonly UsageEventSignalInput[];
  recommendationEvents?: readonly RecommendationEventSignalInput[];
  weakPoints?: readonly WeakPointSignalInput[];
  now?: Date;
}): VocabularySignals {
  const now = input.now ?? new Date();
  const cardsById = new Map(input.cards.map((card) => [card.id, card]));
  const logsByCard = new Map<string, ReviewLogSignalInput[]>();
  const logCountByCard = new Map<string, number>();
  let recallLogTotal = 0;
  let successLogTotal = 0;
  for (const log of input.reviewLogs ?? []) {
    if (!cardsById.has(log.card_id)) continue;
    logCountByCard.set(log.card_id, (logCountByCard.get(log.card_id) ?? 0) + 1);
    // Explicit rule: recognition evidence never counts as recall evidence and
    // can never mark a word as consistently recalled/mastered.
    const evidence = log.evidence_type ?? "recall";
    if (evidence !== "recall") continue;
    recallLogTotal += 1;
    if (log.grade === "good" || log.grade === "easy") successLogTotal += 1;
    const bucket = logsByCard.get(log.card_id);
    if (bucket) bucket.push(log);
    else logsByCard.set(log.card_id, [log]);
  }

  const forgottenWords: string[] = [];
  const difficultExpressions: string[] = [];
  const consistentlyRecalledWords: string[] = [];

  for (const card of input.cards) {
    const logs = (logsByCard.get(card.id) ?? []).slice().sort((a, b) => {
      const ta = a.reviewed_at ? new Date(a.reviewed_at).getTime() : 0;
      const tb = b.reviewed_at ? new Date(b.reviewed_at).getTime() : 0;
      return tb - ta;
    });
    const total = logs.length;
    const again = logs.filter((log) => log.grade === "again").length;
    const hard = logs.filter((log) => log.grade === "hard").length;
    const goodEasy = logs.filter((log) => log.grade === "good" || log.grade === "easy").length;
    const recentThree = logs.slice(0, 3);
    const lastThreeGood =
      recentThree.length === 3 &&
      recentThree.every((log) => log.grade === "good" || log.grade === "easy");

    const highDifficulty =
      card.fsrs_difficulty != null &&
      Number.isFinite(card.fsrs_difficulty) &&
      card.fsrs_difficulty >= 7;

    const isForgotten =
      (total >= 2 && again >= 1 && (again + hard * 0.5) / total >= 0.4) ||
      again >= 2 ||
      (highDifficulty && (card.repetitions ?? 0) >= 1) ||
      (!logs.length && (card.fsrs_state === "relearning" || (card.needs_review ?? false)));

    if (isForgotten && !forgottenWords.includes(card.word)) {
      forgottenWords.push(card.word);
    }

    const isMultiWord =
      /[\s-]/.test(card.word.trim()) ||
      (card.tags ?? []).some((tag) => /expression|idiom|phrasal|collocation|pattern/i.test(tag));
    if (isForgotten && isMultiWord && !difficultExpressions.includes(card.word)) {
      difficultExpressions.push(card.word);
    }

    const masteredByFsrs =
      card.fsrs_state === "review" &&
      (card.fsrs_stability ?? 0) >= SIGNAL_MASTERED_STABILITY_DAYS &&
      (card.repetitions ?? 0) >= SIGNAL_MASTERED_MIN_REPS;

    const hadEvidenceLogs = (logCountByCard.get(card.id) ?? 0) > 0;
    let consistentlyRecalled = false;
    if (total >= 3 && again === 0 && goodEasy / total >= 0.85 && lastThreeGood) {
      consistentlyRecalled = true;
    } else if (total === 0 && !hadEvidenceLogs && masteredByFsrs) {
      // Legacy library cards mastered before review_logs existed. If explicit
      // logs exist but only recognition evidence, we never infer mastery.
      consistentlyRecalled = true;
    }
    if (consistentlyRecalled && !consistentlyRecalledWords.includes(card.word)) {
      consistentlyRecalledWords.push(card.word);
    }
  }

  // Active-use events from the last 30 days.
  const activeUseWords: string[] = [];
  const cutoff = now.getTime() - 30 * 24 * 60 * 60 * 1000;
  for (const event of input.usageEvents ?? []) {
    if (event.used_at) {
      const ts = new Date(event.used_at).getTime();
      if (Number.isFinite(ts) && ts < cutoff) continue;
    }
    const card = cardsById.get(event.card_id);
    if (card && !activeUseWords.includes(card.word)) activeUseWords.push(card.word);
  }

  const skippedTopics: Record<string, number> = {};
  const skippedKinds: Partial<Record<RecommendationKind, number>> = {};
  const savedTopics: Record<string, number> = {};
  const savedKinds: Partial<Record<RecommendationKind, number>> = {};
  for (const event of input.recommendationEvents ?? []) {
    const topic = event.topic ? normalizeLexeme(event.topic) : "";
    const kind = event.kind ? normalizeCandidateKind(event.kind) : null;
    if (event.event_type === "skip") {
      if (topic) skippedTopics[topic] = (skippedTopics[topic] ?? 0) + 1;
      if (kind) skippedKinds[kind] = (skippedKinds[kind] ?? 0) + 1;
    } else if (event.event_type === "save" || event.event_type === "learn") {
      if (topic) savedTopics[topic] = (savedTopics[topic] ?? 0) + 1;
      if (kind) savedKinds[kind] = (savedKinds[kind] ?? 0) + 1;
    }
  }

  const weakPointTags = (input.weakPoints ?? [])
    .filter((point) => point.tag?.trim())
    .map((point) => ({ tag: point.tag.trim(), occurrences: Math.max(1, point.occurrences ?? 1) }));

  return {
    forgottenWords,
    difficultExpressions,
    consistentlyRecalledWords,
    activeUseWords,
    weakPointTags,
    skippedTopics,
    skippedKinds,
    savedTopics,
    savedKinds,
    reviewCompletionRate:
      recallLogTotal >= 3 ? Math.round((successLogTotal / recallLogTotal) * 100) / 100 : null,
    reviewLogCount: recallLogTotal,
  };
}

// ---------------------------------------------------------------------------
// Active-use detection in speaking transcripts
// ---------------------------------------------------------------------------

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Words/expressions from a target list that the learner actually produced. */
export function findUsedVocabularyWords(
  vocabulary: readonly string[],
  transcript: string,
): string[] {
  const text = normalizeLexeme(transcript);
  if (!text) return [];
  const found: string[] = [];
  const seen = new Set<string>();
  for (const raw of vocabulary) {
    const phrase = normalizeLexeme(raw);
    if (!phrase || seen.has(phrase)) continue;
    const pattern = new RegExp(`(^|[^a-z0-9'])${escapeRegExp(phrase)}($|[^a-z0-9'])`);
    if (pattern.test(text)) {
      seen.add(phrase);
      found.push(raw);
    }
  }
  return found;
}

/**
 * Evidence strength used by UI/analytics: recognition is the weakest level and
 * must never be displayed or treated as mastery by itself.
 */
export type VocabularyEvidence = "recognition" | "recall" | "active_use";

export function evidenceSupportsMastery(evidence: VocabularyEvidence): boolean {
  return evidence === "recall" || evidence === "active_use";
}

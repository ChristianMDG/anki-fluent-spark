// Vocabulary mastery: explainable, multi-signal learning progression.
//
// FSRS remains the ONLY scheduling algorithm. This module never writes or
// changes FSRS fields: it only reads FSRS memory state (state, stability,
// repetitions) as one signal among several, alongside evidence collected from
// Library practice activities, FSRS review logs and active-use events.
//
// Progression: recognition -> comprehension -> active recall -> production ->
// long-term mastery. Recognition/comprehension/recall/production evidence must
// be demonstrated separately; a single flashcard answer can never mark mastery.

// ---------------------------------------------------------------------------
// Constants, types and labels
// ---------------------------------------------------------------------------

export const VOCABULARY_STAGES = [
  "new",
  "recognition",
  "comprehension",
  "recall",
  "production",
  "mastered",
] as const;
export type MasteryStage = (typeof VOCABULARY_STAGES)[number];

export const MASTERY_STEPS = [
  {
    key: "recognition",
    label: "Recognition",
    fullLabel: "Recognition in context",
    description: "Recognize what the word means when you see it in context.",
  },
  {
    key: "comprehension",
    label: "Comprehension",
    fullLabel: "Contextual understanding",
    description: "Understand the word well enough to use the surrounding context.",
  },
  {
    key: "recall",
    label: "Active recall",
    fullLabel: "Active recall (both directions)",
    description: "Retrieve the meaning and retrieve the word from its meaning.",
  },
  {
    key: "production",
    label: "Production",
    fullLabel: "Sentence production",
    description:
      "Write a sentence with the word and get feedback on meaning, grammar, naturalness and appropriateness.",
  },
  {
    key: "mastered",
    label: "Mastery",
    fullLabel: "Long-term mastery",
    description:
      "Sustained recall across days, spaced FSRS memory, repeated production and no recent repeated mistakes.",
  },
] as const;

export type MasteryStepKey = (typeof MASTERY_STEPS)[number]["key"];

export const MASTERY_STAGE_LABELS: Record<MasteryStage, string> = {
  new: "New",
  recognition: "Recognition",
  comprehension: "Comprehension",
  recall: "Active recall",
  production: "Production",
  mastered: "Mastered",
};

export const MASTERY_STAGE_SHORT_LABELS: Record<MasteryStage, string> = {
  new: "New",
  recognition: "Recognition",
  comprehension: "Comprehension",
  recall: "Recall",
  production: "Production",
  mastered: "Mastered",
};

export type PracticeActivity =
  "recognition" | "comprehension" | "active_recall" | "sentence_production";
export type RecallDirection = "word_to_meaning" | "meaning_to_word";
export type PracticeOutcome = "correct" | "partial" | "incorrect";
export type ProductionDimensionStatus = "ok" | "partial" | "issue" | "unverified";

export interface ProductionDimension {
  status: ProductionDimensionStatus;
  feedback: string;
}

export interface ProductionFeedback {
  evaluator: "ai" | "rules";
  acceptable: boolean;
  meaning: ProductionDimension;
  grammar: ProductionDimension;
  naturalness: ProductionDimension;
  appropriateness: ProductionDimension;
  improvedVersion: string | null;
  summary: string;
}

export function isRecallDirection(value: unknown): value is RecallDirection {
  return value === "word_to_meaning" || value === "meaning_to_word";
}

export function isPracticeActivity(value: unknown): value is PracticeActivity {
  return (
    value === "recognition" ||
    value === "comprehension" ||
    value === "active_recall" ||
    value === "sentence_production"
  );
}

export function normalizePracticeOutcome(value: unknown): PracticeOutcome {
  return value === "correct" || value === "partial" || value === "incorrect" ? value : "incorrect";
}

export function difficultyForActivity(
  activity: PracticeActivity,
  direction?: RecallDirection | null,
): 1 | 2 | 3 {
  if (activity === "recognition") return 1;
  if (activity === "comprehension") return 2;
  if (activity === "sentence_production") return 3;
  return direction === "meaning_to_word" ? 3 : 2;
}

// ---------------------------------------------------------------------------
// Minimal card/evidence shapes (kept free of React/Supabase imports)
// ---------------------------------------------------------------------------

export interface MasteryCardLike {
  id: string;
  word: string;
  ipa?: string | null;
  pos?: string | null;
  level?: string | null;
  definition?: string | null;
  french?: string | null;
  examples?: string | null;
  cloze?: string | null;
  source_context?: string | null;
  fsrs_state?: string | null;
  fsrs_stability?: number | null;
  fsrs_difficulty?: number | null;
  repetitions?: number | null;
  card_state?: string | null;
  learning_step?: number | null;
  due_at?: string | null;
  fsrs_last_review?: string | null;
  last_reviewed_at?: string | null;
}

export interface PracticeEventInput {
  id?: string;
  card_id: string;
  activity: PracticeActivity | string;
  direction?: RecallDirection | string | null;
  outcome: PracticeOutcome | string;
  difficulty?: number | null;
  prompt?: string | null;
  response?: string | null;
  feedback?: ProductionFeedback | Record<string, unknown> | null;
  evaluator?: string | null;
  duration_ms?: number | null;
  created_at?: string | null;
}

export interface RecallLogInput {
  card_id: string;
  grade: string;
  evidence_type?: string | null;
  reviewed_at?: string | null;
}

export interface UsageEventInput {
  card_id: string;
  source?: string | null;
  context?: string | null;
  used_at?: string | null;
}

export interface VocabularyEvidenceInput {
  practiceEvents?: readonly PracticeEventInput[];
  reviewLogs?: readonly RecallLogInput[];
  usageEvents?: readonly UsageEventInput[];
}

export type MasterySignalStatus = "met" | "partial" | "missing";

export interface MasterySignal {
  id:
    | "recognition"
    | "comprehension"
    | "active_recall"
    | "bidirectional_recall"
    | "difficulty"
    | "recall_consistency"
    | "spacing"
    | "production"
    | "repeated_mistakes";
  label: string;
  status: MasterySignalStatus;
  detail: string;
}

export interface MasteryNextAction {
  activity: PracticeActivity | "review" | null;
  label: string;
  reason: string;
}

export interface MasteryBreakdown {
  recognition: { attempts: number; correct: number };
  comprehension: { attempts: number; correct: number };
  recall: {
    attempts: number;
    successes: number;
    partials: number;
    failures: number;
    accuracy: number | null;
    wordToMeaningSuccesses: number;
    meaningToWordSuccesses: number;
    distinctSuccessDays: number;
    challengingSuccesses: number;
  };
  production: {
    attempts: number;
    acceptable: number;
    activeUseEvents: number;
    repeatedIssues: boolean;
  };
  fsrs: {
    state: string;
    stabilityDays: number | null;
    repetitions: number;
  };
  repeatedMistakes: {
    recentRecallFailures: number;
    recentRecallAttempts: number;
    lastTwoRecallMissed: boolean;
    productionIssueStreak: boolean;
  };
}

export interface MasteryAssessment {
  cardId: string;
  stage: MasteryStage;
  stageLabel: string;
  /** True only when every long-term mastery signal is met. */
  isMastered: boolean;
  /** False for every card that has not yet met every mastery criterion. */
  sufficientForMastery: boolean;
  insufficientData: boolean;
  insufficientMessage: string;
  completedSteps: MasteryStepKey[];
  nextAction: MasteryNextAction;
  signals: MasterySignal[];
  breakdown: MasteryBreakdown;
  /** Short human explanation of the exact mastery rule. */
  criteriaSummary: string;
}

// ---------------------------------------------------------------------------
// Mastery rules (explicit, count-based — no opaque mastery percentage)
// ---------------------------------------------------------------------------

export const MASTERY_MIN_RECALL_ATTEMPTS = 3;
export const MASTERY_MIN_RECALL_SUCCESSES = 2;
export const MASTERY_MIN_RECALL_SUCCESS_DAYS = 2;
export const MASTERY_MIN_PRODUCTION_EVIDENCE = 2;
export const MASTERY_MIN_STABILITY_DAYS = 21;
export const MASTERY_MIN_REPETITIONS = 3;

export const MASTERY_CRITERIA_SUMMARY =
  "Mastery requires: a correct recognition task, a correct contextual comprehension task, at least 3 active-recall attempts with 2 successes including both recall directions, at least 1 success on a harder recall task (difficulty 2–3), and a recent success; successful recalls on 2 different days; FSRS review stability of at least 21 days with at least 3 reviews; at least 2 accepted production/active-use evidences including 1 written sentence; and no repeated recent mistakes.";

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

function clampDifficulty(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(3, Math.max(1, Math.round(value)));
}

function parseTime(value: string | null | undefined): number {
  if (!value) return 0;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function dayKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function stripHtmlToText(value: string | null | undefined): string {
  if (!value) return "";
  return value
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(?:li|p|div)>/gi, "\n")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&")
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

function extractListItems(value: string | null | undefined): string[] {
  if (!value) return [];
  const html = value;
  const items: string[] = [];
  const liRegex = /<li[^>]*>([\s\S]*?)<\/li>/gi;
  let match: RegExpExecArray | null;
  while ((match = liRegex.exec(html)) !== null) {
    const text = stripHtmlToText(match[1]).replace(/\s+/g, " ").trim();
    if (text) items.push(text);
  }
  if (items.length > 0) return items;
  const plain = stripHtmlToText(html);
  if (!plain) return [];
  return plain
    .split(/\n+|(?<=[.!?])\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeComparable(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/[^a-z0-9'\s-]+/g, " ")
    .replace(/-/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeAnswer(value: string): string {
  return normalizeComparable(value)
    .replace(/^(?:to|a|an|the)\s+/, "")
    .trim();
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function deterministicShuffle<T>(items: readonly T[], seed: string): T[] {
  const out = [...items];
  let state = hashString(seed) || 1;
  for (let i = out.length - 1; i > 0; i--) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const j = state % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function sentenceContainsWord(sentence: string, word: string): boolean {
  const target = normalizeComparable(word);
  if (!target) return false;
  const normalizedSentence = ` ${normalizeComparable(sentence)} `;
  return normalizedSentence.includes(` ${target} `);
}

const IRREGULAR_WORD_FORMS: Record<string, string[]> = {
  be: ["am", "is", "are", "was", "were", "been", "being"],
  become: ["became"],
  begin: ["began", "begun"],
  bring: ["brought"],
  buy: ["bought"],
  choose: ["chose", "chosen"],
  come: ["came"],
  do: ["did", "done"],
  drive: ["drove", "driven"],
  eat: ["ate", "eaten"],
  fall: ["fell", "fallen"],
  feel: ["felt"],
  find: ["found"],
  fly: ["flew", "flown"],
  forget: ["forgot", "forgotten"],
  get: ["got", "gotten"],
  give: ["gave", "given"],
  go: ["went", "gone"],
  have: ["has", "had"],
  keep: ["kept"],
  know: ["knew", "known"],
  leave: ["left"],
  make: ["made"],
  meet: ["met"],
  pay: ["paid"],
  put: ["put"],
  read: ["read"],
  run: ["ran"],
  say: ["said"],
  see: ["saw", "seen"],
  send: ["sent"],
  sit: ["sat"],
  sleep: ["slept"],
  speak: ["spoke", "spoken"],
  stand: ["stood"],
  swim: ["swam", "swum"],
  take: ["took", "taken"],
  tell: ["told"],
  think: ["thought"],
  wear: ["wore", "worn"],
  win: ["won"],
  write: ["wrote", "written"],
};

function inflectSingleWord(base: string): string[] {
  if (!base) return [];
  const forms = new Set<string>([base]);
  if (base.endsWith("y") && base.length > 1 && !/[aeiou]y$/.test(base)) {
    forms.add(`${base.slice(0, -1)}ies`);
    forms.add(`${base.slice(0, -1)}ied`);
  } else if (base.endsWith("e")) {
    forms.add(`${base}s`);
    forms.add(`${base}d`);
    forms.add(`${base.slice(0, -1)}ing`);
  } else {
    forms.add(`${base}s`);
    forms.add(`${base}es`);
    forms.add(`${base}ed`);
    forms.add(`${base}ing`);
  }
  for (const irregular of IRREGULAR_WORD_FORMS[base] ?? []) forms.add(irregular);
  return [...forms];
}

function wordForms(word: string): string[] {
  const base = normalizeComparable(word);
  if (!base) return [];
  if (base.includes(" ") || base.includes("-")) {
    const parts = base.split(/\s+/);
    const first = parts[0];
    const sep = base.includes("-") ? "-" : " ";
    const remainder = parts.slice(1).join(" ");
    const forms = new Set<string>([base]);
    for (const firstForm of inflectSingleWord(first)) {
      forms.add(remainder ? `${firstForm}${sep}${remainder}` : firstForm);
    }
    return [...forms];
  }
  return inflectSingleWord(base);
}

function sentenceUsesWord(sentence: string, word: string): boolean {
  const normalizedSentence = ` ${normalizeComparable(sentence)} `;
  return wordForms(word).some((form) => form && normalizedSentence.includes(` ${form} `));
}

function punctuationEnded(sentence: string): boolean {
  return /[.!?]["')\]]?\s*$/.test(sentence.trim());
}

function capitalizeFirst(sentence: string): string {
  return sentence.replace(/^(\s*["'([]?\s*)([a-z])/, (_m, lead: string, letter: string) => {
    return `${lead}${letter.toUpperCase()}`;
  });
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const temp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = temp;
    }
  }
  return prev[b.length];
}

export function isCardStartedForMastery(card: MasteryCardLike): boolean {
  if (card.fsrs_state && card.fsrs_state !== "new") return true;
  if (card.card_state && card.card_state !== "new") return true;
  return Boolean(card.fsrs_last_review || card.last_reviewed_at);
}

// ---------------------------------------------------------------------------
// Exercise builders (context recognition, comprehension, recall helpers)
// ---------------------------------------------------------------------------

export interface ChoiceOption {
  id: string;
  label: string;
  isCorrect: boolean;
}

export interface ChoiceExercise {
  kind: "choice";
  prompt: string;
  context: string | null;
  question: string;
  options: ChoiceOption[];
  explanation: string;
}

export interface RevealExercise {
  kind: "reveal";
  prompt: string;
  context: string | null;
  revealLabel: string;
  revealText: string;
  confirmYesLabel: string;
  confirmNoLabel: string;
  explanation: string;
}

export type VocabularyExercise = ChoiceExercise | RevealExercise;

export interface ExercisePoolCard {
  id: string;
  word: string;
  definition?: string | null;
  french?: string | null;
  level?: string | null;
}

function meaningText(card: Pick<MasteryCardLike, "definition" | "french">): string {
  const definition = stripHtmlToText(card.definition);
  if (definition) return definition;
  return stripHtmlToText(card.french);
}

function revealMeaningText(card: Pick<MasteryCardLike, "definition" | "french">): string {
  const parts: string[] = [];
  const definition = stripHtmlToText(card.definition);
  const french = stripHtmlToText(card.french);
  if (definition) parts.push(definition);
  if (french && french !== definition) parts.push(`Français : ${french.replace(/\n+/g, " ; ")}`);
  return parts.join("\n") || "No definition stored yet.";
}

function getContextSentences(card: MasteryCardLike): string[] {
  const sentences: string[] = [];
  for (const item of extractListItems(card.examples)) {
    if (!sentences.includes(item)) sentences.push(item);
  }
  const sourceContext = stripHtmlToText(card.source_context);
  if (sourceContext && !sentences.includes(sourceContext)) sentences.push(sourceContext);
  return sentences;
}

function getClozeSentences(card: MasteryCardLike): string[] {
  const out: string[] = [];
  for (const item of extractListItems(card.cloze)) {
    const beforeArrow = item.split("→")[0].replace(/\s+/g, " ").trim();
    if (!beforeArrow) continue;
    if (beforeArrow.includes("_") || sentenceContainsWord(beforeArrow, card.word)) {
      out.push(beforeArrow);
    }
  }
  return out;
}

function pickDistractors(
  pool: readonly ExercisePoolCard[],
  card: MasteryCardLike,
  getter: (item: ExercisePoolCard) => string,
  correctNormalized: string,
  count: number,
  seed: string,
): string[] {
  const seen = new Set<string>([correctNormalized]);
  const candidates: string[] = [];
  const targetWord = normalizeComparable(card.word);
  for (const item of pool) {
    if (item.id === card.id) continue;
    if (normalizeComparable(item.word) === targetWord) continue;
    const raw = getter(item).trim();
    if (!raw) continue;
    const key = normalizeComparable(raw);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    candidates.push(raw);
  }
  if (candidates.length <= count) return deterministicShuffle(candidates, seed);
  return deterministicShuffle(candidates, seed).slice(0, count);
}

export function buildRecognitionExercise(
  card: MasteryCardLike,
  pool: readonly ExercisePoolCard[] = [],
): VocabularyExercise {
  const correct = meaningText(card);
  const contexts = getContextSentences(card);
  const context =
    contexts.find((sentence) => sentenceUsesWord(sentence, card.word)) ?? contexts[0] ?? null;
  if (!correct) {
    return {
      kind: "reveal",
      prompt: `No definition is stored for "${card.word}" yet.`,
      context,
      revealLabel: "Show the word again",
      revealText: card.word,
      confirmYesLabel: "I recognized it",
      confirmNoLabel: "I did not recognize it",
      explanation: "Add a definition to make recognition practice meaningful.",
    };
  }

  const distractors = pickDistractors(
    pool,
    card,
    (item) => stripHtmlToText(item.definition) || stripHtmlToText(item.french),
    normalizeComparable(correct),
    2,
    `${card.id}:recognition`,
  );

  if (distractors.length < 2) {
    return {
      kind: "reveal",
      prompt: `Recognize "${card.word}"${context ? " in context" : ""}.`,
      context,
      revealLabel: "Reveal meaning",
      revealText: revealMeaningText(card),
      confirmYesLabel: "I recognized the meaning",
      confirmNoLabel: "I did not recognize it",
      explanation: `"${card.word}" means: ${correct}`,
    };
  }

  const rawOptions = [
    { label: correct, isCorrect: true },
    ...distractors.map((label) => ({ label, isCorrect: false })),
  ];
  const options = deterministicShuffle(rawOptions, `${card.id}:recognition-options`).map(
    (option, index) => ({
      id: `recognition-${index}`,
      label: option.label,
      isCorrect: option.isCorrect,
    }),
  );

  return {
    kind: "choice",
    prompt: context
      ? `Read the sentence and choose what "${card.word}" means here.`
      : `Choose the meaning of "${card.word}".`,
    context,
    question: "Which meaning matches?",
    options,
    explanation: `"${card.word}" means: ${correct}`,
  };
}

function blankOutWord(sentence: string, word: string): string | null {
  if (!word.trim()) return null;
  const forms = wordForms(word).sort((a, b) => b.length - a.length);
  for (const form of forms) {
    const pattern = new RegExp(
      `(^|[^A-Za-z0-9])(${escapeRegExp(form).replace(/\s+/g, "\\s+")})(?=$|[^A-Za-z0-9])`,
      "i",
    );
    if (pattern.test(sentence)) {
      return sentence.replace(pattern, (_match, prefix: string) => `${prefix}_____`);
    }
  }
  return null;
}

export function buildComprehensionExercise(
  card: MasteryCardLike,
  pool: readonly ExercisePoolCard[] = [],
): VocabularyExercise {
  // Prefer a cloze sentence with a blank; otherwise blank the target out of an
  // example/source context. This checks understanding of the surrounding
  // sentence rather than isolated word recognition.
  const blanked =
    getClozeSentences(card).find((sentence) => sentence.includes("_")) ??
    getContextSentences(card)
      .map((sentence) => blankOutWord(sentence, card.word))
      .find((sentence): sentence is string => Boolean(sentence)) ??
    null;

  const wordDistractors = pickDistractors(
    pool,
    card,
    (item) => item.word.trim(),
    normalizeComparable(card.word),
    2,
    `${card.id}:comprehension`,
  );

  if (blanked && wordDistractors.length >= 2) {
    const rawOptions = [
      { label: card.word, isCorrect: true },
      ...wordDistractors.map((label) => ({ label, isCorrect: false })),
    ];
    const options = deterministicShuffle(rawOptions, `${card.id}:comprehension-options`).map(
      (option, index) => ({
        id: `comprehension-${index}`,
        label: option.label,
        isCorrect: option.isCorrect,
      }),
    );
    return {
      kind: "choice",
      prompt: "Use the context to choose the word or expression that fits the blank.",
      context: blanked,
      question: "Which word or expression completes the sentence?",
      options,
      explanation: `The sentence uses "${card.word}".`,
    };
  }

  // If no blank sentence could be built, check understanding of the definition
  // by choosing the matching word when distractors exist.
  const meaning = meaningText(card);
  if (meaning && wordDistractors.length >= 2) {
    const rawOptions = [
      { label: card.word, isCorrect: true },
      ...wordDistractors.map((label) => ({ label, isCorrect: false })),
    ];
    const options = deterministicShuffle(rawOptions, `${card.id}:comprehension-options`).map(
      (option, index) => ({
        id: `comprehension-${index}`,
        label: option.label,
        isCorrect: option.isCorrect,
      }),
    );
    return {
      kind: "choice",
      prompt: "Read the meaning and choose the word or expression that matches it.",
      context: meaning,
      question: "Which word or expression matches this meaning?",
      options,
      explanation: `"${card.word}" means: ${meaning}`,
    };
  }

  return {
    kind: "reveal",
    prompt: blanked
      ? "Read the sentence and think of the word that fits the blank."
      : `Think of the meaning of "${card.word}" in context, then reveal the answer.`,
    context: blanked ?? getContextSentences(card)[0] ?? null,
    revealLabel: "Reveal answer",
    revealText: blanked ? `${card.word}\n${revealMeaningText(card)}` : revealMeaningText(card),
    confirmYesLabel: "I understood it",
    confirmNoLabel: "I did not understand it",
    explanation: `"${card.word}" fits this context.`,
  };
}

export interface RecallAnswerCheck {
  outcome: PracticeOutcome;
  message: string;
}

/** Auto-check the reverse (meaning -> word) recall direction. */
export function checkRecallAnswer(word: string, answer: string): RecallAnswerCheck {
  const target = normalizeAnswer(word);
  const attempt = normalizeAnswer(answer);
  if (!attempt) {
    return { outcome: "incorrect", message: "Type the word or expression you remember." };
  }
  if (attempt === target) {
    return { outcome: "correct", message: "Correct — you retrieved the word." };
  }
  const targetForms = wordForms(word);
  const attemptNoArticle = attempt.replace(/^(?:to|a|an|the)\s+/, "");
  if (targetForms.includes(attemptNoArticle)) {
    return { outcome: "correct", message: "Correct — that is a valid form of the word." };
  }
  if (target.length >= 5 && levenshtein(attemptNoArticle, target) <= 1) {
    return {
      outcome: "partial",
      message: `Almost — check the spelling. The target is "${word}".`,
    };
  }
  return {
    outcome: "incorrect",
    message: `Not quite. The target word is "${word}".`,
  };
}

export function recallPromptForDirection(
  card: MasteryCardLike,
  direction: RecallDirection,
): { prompt: string; hiddenAnswer: string; revealText: string } {
  if (direction === "meaning_to_word") {
    return {
      prompt: "Which English word or expression matches this meaning?",
      hiddenAnswer: card.word,
      revealText: `${card.word}\n${revealMeaningText(card)}`,
    };
  }
  return {
    prompt: `What does "${card.word}" mean?`,
    hiddenAnswer: revealMeaningText(card),
    revealText: `${revealMeaningText(card)}\nFrançais : ${stripHtmlToText(card.french) || "—"}`,
  };
}

// ---------------------------------------------------------------------------
// Sentence production rules fallback (honest, limited checks)
// ---------------------------------------------------------------------------

export function evaluateProductionWithRules(input: {
  word: string;
  definition?: string | null;
  sentence: string;
}): ProductionFeedback {
  const sentence = input.sentence.trim().replace(/\s+/g, " ");
  const tokens = sentence.match(/[A-Za-z0-9']+/g) ?? [];
  const wordCount = tokens.length;
  const usesWord = sentenceUsesWord(sentence, input.word);

  let meaning: ProductionDimension;
  if (!sentence) {
    meaning = { status: "issue", feedback: "Write a sentence that uses the target word." };
  } else if (!usesWord) {
    meaning = {
      status: "issue",
      feedback: `The sentence does not use the target word or expression "${input.word}".`,
    };
  } else if (wordCount < 4) {
    meaning = {
      status: "partial",
      feedback: `"${input.word}" is present, but the sentence is too short to show its meaning clearly.`,
    };
  } else {
    meaning = {
      status: "ok",
      feedback: `"${input.word}" is used in your sentence. Basic check only — make sure the meaning fits what you intended.`,
    };
  }

  const grammarIssues: string[] = [];
  const grammarNotes: string[] = [];
  if (!sentence) {
    grammarIssues.push("There is no sentence to check.");
  } else {
    if (wordCount < 4) {
      grammarIssues.push("The sentence is too short for a reliable basic grammar check.");
    }
    if (/^[a-z]/.test(sentence)) grammarNotes.push("Start the sentence with a capital letter.");
    if (!punctuationEnded(sentence)) {
      grammarNotes.push("End the sentence with a period, question mark or exclamation mark.");
    }
    const repeated = sentence.match(/\b([A-Za-z']+)\s+\1\b/i);
    if (repeated) grammarIssues.push(`Possible repeated word: "${repeated[1]}".`);
  }
  const grammar: ProductionDimension =
    grammarIssues.length > 0
      ? { status: "issue", feedback: [...grammarIssues, ...grammarNotes].join(" ") }
      : grammarNotes.length > 0
        ? {
            status: "partial",
            feedback: `Basic checks: ${grammarNotes.join(" ")} (Full grammar parsing is not available in the offline checker.)`,
          }
        : {
            status: "ok",
            feedback:
              "Basic checks passed: capitalization, ending punctuation, length and no repeated adjacent words.",
          };

  const naturalness: ProductionDimension = {
    status: "unverified",
    feedback:
      "Naturalness is not verified by the basic checker. Compare with the model sentence or ask a teacher/AI review.",
  };
  const appropriateness: ProductionDimension = {
    status: "unverified",
    feedback:
      "Register and appropriateness depend on real context and are not verified by the basic checker. Check whether this fits where you plan to use it.",
  };

  const acceptable = meaning.status === "ok" && grammar.status !== "issue" && wordCount >= 4;
  const summary = acceptable
    ? `"${input.word}" is present and the basic checks passed. Naturalness and appropriateness remain unverified.`
    : `Not accepted yet: ${[
        ...(meaning.status === "issue" ? [meaning.feedback] : []),
        ...(grammar.status === "issue" ? [grammar.feedback] : []),
      ].join(" ")}`;

  const cleaned = sentence
    ? punctuationEnded(sentence)
      ? capitalizeFirst(sentence)
      : `${capitalizeFirst(sentence)}.`
    : "";

  return {
    evaluator: "rules",
    acceptable,
    meaning,
    grammar,
    naturalness,
    appropriateness,
    improvedVersion: cleaned && cleaned !== sentence ? cleaned : null,
    summary,
  };
}

function isDimensionStatus(value: unknown): value is ProductionDimensionStatus {
  return value === "ok" || value === "partial" || value === "issue" || value === "unverified";
}

function parseDimension(value: unknown, fallback: ProductionDimension): ProductionDimension {
  if (!value || typeof value !== "object") return fallback;
  const obj = value as { status?: unknown; feedback?: unknown };
  if (!isDimensionStatus(obj.status)) return fallback;
  return {
    status: obj.status,
    feedback:
      typeof obj.feedback === "string" && obj.feedback.trim() ? obj.feedback : fallback.feedback,
  };
}

/** Normalize stored/returned production feedback; returns null when unusable. */
export function parseProductionFeedback(value: unknown): ProductionFeedback | null {
  if (!value || typeof value !== "object") return null;
  const obj = value as Record<string, unknown>;
  const evaluator = obj.evaluator === "ai" || obj.evaluator === "rules" ? obj.evaluator : null;
  if (!evaluator) return null;
  const fallbackUnverified: ProductionDimension = {
    status: "unverified",
    feedback: "No feedback was stored for this dimension.",
  };
  const meaning = parseDimension(obj.meaning, fallbackUnverified);
  const grammar = parseDimension(obj.grammar, fallbackUnverified);
  const naturalness = parseDimension(obj.naturalness, fallbackUnverified);
  const appropriateness = parseDimension(obj.appropriateness, fallbackUnverified);
  const acceptable =
    typeof obj.acceptable === "boolean"
      ? obj.acceptable
      : meaning.status === "ok" &&
        grammar.status !== "issue" &&
        naturalness.status !== "issue" &&
        appropriateness.status !== "issue";
  const improvedVersion =
    typeof obj.improvedVersion === "string" && obj.improvedVersion.trim()
      ? obj.improvedVersion.trim()
      : null;
  const summary =
    typeof obj.summary === "string" && obj.summary.trim()
      ? obj.summary.trim()
      : acceptable
        ? "Production accepted."
        : "Production needs more work.";
  return {
    evaluator,
    acceptable,
    meaning,
    grammar,
    naturalness,
    appropriateness,
    improvedVersion,
    summary,
  };
}

/** Compute final acceptable flag from AI dimension ratings. */
export function productionAcceptableFromDimensions(input: {
  meaning: ProductionDimensionStatus;
  grammar: ProductionDimensionStatus;
  naturalness: ProductionDimensionStatus;
  appropriateness: ProductionDimensionStatus;
  evaluator: "ai" | "rules";
}): boolean {
  if (input.meaning !== "ok") return false;
  if (input.grammar === "issue") return false;
  if (input.evaluator === "ai") {
    return input.naturalness !== "issue" && input.appropriateness !== "issue";
  }
  return input.grammar === "ok" || input.grammar === "partial";
}

// ---------------------------------------------------------------------------
// Mastery assessment
// ---------------------------------------------------------------------------

function isProductionEvent(e: PracticeEventInput): boolean {
  return e.activity === "sentence_production";
}

function practiceFeedback(e: PracticeEventInput): ProductionFeedback | null {
  return parseProductionFeedback(e.feedback);
}

function isAcceptableProduction(e: PracticeEventInput): boolean {
  if (!isProductionEvent(e)) return false;
  const response = typeof e.response === "string" ? e.response.trim() : "";
  if (!response) return false;
  const feedback = practiceFeedback(e);
  if (feedback) return feedback.acceptable;
  return normalizePracticeOutcome(e.outcome) === "correct";
}

interface InternalRecallEvidence {
  at: number;
  outcome: PracticeOutcome;
  direction: RecallDirection;
  difficulty: number;
  source: "practice" | "fsrs";
}

function assessFromFiltered(
  card: MasteryCardLike,
  practice: readonly PracticeEventInput[],
  reviewLogs: readonly RecallLogInput[],
  usageEvents: readonly UsageEventInput[],
  now: Date,
): MasteryAssessment {
  const practiceSorted = [...practice].sort(
    (a, b) => parseTime(b.created_at) - parseTime(a.created_at),
  );
  const recallReviewLogs = reviewLogs.filter((log) => (log.evidence_type ?? "recall") === "recall");
  const activeUseReviewLogs = reviewLogs.filter((log) => log.evidence_type === "active_use");

  const recognitionEvents = practiceSorted.filter((e) => e.activity === "recognition");
  const recognitionCorrect = recognitionEvents.filter(
    (e) => normalizePracticeOutcome(e.outcome) === "correct",
  ).length;
  const latestRecognition = recognitionEvents[0] ?? null;
  const recognitionMet =
    recognitionCorrect >= 1 &&
    latestRecognition !== null &&
    normalizePracticeOutcome(latestRecognition.outcome) === "correct";

  const comprehensionEvents = practiceSorted.filter((e) => e.activity === "comprehension");
  const comprehensionCorrect = comprehensionEvents.filter(
    (e) => normalizePracticeOutcome(e.outcome) === "correct",
  ).length;
  const latestComprehension = comprehensionEvents[0] ?? null;
  const comprehensionMet =
    comprehensionCorrect >= 1 &&
    latestComprehension !== null &&
    normalizePracticeOutcome(latestComprehension.outcome) === "correct";

  const recallEvidence: InternalRecallEvidence[] = [];
  for (const event of practiceSorted) {
    if (event.activity !== "active_recall") continue;
    const direction = isRecallDirection(event.direction) ? event.direction : "word_to_meaning";
    recallEvidence.push({
      at: parseTime(event.created_at),
      outcome: normalizePracticeOutcome(event.outcome),
      direction,
      difficulty: clampDifficulty(
        event.difficulty,
        difficultyForActivity("active_recall", direction),
      ),
      source: "practice",
    });
  }
  for (const log of recallReviewLogs) {
    const outcome: PracticeOutcome =
      log.grade === "good" || log.grade === "easy"
        ? "correct"
        : log.grade === "hard"
          ? "partial"
          : "incorrect";
    recallEvidence.push({
      at: parseTime(log.reviewed_at),
      outcome,
      direction: "word_to_meaning",
      difficulty: 2,
      source: "fsrs",
    });
  }
  recallEvidence.sort((a, b) => b.at - a.at);

  const recallAttempts = recallEvidence.length;
  const recallSuccesses = recallEvidence.filter((e) => e.outcome === "correct").length;
  const recallPartials = recallEvidence.filter((e) => e.outcome === "partial").length;
  const recallFailures = recallEvidence.filter((e) => e.outcome === "incorrect").length;
  const recallAccuracy = recallAttempts > 0 ? recallSuccesses / recallAttempts : null;
  const wordToMeaningSuccesses = recallEvidence.filter(
    (e) => e.direction === "word_to_meaning" && e.outcome === "correct",
  ).length;
  const meaningToWordSuccesses = recallEvidence.filter(
    (e) => e.direction === "meaning_to_word" && e.outcome === "correct",
  ).length;
  const successDays = new Set(
    recallEvidence.filter((e) => e.outcome === "correct").map((e) => dayKey(e.at)),
  );
  const distinctSuccessDays = successDays.size;
  const challengingSuccesses = recallEvidence.filter(
    (e) => e.outcome === "correct" && e.difficulty >= 2,
  ).length;
  const latestRecall = recallEvidence[0] ?? null;
  const lastThreeRecall = recallEvidence.slice(0, 3);
  const recentRecallFailures = lastThreeRecall.filter((e) => e.outcome === "incorrect").length;
  const lastTwoRecallMissed =
    recallEvidence.length >= 2 &&
    recallEvidence[0].outcome === "incorrect" &&
    recallEvidence[1].outcome === "incorrect";

  // A recall only counts as basic after both receptive steps (recognition and
  // comprehension) are demonstrated. Mastery adds spacing, both directions,
  // consistency and resistance to recent mistakes.
  const recallBasicMet = recallSuccesses >= 1;
  const bidirectionalMet = wordToMeaningSuccesses >= 1 && meaningToWordSuccesses >= 1;
  const latestRecallSuccessful = latestRecall?.outcome === "correct";
  const difficultyMet = challengingSuccesses >= 1;
  const recallMasteryMet =
    recallAttempts >= MASTERY_MIN_RECALL_ATTEMPTS &&
    recallSuccesses >= MASTERY_MIN_RECALL_SUCCESSES &&
    latestRecallSuccessful &&
    recentRecallFailures <= 1 &&
    bidirectionalMet &&
    difficultyMet;
  const consistencyMet =
    distinctSuccessDays >= MASTERY_MIN_RECALL_SUCCESS_DAYS &&
    recallEvidence.some(
      (e) => e.outcome === "correct" && e.at >= now.getTime() - 30 * 24 * 60 * 60 * 1000,
    );

  const productionEvents = practiceSorted.filter(isProductionEvent);
  const productionAcceptableCount = productionEvents.filter(isAcceptableProduction).length;
  const activeUseEvents = usageEvents.length + activeUseReviewLogs.length;
  const productionBasicMet = productionAcceptableCount >= 1;
  const productionMasteryMet =
    productionAcceptableCount >= 1 &&
    productionAcceptableCount + activeUseEvents >= MASTERY_MIN_PRODUCTION_EVIDENCE;
  const lastTwoProduction = productionEvents.slice(0, 2);
  const productionIssueStreak =
    lastTwoProduction.length === 2 && lastTwoProduction.every((e) => !isAcceptableProduction(e));
  const repeatedMistakes =
    lastTwoRecallMissed || recentRecallFailures >= 2 || productionIssueStreak;
  const mistakesMet = !repeatedMistakes;
  const hasMistakeEvidence = recallAttempts > 0 || productionEvents.length > 0;

  const state = card.fsrs_state ?? card.card_state ?? "new";
  const stability =
    typeof card.fsrs_stability === "number" && Number.isFinite(card.fsrs_stability)
      ? card.fsrs_stability
      : null;
  const repetitions = card.repetitions ?? 0;
  const fsrsInReview =
    card.fsrs_state === "review" || (!card.fsrs_state && card.card_state === "review");
  const spacingMet =
    fsrsInReview &&
    stability !== null &&
    stability >= MASTERY_MIN_STABILITY_DAYS &&
    repetitions >= MASTERY_MIN_REPETITIONS;

  const started = isCardStartedForMastery(card);
  const anyEvidence =
    practice.length > 0 || reviewLogs.length > 0 || usageEvents.length > 0 || started;

  const allMasterySignalsMet =
    recognitionMet &&
    comprehensionMet &&
    recallMasteryMet &&
    difficultyMet &&
    consistencyMet &&
    spacingMet &&
    productionMasteryMet &&
    mistakesMet &&
    latestRecallSuccessful;

  let stage: MasteryStage;
  if (allMasterySignalsMet) {
    stage = "mastered";
  } else if (!anyEvidence) {
    stage = "new";
  } else if (!recognitionMet) {
    stage = "recognition";
  } else if (!comprehensionMet) {
    stage = "comprehension";
  } else if (!recallBasicMet) {
    stage = "recall";
  } else {
    stage = "production";
  }

  const completedSteps: MasteryStepKey[] = [];
  if (recognitionMet) completedSteps.push("recognition");
  if (recognitionMet && comprehensionMet) completedSteps.push("comprehension");
  if (recognitionMet && comprehensionMet && recallBasicMet) completedSteps.push("recall");
  if (recognitionMet && comprehensionMet && recallBasicMet && productionBasicMet) {
    completedSteps.push("production");
  }
  if (allMasterySignalsMet) completedSteps.push("mastered");

  const signals: MasterySignal[] = [
    {
      id: "recognition",
      label: "Recognition in context",
      status: recognitionMet ? "met" : recognitionEvents.length > 0 ? "partial" : "missing",
      detail:
        recognitionEvents.length === 0
          ? "No recognition task completed yet."
          : `${recognitionCorrect} of ${recognitionEvents.length} recognition task${recognitionEvents.length === 1 ? "" : "s"} correct${
              latestRecognition && normalizePracticeOutcome(latestRecognition.outcome) !== "correct"
                ? " (latest attempt was not correct)"
                : ""
            }.`,
    },
    {
      id: "comprehension",
      label: "Contextual understanding",
      status: comprehensionMet ? "met" : comprehensionEvents.length > 0 ? "partial" : "missing",
      detail:
        comprehensionEvents.length === 0
          ? "No contextual comprehension task completed yet."
          : `${comprehensionCorrect} of ${comprehensionEvents.length} comprehension task${comprehensionEvents.length === 1 ? "" : "s"} correct${
              latestComprehension &&
              normalizePracticeOutcome(latestComprehension.outcome) !== "correct"
                ? " (latest attempt was not correct)"
                : ""
            }.`,
    },
    {
      id: "active_recall",
      label: "Active recall accuracy",
      status: recallMasteryMet ? "met" : recallBasicMet ? "partial" : "missing",
      detail:
        recallAttempts === 0
          ? "No active-recall evidence yet."
          : `${recallSuccesses} successful recall${recallSuccesses === 1 ? "" : "s"} out of ${recallAttempts} attempt${recallAttempts === 1 ? "" : "s"}${
              recallFailures > 0 ? `, ${recallFailures} missed` : ""
            }${recallPartials > 0 ? `, ${recallPartials} partial` : ""}. Target: at least ${MASTERY_MIN_RECALL_SUCCESSES} successes in ${MASTERY_MIN_RECALL_ATTEMPTS}+ attempts with a recent success.`,
    },
    {
      id: "bidirectional_recall",
      label: "Bidirectional recall",
      status: bidirectionalMet
        ? "met"
        : wordToMeaningSuccesses + meaningToWordSuccesses > 0
          ? "partial"
          : "missing",
      detail: `Word → meaning: ${wordToMeaningSuccesses} success${wordToMeaningSuccesses === 1 ? "" : "es"}; meaning → word: ${meaningToWordSuccesses} success${meaningToWordSuccesses === 1 ? "" : "es"}. Both directions are needed.`,
    },
    {
      id: "difficulty",
      label: "Exercise difficulty",
      status: difficultyMet ? "met" : recallAttempts > 0 ? "partial" : "missing",
      detail:
        recallAttempts === 0
          ? "No recall exercise completed yet."
          : `${challengingSuccesses} successful recall${challengingSuccesses === 1 ? "" : "s"} on harder tasks (difficulty 2–3, e.g. meaning → word). At least 1 is needed; easier recognition never counts here.`,
    },
    {
      id: "recall_consistency",
      label: "Recall consistency across days",
      status: consistencyMet ? "met" : distinctSuccessDays > 0 ? "partial" : "missing",
      detail:
        distinctSuccessDays === 0
          ? "No successful recall recorded on a day yet."
          : `Successful recall on ${distinctSuccessDays} different day${distinctSuccessDays === 1 ? "" : "s"} (at least ${MASTERY_MIN_RECALL_SUCCESS_DAYS} needed).`,
    },
    {
      id: "spacing",
      label: "Long-term memory spacing (FSRS)",
      status: spacingMet
        ? "met"
        : (stability !== null && stability > 0) || repetitions > 0 || started
          ? "partial"
          : "missing",
      detail: fsrsInReview
        ? `FSRS review state · stability ${stability === null ? "unknown" : `${Math.round(stability * 10) / 10}d`} · ${repetitions} review${repetitions === 1 ? "" : "s"} (target: at least ${MASTERY_MIN_STABILITY_DAYS}d stability and ${MASTERY_MIN_REPETITIONS} reviews).`
        : `FSRS state is "${state}" — long-term spacing begins once the card is in the Review state. FSRS schedules this automatically.`,
    },
    {
      id: "production",
      label: "Production & active use",
      status: productionMasteryMet ? "met" : productionBasicMet ? "partial" : "missing",
      detail:
        productionEvents.length === 0 && activeUseEvents === 0
          ? "No sentence production or active-use evidence yet."
          : `${productionAcceptableCount} accepted sentence${productionAcceptableCount === 1 ? "" : "s"} out of ${productionEvents.length} attempt${productionEvents.length === 1 ? "" : "s"} · ${activeUseEvents} active-use speaking event${activeUseEvents === 1 ? "" : "s"}. At least 1 accepted sentence and ${MASTERY_MIN_PRODUCTION_EVIDENCE} total production/active-use evidence pieces needed.`,
    },
    {
      id: "repeated_mistakes",
      label: "Repeated mistakes",
      status: repeatedMistakes ? "missing" : hasMistakeEvidence ? "met" : "missing",
      detail: repeatedMistakes
        ? `Recent repeated misses detected (${recentRecallFailures} in the last 3 recall attempts${lastTwoRecallMissed ? ", last two missed" : ""}${productionIssueStreak ? "; last two production attempts not accepted" : ""}). Earn fresh successful recalls and accepted production to recover mastery.`
        : hasMistakeEvidence
          ? "No repeated recent misses in recall or production."
          : "No recall or production evidence yet — mistakes cannot be assessed.",
    },
  ];

  let nextAction: MasteryNextAction;
  if (stage === "mastered") {
    nextAction = {
      activity: null,
      label: "Keep reviewing as scheduled",
      reason:
        "All mastery signals are met. FSRS continues scheduling reviews without changing its intervals.",
    };
  } else if (stage === "new") {
    nextAction = {
      activity: "recognition",
      label: "Start with recognition",
      reason: "See the word in context and choose its meaning to begin the mastery path.",
    };
  } else if (stage === "recognition") {
    nextAction = {
      activity: "recognition",
      label: "Complete recognition in context",
      reason: recognitionMet
        ? "Recognition passed; move on to contextual understanding."
        : "Complete a recognition-in-context task correctly. Recognition never counts as active recall or production.",
    };
  } else if (stage === "comprehension") {
    nextAction = {
      activity: "comprehension",
      label: "Complete contextual understanding",
      reason: comprehensionMet
        ? "Comprehension passed; continue with active recall."
        : "Use the context to complete a comprehension task correctly before active recall.",
    };
  } else if (stage === "recall") {
    nextAction = {
      activity: "active_recall",
      label: "Complete active recall",
      reason: recallBasicMet
        ? "Active recall passed; write a sentence to move into production."
        : "Recall the word or meaning without seeing the answer first.",
    };
  } else if (!productionMasteryMet) {
    nextAction = productionBasicMet
      ? {
          activity: "sentence_production",
          label: "Add one more production evidence",
          reason:
            activeUseEvents > 0
              ? "Use the word in another accepted sentence (or keep using it in speaking) to complete production breadth."
              : "One accepted sentence is recorded. Add another accepted sentence or use the word in speaking.",
        }
      : {
          activity: "sentence_production",
          label: "Write a sentence with feedback",
          reason:
            "Produce your own sentence using the word and review feedback on meaning, grammar, naturalness and appropriateness.",
        };
  } else if (!bidirectionalMet) {
    nextAction = {
      activity: "active_recall",
      label: "Recall in the other direction",
      reason: `Add a successful ${wordToMeaningSuccesses === 0 ? "word → meaning" : "meaning → word"} recall. Both directions are required for mastery.`,
    };
  } else if (!recallMasteryMet) {
    nextAction = {
      activity: "active_recall",
      label: "Build active-recall history",
      reason:
        latestRecall && latestRecall.outcome !== "correct"
          ? "Your latest recall attempt was not successful. Earn a fresh successful recall."
          : "Complete at least 3 recall attempts with 2 successes, both directions, and a recent success.",
    };
  } else if (!consistencyMet) {
    nextAction = {
      activity: "active_recall",
      label: "Recall again on another day",
      reason: "Successful recall on at least 2 different days is required to show consistency.",
    };
  } else if (!spacingMet) {
    nextAction = {
      activity: "review",
      label: "Continue FSRS reviews",
      reason:
        "Recall evidence is healthy. Long-term mastery still needs FSRS review stability of at least 21 days and 3 reviews — FSRS schedules this automatically.",
    };
  } else {
    nextAction = {
      activity: "sentence_production",
      label: "Recover from recent mistakes",
      reason:
        "Your last two production attempts were not accepted. Write a fresh accepted sentence to restore mastery.",
    };
  }

  const isMastered = stage === "mastered";
  const insufficientMessage = isMastered
    ? ""
    : anyEvidence
      ? `Not enough mastery evidence yet: ${signals
          .filter((signal) => signal.status !== "met")
          .slice(0, 3)
          .map((signal) => `${signal.label} (${signal.status})`)
          .join(", ")}.`
      : "No mastery evidence yet. Complete practice activities and FSRS reviews to build an explainable mastery record.";

  return {
    cardId: card.id,
    stage,
    stageLabel: MASTERY_STAGE_LABELS[stage],
    isMastered,
    sufficientForMastery: isMastered,
    insufficientData: !isMastered,
    insufficientMessage,
    completedSteps,
    nextAction,
    signals,
    breakdown: {
      recognition: { attempts: recognitionEvents.length, correct: recognitionCorrect },
      comprehension: { attempts: comprehensionEvents.length, correct: comprehensionCorrect },
      recall: {
        attempts: recallAttempts,
        successes: recallSuccesses,
        partials: recallPartials,
        failures: recallFailures,
        accuracy: recallAccuracy,
        wordToMeaningSuccesses,
        meaningToWordSuccesses,
        distinctSuccessDays,
        challengingSuccesses,
      },
      production: {
        attempts: productionEvents.length,
        acceptable: productionAcceptableCount,
        activeUseEvents,
        repeatedIssues: productionIssueStreak,
      },
      fsrs: {
        state,
        stabilityDays: stability,
        repetitions,
      },
      repeatedMistakes: {
        recentRecallFailures,
        recentRecallAttempts: lastThreeRecall.length,
        lastTwoRecallMissed,
        productionIssueStreak,
      },
    },
    criteriaSummary: MASTERY_CRITERIA_SUMMARY,
  };
}

export function assessVocabularyMastery(
  card: MasteryCardLike,
  evidence: VocabularyEvidenceInput = {},
  now: Date = new Date(),
): MasteryAssessment {
  const practice = (evidence.practiceEvents ?? []).filter((e) => e.card_id === card.id);
  const reviewLogs = (evidence.reviewLogs ?? []).filter((e) => e.card_id === card.id);
  const usageEvents = (evidence.usageEvents ?? []).filter((e) => e.card_id === card.id);
  return assessFromFiltered(card, practice, reviewLogs, usageEvents, now);
}

/** Build an assessment map for a library list in one pass (groups evidence once). */
export function buildVocabularyAssessments(
  cards: readonly MasteryCardLike[],
  evidence: VocabularyEvidenceInput = {},
  now: Date = new Date(),
): Map<string, MasteryAssessment> {
  const practiceByCard = new Map<string, PracticeEventInput[]>();
  for (const event of evidence.practiceEvents ?? []) {
    const bucket = practiceByCard.get(event.card_id);
    if (bucket) bucket.push(event);
    else practiceByCard.set(event.card_id, [event]);
  }
  const logsByCard = new Map<string, RecallLogInput[]>();
  for (const log of evidence.reviewLogs ?? []) {
    const bucket = logsByCard.get(log.card_id);
    if (bucket) bucket.push(log);
    else logsByCard.set(log.card_id, [log]);
  }
  const usageByCard = new Map<string, UsageEventInput[]>();
  for (const event of evidence.usageEvents ?? []) {
    const bucket = usageByCard.get(event.card_id);
    if (bucket) bucket.push(event);
    else usageByCard.set(event.card_id, [event]);
  }
  const map = new Map<string, MasteryAssessment>();
  for (const card of cards) {
    map.set(
      card.id,
      assessFromFiltered(
        card,
        practiceByCard.get(card.id) ?? [],
        logsByCard.get(card.id) ?? [],
        usageByCard.get(card.id) ?? [],
        now,
      ),
    );
  }
  return map;
}

export function summarizeMasteryStages(
  cards: readonly MasteryCardLike[],
  assessments: ReadonlyMap<string, MasteryAssessment>,
): Record<MasteryStage, number> {
  const counts: Record<MasteryStage, number> = {
    new: 0,
    recognition: 0,
    comprehension: 0,
    recall: 0,
    production: 0,
    mastered: 0,
  };
  for (const card of cards) {
    const assessment = assessments.get(card.id);
    counts[assessment?.stage ?? "new"] += 1;
  }
  return counts;
}

// ---------------------------------------------------------------------------
// Recent review accuracy (used by workload-aware new-word pacing)
// ---------------------------------------------------------------------------

export interface RecentRecallAccuracy {
  attempts: number;
  successes: number;
  accuracy: number | null;
}

/** Recall accuracy over the last `days` using FSRS recall logs only. */
export function summarizeRecentRecallAccuracy(
  reviewLogs: readonly RecallLogInput[],
  now: Date = new Date(),
  days = 14,
): RecentRecallAccuracy {
  const cutoff = now.getTime() - Math.max(1, days) * 24 * 60 * 60 * 1000;
  let attempts = 0;
  let successes = 0;
  for (const log of reviewLogs) {
    if ((log.evidence_type ?? "recall") !== "recall") continue;
    const at = parseTime(log.reviewed_at);
    if (at < cutoff || at > now.getTime() + 60 * 60 * 1000) continue;
    attempts += 1;
    if (log.grade === "good" || log.grade === "easy") successes += 1;
  }
  return {
    attempts,
    successes,
    accuracy: attempts > 0 ? successes / attempts : null,
  };
}

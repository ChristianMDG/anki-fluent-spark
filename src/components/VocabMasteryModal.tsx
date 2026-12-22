import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  BookOpen,
  CheckCircle2,
  Loader2,
  MessageSquareText,
  PenLine,
  RefreshCw,
  RotateCcw,
  Sparkles,
  X,
  AlertCircle,
} from "lucide-react";
import type { CardRow } from "./VocabCard";
import { MasteryStageBadge, MasteryStepBar } from "./MasteryProgress";
import { useDialogA11y } from "@/hooks/use-dialog-a11y";
import { fetchCardDetail } from "@/lib/queries";
import {
  VOCABULARY_EVIDENCE_QUERY_KEY,
  recordPracticeEvent,
  type RecordPracticeEventInput,
} from "@/lib/mastery-data";
import {
  buildComprehensionExercise,
  buildRecognitionExercise,
  checkRecallAnswer,
  difficultyForActivity,
  evaluateProductionWithRules,
  parseProductionFeedback,
  stripHtmlToText,
  type MasteryAssessment,
  type MasteryCardLike,
  type PracticeActivity,
  type ProductionDimension,
  type ProductionFeedback,
  type RecallDirection,
  type VocabularyExercise,
} from "@/lib/mastery";
import { evaluateVocabularyProduction } from "@/lib/mastery.functions";

interface VocabMasteryModalProps {
  card: CardRow;
  assessment: MasteryAssessment;
  pool: readonly {
    id: string;
    word: string;
    definition?: string | null;
    french?: string | null;
    level?: string | null;
  }[];
  onClose: () => void;
}

const ACTIVITY_META: {
  key: PracticeActivity;
  label: string;
  shortLabel: string;
  icon: typeof BookOpen;
}[] = [
  {
    key: "recognition",
    label: "Recognition in context",
    shortLabel: "Recognition",
    icon: BookOpen,
  },
  {
    key: "comprehension",
    label: "Contextual understanding",
    shortLabel: "Comprehension",
    icon: MessageSquareText,
  },
  { key: "active_recall", label: "Active recall", shortLabel: "Recall", icon: RotateCcw },
  {
    key: "sentence_production",
    label: "Sentence production",
    shortLabel: "Production",
    icon: PenLine,
  },
];

function initialPracticeActivity(assessment: MasteryAssessment): PracticeActivity | null {
  for (const item of ACTIVITY_META) {
    if (assessment.nextAction.activity === item.key) return item.key;
  }
  return null;
}

function initialRecallDirection(assessment: MasteryAssessment): RecallDirection {
  if (assessment.breakdown.recall.wordToMeaningSuccesses === 0) return "word_to_meaning";
  if (assessment.breakdown.recall.meaningToWordSuccesses === 0) return "meaning_to_word";
  return "word_to_meaning";
}

function outcomeFromProduction(feedback: ProductionFeedback): "correct" | "partial" | "incorrect" {
  if (feedback.acceptable) return "correct";
  if (feedback.meaning.status === "issue" || feedback.grammar.status === "issue")
    return "incorrect";
  return "partial";
}

function dimensionLabel(dimension: ProductionDimension): { label: string; tone: string } {
  switch (dimension.status) {
    case "ok":
      return { label: "Good", tone: "text-emerald-200 border-emerald-500/30 bg-emerald-500/10" };
    case "partial":
      return { label: "Partial", tone: "text-amber-200 border-amber-500/30 bg-amber-500/10" };
    case "issue":
      return { label: "Issue", tone: "text-red-200 border-red-500/30 bg-red-500/10" };
    default:
      return { label: "Not verified", tone: "text-muted-foreground border-white/15 bg-white/5" };
  }
}

function recallMeaningText(card: MasteryCardLike): string {
  const definition = stripHtmlToText(card.definition);
  const french = stripHtmlToText(card.french);
  const parts: string[] = [];
  if (definition) parts.push(definition);
  if (french && french !== definition) parts.push(`Français : ${french.replace(/\n+/g, " ; ")}`);
  return parts.join("\n") || "No definition stored yet.";
}

const DIMENSIONS: {
  key: keyof Pick<ProductionFeedback, "meaning" | "grammar" | "naturalness" | "appropriateness">;
  label: string;
}[] = [
  { key: "meaning", label: "Meaning" },
  { key: "grammar", label: "Grammar" },
  { key: "naturalness", label: "Naturalness" },
  { key: "appropriateness", label: "Appropriateness" },
];

export function VocabMasteryModal({ card, assessment, pool, onClose }: VocabMasteryModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const qc = useQueryClient();
  const evaluateProductionFn = useServerFn(evaluateVocabularyProduction);
  const busyRef = useRef(false);
  useDialogA11y({
    containerRef: dialogRef,
    onClose: () => {
      if (!busyRef.current) onClose();
    },
  });

  const detailQuery = useQuery({
    queryKey: ["card-detail", card.id],
    queryFn: () => fetchCardDetail(card.id),
    staleTime: 5 * 60_000,
  });

  const fullCard: MasteryCardLike = useMemo(
    () => ({
      ...card,
      ...(detailQuery.data ?? {}),
    }),
    [card, detailQuery.data],
  );

  const [active, setActive] = useState<PracticeActivity | null>(() =>
    initialPracticeActivity(assessment),
  );
  const [attemptKey, setAttemptKey] = useState(0);
  const [selectedOptionId, setSelectedOptionId] = useState<string | null>(null);
  const [revealOpen, setRevealOpen] = useState(false);
  const [recallDirection, setRecallDirection] = useState<RecallDirection>(() =>
    initialRecallDirection(assessment),
  );
  const [recallText, setRecallText] = useState("");
  const [recallChecked, setRecallChecked] = useState<{
    outcome: "correct" | "partial" | "incorrect";
    message: string;
  } | null>(null);
  const [recallAnswerRevealed, setRecallAnswerRevealed] = useState(false);
  const [productionText, setProductionText] = useState("");
  const [productionFeedback, setProductionFeedback] = useState<ProductionFeedback | null>(null);
  const [productionEvaluated, setProductionEvaluated] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);
  const [pendingSave, setPendingSave] = useState<RecordPracticeEventInput | null>(null);

  const startedAtRef = useRef<number>(Date.now());

  // Reset the current task whenever the learner switches activity or asks for
  // another attempt. Saved evidence and the stage come from the parent query.
  useEffect(() => {
    setAttemptKey((k) => k + 1);
  }, [active, recallDirection, card.id]);

  useEffect(() => {
    setSelectedOptionId(null);
    setRevealOpen(false);
    setRecallText("");
    setRecallChecked(null);
    setRecallAnswerRevealed(false);
    setProductionFeedback(null);
    setProductionEvaluated(false);
    setPendingSave(null);
    setSaveError(null);
    setSavedFlash(false);
    startedAtRef.current = Date.now();
  }, [attemptKey]);

  const recognitionExercise = useMemo(
    () => buildRecognitionExercise(fullCard, pool),
    [fullCard, pool],
  );
  const comprehensionExercise = useMemo(
    () => buildComprehensionExercise(fullCard, pool),
    [fullCard, pool],
  );

  const saveMutation = useMutation({
    mutationFn: (input: RecordPracticeEventInput) => recordPracticeEvent(input),
  });

  async function saveEvidence(input: RecordPracticeEventInput): Promise<boolean> {
    setSaveError(null);
    setSavedFlash(false);
    try {
      await saveMutation.mutateAsync(input);
      await qc.invalidateQueries({ queryKey: VOCABULARY_EVIDENCE_QUERY_KEY });
      setPendingSave(null);
      setSavedFlash(true);
      return true;
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Could not save mastery evidence. Try again.";
      setSaveError(message);
      setPendingSave(input);
      return false;
    }
  }

  async function persistEvidence(input: RecordPracticeEventInput): Promise<boolean> {
    if (busyRef.current) return false;
    busyRef.current = true;
    setSaving(true);
    try {
      return await saveEvidence(input);
    } finally {
      busyRef.current = false;
      setSaving(false);
    }
  }

  async function retryPendingSave() {
    if (!pendingSave) return;
    await persistEvidence(pendingSave);
  }

  function startAnotherAttempt() {
    if (busyRef.current) return;
    setAttemptKey((k) => k + 1);
  }

  function chooseActivity(next: PracticeActivity) {
    if (next === active || busyRef.current) return;
    setSaveError(null);
    setSavedFlash(false);
    setPendingSave(null);
    setActive(next);
  }

  function renderNextActionButton(currentActivity: PracticeActivity) {
    const next = assessment.nextAction.activity;
    if (!next || next === "review" || next === currentActivity) return null;
    return (
      <button
        type="button"
        disabled={saving}
        onClick={() => chooseActivity(next)}
        className="inline-flex items-center gap-1.5 rounded-lg border border-[color:var(--color-gold)]/40 bg-[color:var(--color-gold)]/10 px-3 py-2 text-xs text-[color:var(--color-gold)] hover:bg-[color:var(--color-gold)]/15 transition disabled:opacity-50"
      >
        <Sparkles size={13} /> Next: {assessment.nextAction.label}
      </button>
    );
  }

  function saveStatusText(): string {
    if (savedFlash) return "evidence saved";
    if (saving) return "saving evidence…";
    return "evidence not saved yet";
  }

  function answerChoice(
    exercise: Extract<VocabularyExercise, { kind: "choice" }>,
    optionId: string,
    activity: PracticeActivity,
  ) {
    if (selectedOptionId !== null || busyRef.current) return;
    const option = exercise.options.find((item) => item.id === optionId);
    if (!option) return;
    setSelectedOptionId(optionId);
    const outcome = option.isCorrect ? "correct" : "incorrect";
    const direction = null;
    void persistEvidence({
      cardId: card.id,
      activity,
      direction,
      outcome,
      difficulty: difficultyForActivity(activity, direction),
      prompt: exercise.prompt,
      response: option.label,
      evaluator: "self",
      durationMs: Date.now() - startedAtRef.current,
    });
  }

  function revealAnswer() {
    if (busyRef.current) return;
    setRevealOpen(true);
    setSavedFlash(false);
  }

  async function confirmRevealOutcome(
    exercise: Extract<VocabularyExercise, { kind: "reveal" }>,
    activity: PracticeActivity,
    outcome: "correct" | "incorrect",
  ) {
    await persistEvidence({
      cardId: card.id,
      activity,
      direction: null,
      outcome,
      difficulty: difficultyForActivity(activity, null),
      prompt: exercise.prompt,
      response: outcome === "correct" ? "Self-reported understood" : "Self-reported not understood",
      evaluator: "self",
      durationMs: Date.now() - startedAtRef.current,
    });
  }

  async function gradeRecallWordToMeaning(outcome: "correct" | "partial" | "incorrect") {
    if (pendingSave || savedFlash) return;
    await persistEvidence({
      cardId: card.id,
      activity: "active_recall",
      direction: recallDirection,
      outcome,
      difficulty: difficultyForActivity("active_recall", recallDirection),
      prompt: `What does "${card.word}" mean?`,
      response: recallText,
      evaluator: "self",
      durationMs: Date.now() - startedAtRef.current,
    });
  }

  async function checkMeaningToWord() {
    if (recallChecked || pendingSave || savedFlash) return;
    const result = checkRecallAnswer(card.word, recallText);
    setRecallChecked(result);
    await persistEvidence({
      cardId: card.id,
      activity: "active_recall",
      direction: recallDirection,
      outcome: result.outcome,
      difficulty: difficultyForActivity("active_recall", recallDirection),
      prompt: `Which word matches this meaning? ${recallMeaningText(fullCard)}`.trim(),
      response: recallText,
      evaluator: "rules",
      durationMs: Date.now() - startedAtRef.current,
    });
  }

  async function evaluateProduction() {
    const sentence = productionText.trim();
    if (!sentence || busyRef.current) return;
    busyRef.current = true;
    setSaving(true);
    setSaveError(null);
    setSavedFlash(false);
    setPendingSave(null);
    setProductionEvaluated(false);

    try {
      let feedback: ProductionFeedback;
      try {
        const result = await evaluateProductionFn({
          data: {
            word: fullCard.word,
            definition: fullCard.definition ?? null,
            level: fullCard.level ?? null,
            context: fullCard.source_context ?? null,
            sentence,
          },
        });
        feedback =
          parseProductionFeedback(result) ??
          evaluateProductionWithRules({
            word: fullCard.word,
            definition: fullCard.definition,
            sentence,
          });
      } catch {
        // Offline / server unavailable: basic deterministic checks, with
        // naturalness and appropriateness explicitly shown as unverified.
        feedback = evaluateProductionWithRules({
          word: fullCard.word,
          definition: fullCard.definition,
          sentence,
        });
      }

      setProductionFeedback(feedback);
      setProductionEvaluated(true);
      await saveEvidence({
        cardId: card.id,
        activity: "sentence_production",
        direction: null,
        outcome: outcomeFromProduction(feedback),
        difficulty: difficultyForActivity("sentence_production", null),
        prompt: `Write a sentence using "${card.word}".`,
        response: sentence,
        feedback,
        evaluator: feedback.evaluator,
        durationMs: Date.now() - startedAtRef.current,
      });
    } finally {
      busyRef.current = false;
      setSaving(false);
    }
  }

  function renderExercise(exercise: VocabularyExercise, activity: PracticeActivity) {
    if (exercise.kind === "choice") {
      const answered = selectedOptionId !== null;
      const selected = exercise.options.find((option) => option.id === selectedOptionId) ?? null;
      const resultCorrect = selected?.isCorrect === true;
      return (
        <div className="space-y-4">
          <div>
            <p className="text-sm text-neutral-200">{exercise.prompt}</p>
            {exercise.context && (
              <blockquote className="mt-3 pl-3 border-l-2 border-[color:var(--color-gold)]/50 text-sm text-neutral-200 leading-relaxed">
                {exercise.context}
              </blockquote>
            )}
          </div>
          <p className="text-xs font-medium text-muted-foreground">{exercise.question}</p>
          <div className="space-y-2" role="group" aria-label={exercise.question}>
            {exercise.options.map((option) => {
              const isSelected = selectedOptionId === option.id;
              const showCorrect = answered && option.isCorrect;
              const showWrong = answered && isSelected && !option.isCorrect;
              return (
                <button
                  key={option.id}
                  type="button"
                  disabled={answered}
                  onClick={() => answerChoice(exercise, option.id, activity)}
                  className={`w-full text-left rounded-lg border px-3 py-2.5 text-sm transition disabled:cursor-default ${
                    showCorrect
                      ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-100"
                      : showWrong
                        ? "border-red-500/50 bg-red-500/10 text-red-100"
                        : answered
                          ? "border-white/10 text-muted-foreground opacity-70"
                          : "border-white/15 hover:border-white/30 hover:bg-white/5 text-neutral-200"
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
          {answered && (
            <div
              role="status"
              className={`rounded-lg border px-3 py-2.5 text-xs leading-relaxed ${
                resultCorrect
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-100"
                  : "border-amber-500/30 bg-amber-500/10 text-amber-100"
              }`}
            >
              <p className="font-medium mb-0.5">
                {resultCorrect ? "Correct" : "Not correct yet"} — {saveStatusText()}.
              </p>
              <p>{exercise.explanation}</p>
            </div>
          )}
          {answered && (
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                disabled={saving}
                onClick={startAnotherAttempt}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-2 text-xs text-neutral-200 hover:bg-white/5 transition disabled:opacity-50"
              >
                <RefreshCw size={13} /> Try another task
              </button>
              {renderNextActionButton(activity)}
            </div>
          )}
        </div>
      );
    }

    return (
      <div className="space-y-4">
        <div>
          <p className="text-sm text-neutral-200">{exercise.prompt}</p>
          {exercise.context && (
            <blockquote className="mt-3 pl-3 border-l-2 border-[color:var(--color-gold)]/50 text-sm text-neutral-200 leading-relaxed">
              {exercise.context}
            </blockquote>
          )}
        </div>
        {!revealOpen ? (
          <button
            type="button"
            onClick={revealAnswer}
            className="btn-crimson rounded-lg px-4 py-2 text-xs font-medium inline-flex items-center gap-2"
          >
            <BookOpen size={13} /> {exercise.revealLabel}
          </button>
        ) : (
          <div className="space-y-3">
            <div className="rounded-lg border border-white/10 bg-white/5 p-3 text-sm text-neutral-200 whitespace-pre-line">
              {exercise.revealText}
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={saving || savedFlash}
                onClick={() => void confirmRevealOutcome(exercise, activity, "correct")}
                className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200 hover:bg-emerald-500/15 disabled:opacity-50"
              >
                {exercise.confirmYesLabel}
              </button>
              <button
                type="button"
                disabled={saving || savedFlash}
                onClick={() => void confirmRevealOutcome(exercise, activity, "incorrect")}
                className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200 hover:bg-amber-500/15 disabled:opacity-50"
              >
                {exercise.confirmNoLabel}
              </button>
            </div>
            <p className="text-[11px] text-muted-foreground">{exercise.explanation}</p>
            {savedFlash && (
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  disabled={saving}
                  onClick={startAnotherAttempt}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-2 text-xs text-neutral-200 hover:bg-white/5 transition disabled:opacity-50"
                >
                  <RefreshCw size={13} /> Try another task
                </button>
                {renderNextActionButton(activity)}
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  function renderRecall() {
    const isMeaningToWord = recallDirection === "meaning_to_word";
    const meaningText = recallMeaningText(fullCard);
    const answered = isMeaningToWord ? recallChecked !== null : savedFlash;
    return (
      <div className="space-y-4">
        <div
          role="group"
          aria-label="Recall direction"
          className="flex gap-1 glass-panel-soft p-1 rounded-lg w-fit max-w-full overflow-x-auto"
        >
          <button
            type="button"
            aria-pressed={recallDirection === "word_to_meaning"}
            onClick={() => setRecallDirection("word_to_meaning")}
            className={`px-3 py-1.5 rounded-md text-xs whitespace-nowrap transition ${
              recallDirection === "word_to_meaning"
                ? "bg-[color:var(--color-crimson)]/40 text-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            Word → meaning
          </button>
          <button
            type="button"
            aria-pressed={recallDirection === "meaning_to_word"}
            onClick={() => setRecallDirection("meaning_to_word")}
            className={`px-3 py-1.5 rounded-md text-xs whitespace-nowrap transition ${
              recallDirection === "meaning_to_word"
                ? "bg-[color:var(--color-crimson)]/40 text-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            Meaning → word
          </button>
        </div>

        {isMeaningToWord ? (
          <>
            <div>
              <p className="text-sm text-neutral-200">
                Which word or expression matches this meaning?
              </p>
              <blockquote className="mt-3 pl-3 border-l-2 border-[color:var(--color-gold)]/50 text-sm text-neutral-200 leading-relaxed whitespace-pre-line">
                {meaningText}
              </blockquote>
            </div>
            <label className="block space-y-1">
              <span className="label-mono text-[10px] text-muted-foreground">Your answer</span>
              <input
                value={recallText}
                onChange={(e) => setRecallText(e.target.value)}
                disabled={recallChecked !== null || saving}
                placeholder="Type the word or expression…"
                maxLength={200}
                autoComplete="off"
                className="w-full glass-panel-soft px-3 py-2.5 rounded-lg text-sm focus:outline-none focus:ring-1 focus:ring-[color:var(--color-crimson-glow)] disabled:opacity-70"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && recallText.trim() && recallChecked === null) {
                    e.preventDefault();
                    void checkMeaningToWord();
                  }
                }}
              />
            </label>
            {recallChecked === null ? (
              <button
                type="button"
                disabled={!recallText.trim() || saving}
                onClick={() => void checkMeaningToWord()}
                className="btn-crimson rounded-lg px-4 py-2 text-xs font-medium inline-flex items-center gap-2 disabled:opacity-50"
              >
                <CheckCircle2 size={13} /> Check answer
              </button>
            ) : (
              <div
                role="status"
                className={`rounded-lg border px-3 py-2.5 text-xs ${
                  recallChecked.outcome === "correct"
                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-100"
                    : recallChecked.outcome === "partial"
                      ? "border-amber-500/30 bg-amber-500/10 text-amber-100"
                      : "border-amber-500/30 bg-amber-500/10 text-amber-100"
                }`}
              >
                <p className="font-medium">{recallChecked.message}</p>
                <p className="mt-1 text-muted-foreground">
                  Target: <span className="text-neutral-200">{card.word}</span>
                </p>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  Evidence: {saveStatusText()}.
                </p>
              </div>
            )}
          </>
        ) : (
          <>
            <div>
              <p className="text-sm text-neutral-200">What does this word or expression mean?</p>
              <p className="mt-3 text-2xl font-bold text-white break-words">{card.word}</p>
            </div>
            <label className="block space-y-1">
              <span className="label-mono text-[10px] text-muted-foreground">
                Write what you remember before revealing
              </span>
              <textarea
                value={recallText}
                onChange={(e) => setRecallText(e.target.value)}
                disabled={recallAnswerRevealed}
                rows={3}
                maxLength={600}
                placeholder="Your definition or translation…"
                className="w-full glass-panel-soft px-3 py-2 rounded-lg text-sm resize-y focus:outline-none focus:ring-1 focus:ring-[color:var(--color-crimson-glow)] disabled:opacity-70"
              />
            </label>
            {!recallAnswerRevealed ? (
              <button
                type="button"
                onClick={() => setRecallAnswerRevealed(true)}
                className="btn-crimson rounded-lg px-4 py-2 text-xs font-medium inline-flex items-center gap-2"
              >
                <BookOpen size={13} /> Reveal answer
              </button>
            ) : (
              <div className="space-y-3">
                <div className="rounded-lg border border-white/10 bg-white/5 p-3 text-sm text-neutral-200 whitespace-pre-line">
                  {meaningText}
                </div>
                {recallChecked === null ? (
                  <div className="space-y-2">
                    <p className="text-xs text-muted-foreground">
                      Grade your own recall honestly. This evidence is separate from FSRS
                      scheduling.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={saving || savedFlash || pendingSave !== null}
                        onClick={() => void gradeRecallWordToMeaning("correct")}
                        className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200 hover:bg-emerald-500/15 disabled:opacity-50"
                      >
                        I recalled it
                      </button>
                      <button
                        type="button"
                        disabled={saving || savedFlash || pendingSave !== null}
                        onClick={() => void gradeRecallWordToMeaning("partial")}
                        className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200 hover:bg-amber-500/15 disabled:opacity-50"
                      >
                        I got part of it
                      </button>
                      <button
                        type="button"
                        disabled={saving || savedFlash || pendingSave !== null}
                        onClick={() => void gradeRecallWordToMeaning("incorrect")}
                        className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200 hover:bg-red-500/15 disabled:opacity-50"
                      >
                        I did not recall it
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            )}
          </>
        )}

        {(savedFlash || answered) && (
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              disabled={saving}
              onClick={startAnotherAttempt}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-2 text-xs text-neutral-200 hover:bg-white/5 transition disabled:opacity-50"
            >
              <RefreshCw size={13} /> Try another recall
            </button>
            {renderNextActionButton("active_recall")}
          </div>
        )}
      </div>
    );
  }

  function renderProduction() {
    return (
      <div className="space-y-4">
        <div>
          <p className="text-sm text-neutral-200">
            Write your own sentence using{" "}
            <span className="font-semibold text-white">“{card.word}”</span>. You will get feedback
            on meaning, grammar, naturalness and appropriateness.
          </p>
          {fullCard.source_context && (
            <p className="mt-2 text-xs text-muted-foreground italic">
              Context: {stripHtmlToText(fullCard.source_context)}
            </p>
          )}
          {fullCard.definition && (
            <p className="mt-2 text-xs text-muted-foreground">
              Meaning: {stripHtmlToText(fullCard.definition)}
            </p>
          )}
        </div>

        <label className="block space-y-1">
          <span className="label-mono text-[10px] text-muted-foreground">
            Your sentence (written)
          </span>
          <textarea
            value={productionText}
            onChange={(e) => setProductionText(e.target.value)}
            rows={3}
            maxLength={600}
            disabled={productionEvaluated}
            placeholder={`Write a natural sentence with "${card.word}"…`}
            className="w-full glass-panel-soft px-3 py-2 rounded-lg text-sm resize-y focus:outline-none focus:ring-1 focus:ring-[color:var(--color-crimson-glow)] disabled:opacity-70"
          />
        </label>

        {!productionEvaluated ? (
          <button
            type="button"
            disabled={!productionText.trim() || saving}
            onClick={() => void evaluateProduction()}
            className="btn-crimson rounded-lg px-4 py-2 text-xs font-medium inline-flex items-center gap-2 disabled:opacity-50"
          >
            {saving ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
            {saving ? "Checking sentence…" : "Get feedback"}
          </button>
        ) : null}

        {productionFeedback && (
          <div className="space-y-3">
            <div
              role="status"
              className={`rounded-lg border px-3 py-2.5 text-xs leading-relaxed ${
                productionFeedback.acceptable
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-100"
                  : "border-amber-500/30 bg-amber-500/10 text-amber-100"
              }`}
            >
              <p className="font-medium">
                {productionFeedback.acceptable ? "Accepted" : "Not accepted yet"} —{" "}
                {saveStatusText()}.
              </p>
              <p className="mt-0.5">{productionFeedback.summary}</p>
              <p className="mt-1 text-[11px] opacity-80">
                {productionFeedback.evaluator === "ai"
                  ? "Written sentence evaluated by AI across all four dimensions. Speaking pronunciation was not assessed."
                  : "Offline basic checks only: naturalness and appropriateness are not verified. Speaking pronunciation was not assessed."}
              </p>
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              {DIMENSIONS.map(({ key, label }) => {
                const dimension = productionFeedback[key];
                const meta = dimensionLabel(dimension);
                return (
                  <div
                    key={key}
                    className="rounded-lg border border-white/10 bg-white/[0.03] p-3 space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-neutral-200">{label}</span>
                      <span
                        className={`label-mono text-[9px] uppercase rounded border px-1.5 py-0.5 ${meta.tone}`}
                      >
                        {meta.label}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground leading-relaxed">
                      {dimension.feedback}
                    </p>
                  </div>
                );
              })}
            </div>

            {productionFeedback.improvedVersion && (
              <div className="rounded-lg border border-white/10 bg-white/5 p-3">
                <p className="label-mono text-[9px] text-muted-foreground mb-1">IMPROVED VERSION</p>
                <p className="text-sm text-neutral-200">{productionFeedback.improvedVersion}</p>
              </div>
            )}

            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                disabled={saving}
                onClick={startAnotherAttempt}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 px-3 py-2 text-xs text-neutral-200 hover:bg-white/5 transition disabled:opacity-50"
              >
                <RefreshCw size={13} /> Write another sentence
              </button>
              {renderNextActionButton("sentence_production")}
            </div>
          </div>
        )}
      </div>
    );
  }

  function renderCurrentActivity() {
    if (!active) return null;
    if (detailQuery.isPending) {
      return (
        <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
          <Loader2 size={16} className="animate-spin" /> Loading card details…
        </div>
      );
    }
    if (detailQuery.isError) {
      return (
        <div
          className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-100 space-y-2"
          role="alert"
        >
          <p>
            Could not load this card&apos;s full context, so contextual practice is unavailable
            right now.
          </p>
          <button
            type="button"
            onClick={() => void detailQuery.refetch()}
            disabled={detailQuery.isFetching}
            className="text-xs underline hover:text-white disabled:opacity-50"
          >
            {detailQuery.isFetching ? "Retrying…" : "Try again"}
          </button>
        </div>
      );
    }
    if (active === "recognition") return renderExercise(recognitionExercise, "recognition");
    if (active === "comprehension") return renderExercise(comprehensionExercise, "comprehension");
    if (active === "active_recall") return renderRecall();
    return renderProduction();
  }

  if (typeof document === "undefined") return null;

  const isBusy = saving;
  const nextActivity = assessment.nextAction.activity;
  const recommendedPractice =
    nextActivity === "recognition" ||
    nextActivity === "comprehension" ||
    nextActivity === "active_recall" ||
    nextActivity === "sentence_production"
      ? nextActivity
      : null;

  return createPortal(
    <div
      className="fixed inset-0 z-[100] bg-black/75 backdrop-blur-md flex items-center justify-center p-3 sm:p-4 animate-in fade-in duration-200 motion-reduce:animate-none"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isBusy) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="glass-panel w-full max-w-2xl mx-auto flex flex-col overflow-hidden relative shadow-2xl max-h-[92vh] animate-in zoom-in-95 duration-200 motion-reduce:animate-none"
      >
        <header className="flex items-center justify-between gap-3 p-4 md:p-5 border-b border-[color:var(--color-border)] bg-black/40 backdrop-blur shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 id={titleId} className="text-xl md:text-2xl font-bold text-white truncate">
                {card.word}
              </h2>
              {card.level && (
                <span className="label-mono text-[10px] text-[color:var(--color-gold)] border border-[color:var(--color-gold)]/40 bg-[color:var(--color-gold)]/10 rounded px-1.5 py-0.5 shrink-0">
                  {card.level}
                </span>
              )}
              <MasteryStageBadge assessment={assessment} />
            </div>
            <p className="text-[11px] text-muted-foreground mt-1">
              Mastery practice · adds evidence only, never changes FSRS scheduling
            </p>
          </div>
          <button
            type="button"
            data-autofocus
            onClick={onClose}
            disabled={isBusy}
            aria-label="Close mastery practice"
            className="p-2 text-muted-foreground hover:text-white hover:bg-white/10 rounded-lg transition shrink-0 disabled:opacity-50"
          >
            <X size={18} />
          </button>
        </header>

        <div className="p-4 md:p-5 space-y-4 overflow-y-auto custom-scrollbar">
          <div className="glass-panel-soft rounded-xl p-3 space-y-2">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <MasteryStepBar assessment={assessment} showLabel={false} />
              <span className="label-mono text-[10px] text-muted-foreground">
                {assessment.stageLabel}
              </span>
            </div>
            <p className="text-xs text-neutral-200">
              <span className="font-medium">Next step: </span>
              {assessment.nextAction.label}.{" "}
              <span className="text-muted-foreground">{assessment.nextAction.reason}</span>
            </p>
            {!assessment.isMastered && (
              <p className="text-[11px] text-amber-200/90">{assessment.insufficientMessage}</p>
            )}
          </div>

          <div
            role="group"
            aria-label="Mastery practice activity"
            className="flex gap-1 glass-panel-soft p-1 rounded-lg overflow-x-auto max-w-full"
          >
            {ACTIVITY_META.map((item) => {
              const Icon = item.icon;
              const isActive = active === item.key;
              const isRecommended = recommendedPractice === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  aria-pressed={isActive}
                  disabled={isBusy}
                  onClick={() => chooseActivity(item.key)}
                  className={`px-3 py-2 rounded-md text-xs transition flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50 ${
                    isActive
                      ? "bg-[color:var(--color-crimson)]/40 text-foreground font-medium"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                  title={item.label}
                >
                  <Icon size={13} />
                  {item.shortLabel}
                  {isRecommended && !assessment.isMastered && (
                    <span
                      className="w-1.5 h-1.5 rounded-full bg-[color:var(--color-gold)]"
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
          </div>

          <div className="min-h-[9rem]">
            {active ? (
              renderCurrentActivity()
            ) : (
              <div className="space-y-3 text-sm text-neutral-200">
                <p>
                  {assessment.isMastered
                    ? "All mastery signals are met. FSRS keeps scheduling reviews; extra practice stays available above."
                    : assessment.nextAction.activity === "review"
                      ? assessment.nextAction.reason
                      : "Choose a practice activity above to collect evidence for the next mastery step."}
                </p>
                <p className="text-xs text-muted-foreground">
                  Recognition, comprehension, active recall and sentence production are tracked
                  separately. A flashcard answer alone never marks a word as mastered.
                </p>
              </div>
            )}
          </div>

          {active && detailQuery.isSuccess && !recallChecked && (
            <p className="text-[11px] text-muted-foreground">
              Activity difficulty:{" "}
              {difficultyForActivity(active, active === "active_recall" ? recallDirection : null)}
              /3. Evidence is saved to your mastery record only after you answer or submit.
            </p>
          )}

          {saveError && (
            <div
              role="alert"
              className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2.5 text-xs text-red-100 flex items-start justify-between gap-3"
            >
              <span className="flex items-start gap-2">
                <AlertCircle size={14} className="shrink-0 mt-0.5" />
                {saveError}
              </span>
              {pendingSave && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void retryPendingSave()}
                  className="underline hover:text-white disabled:opacity-50 shrink-0"
                >
                  {saving ? "Saving…" : "Retry"}
                </button>
              )}
            </div>
          )}
          {savedFlash && (
            <p className="text-xs text-emerald-200 flex items-center gap-1.5" role="status">
              <CheckCircle2 size={13} /> Evidence saved — mastery status updated.
            </p>
          )}

          <details className="glass-panel-soft rounded-xl p-3 group">
            <summary className="cursor-pointer text-xs font-medium text-neutral-200 select-none">
              Why this stage? Signals, evidence and mastery criteria
            </summary>
            <div className="mt-3 space-y-3">
              <ul className="space-y-2">
                {assessment.signals.map((signal) => (
                  <li key={signal.id} className="text-xs leading-relaxed">
                    <div className="flex items-center gap-2">
                      <span
                        className={`inline-block w-1.5 h-1.5 rounded-full shrink-0 ${
                          signal.status === "met"
                            ? "bg-emerald-400"
                            : signal.status === "partial"
                              ? "bg-amber-400"
                              : "bg-white/25"
                        }`}
                        aria-hidden="true"
                      />
                      <span className="font-medium text-neutral-200">{signal.label}</span>
                      <span className="label-mono text-[9px] uppercase text-muted-foreground">
                        {signal.status}
                      </span>
                    </div>
                    <p className="pl-3.5 mt-0.5 text-muted-foreground">{signal.detail}</p>
                  </li>
                ))}
              </ul>
              <p className="text-[11px] text-muted-foreground border-t border-white/10 pt-2">
                {assessment.criteriaSummary}
              </p>
              <p className="text-[11px] text-muted-foreground">
                Recall evidence comes from your active-recall tasks and FSRS review history.
                Active-use evidence comes from target vocabulary produced in speaking exercises;
                pronunciation is never validated without audio analysis.
              </p>
            </div>
          </details>
        </div>

        <footer className="p-4 border-t border-[color:var(--color-border)] bg-black/30 backdrop-blur flex items-center justify-between gap-3 shrink-0">
          <p className="text-[11px] text-muted-foreground">
            FSRS reviews remain the only scheduling source.
          </p>
          <button
            type="button"
            onClick={onClose}
            disabled={isBusy}
            className="rounded-lg px-3 py-2 text-xs border border-[color:var(--color-border)] text-muted-foreground hover:text-foreground hover:bg-white/5 transition disabled:opacity-50"
          >
            Close
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

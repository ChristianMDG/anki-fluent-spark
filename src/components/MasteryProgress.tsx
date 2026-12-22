import { Check } from "lucide-react";
import { MASTERY_STEPS, MASTERY_STAGE_SHORT_LABELS, type MasteryAssessment } from "@/lib/mastery";

const STEP_KEYS = MASTERY_STEPS.map((step) => step.key);

function stepState(assessment: MasteryAssessment, key: (typeof STEP_KEYS)[number]) {
  if (assessment.completedSteps.includes(key)) return "done" as const;
  const currentKey =
    assessment.stage === "new"
      ? "recognition"
      : assessment.stage === "mastered"
        ? "mastered"
        : assessment.stage;
  if (key === currentKey) return "current" as const;
  return "pending" as const;
}

/** Compact 5-step progress indicator (recognition → comprehension → recall → production → mastery). */
export function MasteryStepBar({
  assessment,
  showLabel = true,
  className = "",
}: {
  assessment: MasteryAssessment;
  showLabel?: boolean;
  className?: string;
}) {
  const doneCount = STEP_KEYS.filter((key) => assessment.completedSteps.includes(key)).length;
  const label = `Mastery step ${doneCount} of ${STEP_KEYS.length}: ${assessment.stageLabel}${
    assessment.isMastered ? " — mastered" : " — in progress"
  }`;
  return (
    <div
      className={`flex items-center gap-2 min-w-0 ${className}`}
      role="img"
      aria-label={label}
      title={`${assessment.stageLabel} · ${assessment.nextAction.label}`}
    >
      <div className="flex items-center gap-0.5 shrink-0" aria-hidden="true">
        {STEP_KEYS.map((key) => {
          const state = stepState(assessment, key);
          return (
            <span
              key={key}
              className={`h-1.5 w-3 rounded-full transition-colors ${
                state === "done"
                  ? "bg-emerald-400"
                  : state === "current"
                    ? "bg-amber-400"
                    : "bg-white/15"
              }`}
            />
          );
        })}
      </div>
      {showLabel && (
        <span className="label-mono text-[9px] tracking-[0.12em] text-muted-foreground truncate">
          {MASTERY_STAGE_SHORT_LABELS[assessment.stage]}
          {!assessment.isMastered && (
            <span className="text-muted-foreground/60"> · {doneCount}/5</span>
          )}
        </span>
      )}
    </div>
  );
}

/** Small stage pill used in cards and modal headers (never claims mastery early). */
export function MasteryStageBadge({
  assessment,
  className = "",
}: {
  assessment: MasteryAssessment;
  className?: string;
}) {
  const tone = assessment.isMastered
    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
    : assessment.stage === "production"
      ? "border-[color:var(--color-gold)]/40 bg-[color:var(--color-gold)]/10 text-[color:var(--color-gold)]"
      : assessment.stage === "new"
        ? "border-sky-500/30 bg-sky-500/10 text-sky-200"
        : "border-amber-500/35 bg-amber-500/10 text-amber-200";
  return (
    <span
      className={`label-mono text-[9px] tracking-[0.13em] uppercase rounded px-1.5 py-0.5 border inline-flex items-center gap-1 whitespace-nowrap ${tone} ${className}`}
      title={`Mastery stage: ${assessment.stageLabel}. ${assessment.nextAction.reason}`}
    >
      {assessment.isMastered && <Check size={10} aria-hidden="true" />}
      {MASTERY_STAGE_SHORT_LABELS[assessment.stage]}
    </span>
  );
}

import { memo, useEffect, useState } from "react";
import {
  Book,
  Check,
  Trash2,
  Volume2,
  AlertTriangle,
  Fingerprint,
  Bookmark,
  BookmarkCheck,
  RotateCcw,
  Eye,
  Flag,
  Loader2,
  Pencil,
  Play,
  Clock,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { grammarToHtml, examplesToHtml, clozeToHtml, safeBasicHtml } from "@/lib/parse-card";
import {
  fetchCardDetail,
  setCardExported,
  setCardNeedsReview,
  startCardLearning,
} from "@/lib/queries";
import {
  invalidateCardAggregates,
  invalidateExportBadges,
  invalidateReviewBadges,
  patchLibraryCardCache,
} from "@/lib/card-cache";
import {
  getCardLibraryStatus,
  getNextReviewLabel,
  isCardDue,
  startLearningPatch,
  type CardLifecycleStatus,
} from "@/lib/library";
import type { MasteryAssessment } from "@/lib/mastery";
import { MasteryStageBadge, MasteryStepBar } from "./MasteryProgress";
import { speakEnglish } from "@/lib/speech";
import { FullLessonModal } from "./FullLessonModal";
import { EditCardDialog } from "./EditCardDialog";
import { confirmDialog } from "@/components/ConfirmDialog";

export type CardSourceType =
  "manual" | "shadowing" | "reading" | "pronunciation" | "grammar" | "recommendation";

export interface CardRow {
  id: string;
  word: string;
  ipa: string | null;
  pos: string | null;
  level: string | null;
  definition: string | null;
  french: string | null;
  // Heavy fields: omitted on the light Library list, fetched lazily on flip.
  grammar?: string | null;
  examples?: string | null;
  cloze?: string | null;
  speaking_q1?: string | null;
  speaking_a1?: string | null;
  speaking_q2?: string | null;
  speaking_a2?: string | null;
  exported: boolean;
  needs_review: boolean;
  ease_factor?: number;
  interval_days?: number;
  repetitions?: number;
  due_at?: string;
  created_at?: string;
  last_reviewed_at?: string | null;
  last_grammar_drill_at?: string | null;
  card_state?: "new" | "learning" | "review" | "relearning";
  learning_step?: number;
  fsrs_stability?: number | null;
  fsrs_difficulty?: number | null;
  fsrs_state?: "new" | "learning" | "review" | "relearning" | null;
  fsrs_step?: number | null;
  fsrs_last_review?: string | null;
  source_type?: CardSourceType | null;
  source_ref?: string | null;
  source_context?: string | null;
}

interface VocabCardProps {
  card: CardRow;
  compact?: boolean;
  layout?: "grid" | "sidebar";
  showFullDetails?: boolean;
  /** Controlled flip state (used by Review to gate grading on active recall). */
  flipped?: boolean;
  onFlippedChange?: (flipped: boolean) => void;
  /** Called once the user has confirmed deletion; errors are reported by the caller. */
  onDelete?: (card: CardRow) => void | Promise<void>;
  /** Multi-signal mastery assessment (Library only; Review keeps FSRS labels). */
  assessment?: MasteryAssessment | null;
  /** Opens the Library mastery practice modal for this card. */
  onPractice?: (card: CardRow) => void;
}

function VocabCardComponent({
  card,
  compact = false,
  layout = "grid",
  flipped: controlledFlipped,
  onFlippedChange,
  onDelete,
  assessment,
  onPractice,
}: VocabCardProps) {
  const [openLesson, setOpenLesson] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [exported, setExported] = useState(card.exported);
  // Anki-style front/back: compact cards (grid/library view) start on the
  // Front (word only, for recall practice) and flip to reveal the Back.
  // Non-compact cards (a focused single-card view) start already flipped,
  // matching the previous "always expanded" behavior in that context.
  const isFlipControlled = controlledFlipped !== undefined;
  const [internalFlipped, setInternalFlipped] = useState(!compact);
  const flipped = isFlipControlled ? controlledFlipped : internalFlipped;
  function setFlipped(next: boolean) {
    if (!isFlipControlled) setInternalFlipped(next);
    onFlippedChange?.(next);
  }
  const [needsReview, setNeedsReview] = useState(card.needs_review);
  const [overrides, setOverrides] = useState<Partial<CardRow>>({});
  const [deleting, setDeleting] = useState(false);
  const qc = useQueryClient();

  // Light Library rows omit the heavy fields; fetch them on first flip and let
  // React Query cache the detail for subsequent flips / visits.
  const hasHeavyFields =
    card.grammar !== undefined ||
    card.examples !== undefined ||
    card.cloze !== undefined ||
    card.speaking_q1 !== undefined;
  const detailQuery = useQuery({
    queryKey: ["card-detail", card.id],
    queryFn: () => fetchCardDetail(card.id),
    enabled: flipped && !hasHeavyFields,
    staleTime: 5 * 60_000,
  });
  const detailCard: CardRow = {
    ...card,
    ...(detailQuery.data ?? {}),
    ...overrides,
  };
  const displayWord = detailCard.word;
  const displayLevel = detailCard.level;
  const displayIpa = detailCard.ipa;
  const displayPos = detailCard.pos;
  const lifecycleStatus = getCardLibraryStatus(detailCard, assessment ?? undefined);
  const nextReviewLabel = getNextReviewLabel(detailCard);
  const dueNow = isCardDue(detailCard);

  // Reset view-only state when a virtualised slot is reused for another card.
  useEffect(() => {
    setOverrides({});
    setEditOpen(false);
    setOpenLesson(false);
    if (!isFlipControlled) setInternalFlipped(!compact);
    // Only reset when the card identity or compact mode changes; controlled
    // flip state belongs to the parent (Review) in that case.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card.id, compact]);

  // Bulk actions (export all, review-mode flags, starting learning) update the
  // row and patch/invalidate the caches. Keep the local optimistic state in
  // sync with the refreshed row, otherwise the card keeps showing a stale flag.
  useEffect(() => {
    setExported(card.exported);
  }, [card.exported]);
  useEffect(() => {
    setNeedsReview(card.needs_review);
  }, [card.needs_review]);

  const exportMutation = useMutation({
    mutationFn: (next: boolean) => setCardExported(card.id, next),
    onMutate: (next) => {
      setExported(next);
      patchLibraryCardCache(qc, card.id, { exported: next });
      return { previous: !next };
    },
    onError: (err, _next, context) => {
      if (context) {
        setExported(context.previous);
        patchLibraryCardCache(qc, card.id, { exported: context.previous });
      }
      toast.error(err instanceof Error ? err.message : "Could not update the export queue.");
    },
    onSuccess: (_data, next) => {
      invalidateExportBadges(qc);
      toast.success(next ? "Removed from export queue" : "Added to export queue");
    },
  });

  const reviewMutation = useMutation({
    mutationFn: (next: boolean) => setCardNeedsReview(card.id, next),
    onMutate: (next) => {
      setNeedsReview(next);
      patchLibraryCardCache(qc, card.id, { needs_review: next });
      return { previous: !next };
    },
    onError: (err, _next, context) => {
      if (context) {
        setNeedsReview(context.previous);
        patchLibraryCardCache(qc, card.id, { needs_review: context.previous });
      }
      toast.error(err instanceof Error ? err.message : "Could not update the review flag.");
    },
    onSuccess: (_data, next) => {
      invalidateReviewBadges(qc);
      toast.success(next ? "Flagged for review" : "Marked as reviewed");
    },
  });

  const startMutation = useMutation({
    mutationFn: () => startCardLearning(card.id),
    onMutate: () => {
      const previous = {
        card_state: card.card_state,
        learning_step: card.learning_step,
        due_at: card.due_at,
      };
      patchLibraryCardCache(qc, card.id, startLearningPatch());
      return { previous };
    },
    onError: (err, _vars, context) => {
      if (context) {
        patchLibraryCardCache(qc, card.id, context.previous);
      }
      toast.error(err instanceof Error ? err.message : "Could not start learning.");
    },
    onSuccess: () => {
      invalidateCardAggregates(qc);
      toast.success("Learning started — card added to your review queue");
    },
  });

  function toggleExport() {
    if (exportMutation.isPending) return;
    exportMutation.mutate(!exported);
  }

  function toggleNeedsReview() {
    if (reviewMutation.isPending) return;
    reviewMutation.mutate(!needsReview);
  }

  function startLearning() {
    if (startMutation.isPending) return;
    startMutation.mutate();
  }

  async function handleConfirmDelete() {
    if (!onDelete || deleting) return;
    const ok = await confirmDialog({
      title: "Delete this card?",
      description: `"${displayWord}" and its full lesson will be permanently removed from your library.`,
      confirmLabel: "Delete card",
    });
    if (!ok) return;
    setDeleting(true);
    try {
      await onDelete(card);
    } catch {
      // The caller reports the failure (toast) and leaves the card in place.
    } finally {
      setDeleting(false);
    }
  }

  const dossierNumber = card.id.replace(/-/g, "").slice(0, 6).toUpperCase();
  const cardSize =
    layout === "sidebar"
      ? "w-full min-h-0 max-h-none h-[clamp(580px,145cqi,680px)]"
      : "w-full min-h-[520px] max-h-[600px] h-full";

  const STATUS_BADGES: Record<CardLifecycleStatus, { label: string; className: string }> = {
    new: {
      label: "NEW",
      className: "text-sky-300 border-sky-500/30 bg-sky-500/10",
    },
    learning: {
      label: "LEARNING",
      className: "text-amber-300 border-amber-500/30 bg-amber-500/10",
    },
    review: {
      label: "REVIEW",
      className: dueNow
        ? "text-red-300 border-red-500/40 bg-red-500/10"
        : "text-[color:var(--color-gold)] border-[color:var(--color-gold)]/35 bg-[color:var(--color-gold)]/10",
    },
    mastered: {
      label: "MASTERED",
      className: "text-emerald-300 border-emerald-500/30 bg-emerald-500/10",
    },
  };
  const badgeMeta = STATUS_BADGES[lifecycleStatus];
  const statusBadge = (
    <span
      className={`label-mono text-[9px] tracking-[0.15em] rounded px-1.5 py-0.5 border flex items-center gap-1 whitespace-nowrap ${badgeMeta.className}`}
      title={`Learning status: ${badgeMeta.label.toLowerCase()} · ${nextReviewLabel}`}
    >
      {lifecycleStatus === "review" && dueNow && (
        <AlertTriangle size={10} className="shrink-0" aria-hidden="true" />
      )}
      {badgeMeta.label}
    </span>
  );
  const nextReviewText =
    nextReviewLabel === "Due now" ? "Due now" : `Next review ${nextReviewLabel}`;
  const reviewsCount = detailCard.repetitions ?? 0;

  return (
    <>
      {/* Flip container: perspective on the wrapper, rotateY on the inner
          card, backface-visibility:hidden on each face. Only the active
          face is interactive/visible; the other is rotated away, hidden from
          assistive tech and made inert so it cannot receive keyboard focus.
          Falls back to an instant swap (no 3D animation) for
          prefers-reduced-motion via the motion-reduce: variants. */}
      <div className={`relative ${cardSize} [perspective:1600px]`}>
        <div
          className={`relative w-full h-full transition-transform duration-500 ease-out [transform-style:preserve-3d] motion-reduce:transition-none motion-reduce:duration-0 ${
            flipped ? "[transform:rotateY(180deg)]" : ""
          }`}
        >
          {/* ---------------- FRONT ---------------- */}
          <article
            aria-hidden={flipped}
            inert={flipped}
            className={`absolute inset-0 flex flex-col glass-panel p-5 group overflow-hidden [backface-visibility:hidden] ${
              flipped ? "pointer-events-none" : "pointer-events-auto"
            } ${
              needsReview ? "!border-amber-500/50 shadow-[0_0_0_1px_rgba(245,158,11,0.15)]" : ""
            }`}
          >
            <div className="pointer-events-none absolute inset-x-0 h-[1px] bg-[var(--color-crimson)]/25 opacity-0 group-hover:opacity-100 group-hover:animate-[scanline_2.4s_infinite_linear] z-0" />

            <div className="flex items-center justify-between h-5 mb-4 shrink-0 relative z-[1]">
              <div className="flex items-center gap-1.5 text-muted-foreground/60">
                <Fingerprint size={11} className="shrink-0" />
                <span className="label-mono text-[9px] tracking-[0.2em] whitespace-nowrap">
                  FILE #{dossierNumber}
                </span>
              </div>
              <div className="h-5 flex items-center">{statusBadge}</div>
            </div>

            <button
              type="button"
              onClick={() => setFlipped(true)}
              className="flex-1 flex flex-col items-center justify-center gap-4 min-h-0 relative z-[1] text-center"
              aria-label={`Reveal the answer for ${displayWord}`}
            >
              {displayLevel && (
                <div
                  className="w-9 h-9 flex items-center justify-center bg-gradient-to-br from-[color:var(--color-gold)]/25 to-[color:var(--color-gold)]/5 border border-[color:var(--color-gold)]/50 text-[color:var(--color-gold)] label-mono text-[10px] font-bold shadow-[0_0_10px_rgba(212,175,55,0.15)]"
                  style={{
                    clipPath: "polygon(25% 0%, 75% 0%, 100% 50%, 75% 100%, 25% 100%, 0% 50%)",
                  }}
                  title={`Level ${displayLevel}`}
                >
                  {displayLevel}
                </div>
              )}

              <div className="min-w-0 max-w-full">
                <h2 className="text-2xl md:text-3xl font-bold text-white break-words">
                  {displayWord}
                </h2>
                <div className="flex items-center justify-center gap-2 text-xs text-muted-foreground mt-2">
                  {displayIpa && <span className="font-mono">{displayIpa}</span>}
                  {displayPos && <span>· {displayPos}</span>}
                </div>
                {assessment && (
                  <MasteryStepBar assessment={assessment} className="justify-center mt-2" />
                )}
              </div>

              {lifecycleStatus !== "new" && (
                <span
                  className={`label-mono text-[10px] tracking-[0.15em] flex items-center gap-1.5 ${
                    dueNow ? "text-amber-300" : "text-muted-foreground/70"
                  }`}
                >
                  <Clock size={11} /> {nextReviewText}
                </span>
              )}

              <span className="label-mono text-[10px] tracking-[0.2em] text-muted-foreground/50 flex items-center gap-1.5 mt-2">
                <Eye size={12} /> Tap to reveal
              </span>
            </button>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                speakEnglish(displayWord);
              }}
              title="Pronounce"
              aria-label={`Pronounce ${displayWord}`}
              className="absolute top-12 right-5 p-1.5 rounded-md text-muted-foreground hover:text-[color:var(--color-gold)] hover:bg-white/5 transition z-[2]"
            >
              <Volume2 size={14} />
            </button>

            {lifecycleStatus === "new" && (
              <div className="relative z-[2] pt-3 shrink-0">
                <button
                  type="button"
                  onClick={startLearning}
                  disabled={startMutation.isPending}
                  aria-label={`Start learning ${displayWord}`}
                  className="w-full rounded-lg border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-200 text-xs font-medium py-2 flex items-center justify-center gap-2 transition disabled:opacity-50"
                >
                  {startMutation.isPending ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : (
                    <Play size={12} />
                  )}
                  {startMutation.isPending ? "Starting…" : "Start learning"}
                </button>
              </div>
            )}

            {assessment && onPractice && (
              <div className="relative z-[2] pt-2 shrink-0">
                <button
                  type="button"
                  onClick={() => onPractice(detailCard)}
                  aria-label={`Practice mastery for ${displayWord}: ${assessment.nextAction.label}`}
                  className="w-full rounded-lg border border-[color:var(--color-gold)]/40 bg-[color:var(--color-gold)]/10 hover:bg-[color:var(--color-gold)]/20 text-[color:var(--color-gold)] text-xs font-medium py-2 flex items-center justify-center gap-2 transition"
                >
                  <Sparkles size={12} />
                  <span className="truncate">Practice · {assessment.nextAction.label}</span>
                </button>
              </div>
            )}
          </article>

          {/* ---------------- BACK ---------------- */}
          <article
            aria-hidden={!flipped}
            inert={!flipped}
            className={`absolute inset-0 flex flex-col glass-panel p-5 group overflow-hidden [backface-visibility:hidden] [transform:rotateY(180deg)] ${
              flipped ? "pointer-events-auto" : "pointer-events-none"
            } ${
              needsReview ? "!border-amber-500/50 shadow-[0_0_0_1px_rgba(245,158,11,0.15)]" : ""
            }`}
          >
            <div className="flex items-center justify-between gap-3 shrink-0 relative z-[1] mb-3">
              <div className="min-w-0 flex items-center gap-2">
                <h3 className="text-lg font-bold text-white truncate" title={displayWord}>
                  {displayWord}
                </h3>
                {displayLevel && (
                  <span className="label-mono text-[9px] text-[color:var(--color-gold)] border border-[color:var(--color-gold)]/40 rounded px-1.5 py-0.5 shrink-0">
                    {displayLevel}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => speakEnglish(displayWord)}
                  title="Pronounce"
                  aria-label={`Pronounce ${displayWord}`}
                  className="p-1.5 rounded-md text-muted-foreground hover:text-[color:var(--color-gold)] hover:bg-white/5 transition shrink-0"
                >
                  <Volume2 size={14} />
                </button>
              </div>
              <button
                type="button"
                onClick={() => setFlipped(false)}
                title="Back to word"
                aria-label={`Hide answer and show ${displayWord}`}
                className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-white/5 transition shrink-0 flex items-center gap-1"
              >
                <RotateCcw size={13} />
                <span className="label-mono text-[9px]">FRONT</span>
              </button>
            </div>

            <div className="flex items-center justify-between gap-2 pb-2.5 mb-2.5 border-b border-white/5 shrink-0 relative z-[1]">
              <div className="flex items-center gap-2 min-w-0">
                {statusBadge}
                {lifecycleStatus === "new" ? (
                  <span className="text-[10px] text-muted-foreground">Not started</span>
                ) : (
                  <span
                    className={`text-[10px] flex items-center gap-1 ${
                      dueNow ? "text-amber-300" : "text-muted-foreground"
                    }`}
                  >
                    <Clock size={10} /> {nextReviewText}
                  </span>
                )}
              </div>
              {lifecycleStatus === "new" ? (
                <button
                  type="button"
                  onClick={startLearning}
                  disabled={startMutation.isPending}
                  aria-label={`Start learning ${displayWord}`}
                  className="shrink-0 rounded-md border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-200 text-[10px] font-medium px-2 py-1 flex items-center gap-1.5 transition disabled:opacity-50"
                >
                  {startMutation.isPending ? (
                    <Loader2 size={11} className="animate-spin" />
                  ) : (
                    <Play size={10} />
                  )}
                  {startMutation.isPending ? "Starting…" : "Start learning"}
                </button>
              ) : (
                reviewsCount > 0 && (
                  <span className="label-mono text-[9px] text-muted-foreground/60 shrink-0">
                    {reviewsCount} review{reviewsCount === 1 ? "" : "s"}
                  </span>
                )
              )}
            </div>

            <div className="flex-1 flex flex-col justify-start min-h-0 relative z-[1]">
              {/* Scroll affordance: faint fade at the bottom of the scroll area */}
              <div className="pointer-events-none absolute inset-x-0 bottom-0 h-6 bg-gradient-to-t from-[color:var(--background)]/80 to-transparent z-[2]" />
              <div
                className={`space-y-4 overflow-y-auto pr-1 min-h-0 ${
                  layout === "sidebar" ? "max-h-[440px]" : "flex-1"
                } custom-scrollbar`}
              >
                {assessment && (
                  <section className="rounded-lg border border-white/10 bg-white/[0.03] p-2.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <MasteryStageBadge assessment={assessment} />
                      <MasteryStepBar assessment={assessment} showLabel={false} />
                    </div>
                    <p className="text-[11px] text-muted-foreground leading-snug">
                      Next: {assessment.nextAction.label}
                    </p>
                    {onPractice && (
                      <button
                        type="button"
                        onClick={() => onPractice(detailCard)}
                        className="w-full rounded-md border border-[color:var(--color-gold)]/40 bg-[color:var(--color-gold)]/10 hover:bg-[color:var(--color-gold)]/20 text-[color:var(--color-gold)] text-[11px] font-medium py-1.5 flex items-center justify-center gap-1.5 transition"
                      >
                        <Sparkles size={11} /> Practice {assessment.stageLabel.toLowerCase()}
                      </button>
                    )}
                  </section>
                )}

                {detailCard.definition && (
                  <section className="pl-3 border-l-2 border-[color:var(--color-crimson)]/40 break-words">
                    <p className="label-mono mb-0.5 text-[9px] tracking-[0.15em] text-muted-foreground/60 select-none">
                      DEFINITION
                    </p>
                    <p className="leading-relaxed text-sm text-neutral-200">
                      {detailCard.definition}
                    </p>
                  </section>
                )}

                {detailCard.french && (
                  <section className="pl-3 border-l-2 border-[color:var(--color-gold)]/40 break-words">
                    <p className="label-mono mb-0.5 text-[9px] tracking-[0.15em] text-muted-foreground/60 select-none">
                      FRANÇAIS
                    </p>
                    <p
                      className="text-[color:var(--color-gold)] text-sm"
                      dangerouslySetInnerHTML={{ __html: safeBasicHtml(detailCard.french) }}
                    />
                  </section>
                )}

                {detailCard.source_context && (
                  <p className="pl-3 text-[11px] leading-snug text-muted-foreground italic break-words">
                    Seen in: {detailCard.source_context}
                  </p>
                )}

                {detailCard.examples && (
                  <section className="pl-3 border-l-2 border-white/10 break-words">
                    <p className="label-mono mb-0.5 text-[9px] tracking-[0.15em] text-muted-foreground/60 select-none">
                      EXAMPLES
                    </p>
                    <div
                      className="text-sm text-neutral-300 leading-relaxed"
                      dangerouslySetInnerHTML={{ __html: examplesToHtml(detailCard.examples) }}
                    />
                  </section>
                )}

                {detailCard.grammar && (
                  <section className="pl-3 border-l-2 border-white/10 break-words">
                    <p className="label-mono mb-0.5 text-[9px] tracking-[0.15em] text-muted-foreground/60 select-none">
                      GRAMMAR
                    </p>
                    <div
                      className="text-sm text-neutral-300"
                      dangerouslySetInnerHTML={{ __html: grammarToHtml(detailCard.grammar) }}
                    />
                  </section>
                )}

                {(detailCard.speaking_q1 || detailCard.speaking_q2) && (
                  <section className="pl-3 border-l-2 border-[color:var(--color-gold)]/40 break-words">
                    <p className="label-mono mb-1 text-[9px] tracking-[0.15em] text-muted-foreground/60 select-none">
                      SPEAKING PRACTICE
                    </p>
                    <div className="space-y-2.5">
                      {detailCard.speaking_q1 && (
                        <div>
                          <p className="text-sm text-neutral-200 font-medium">
                            {detailCard.speaking_q1}
                          </p>
                          {detailCard.speaking_a1 && (
                            <p className="text-[13px] text-neutral-400 leading-relaxed mt-0.5">
                              {detailCard.speaking_a1}
                            </p>
                          )}
                        </div>
                      )}
                      {detailCard.speaking_q2 && (
                        <div>
                          <p className="text-sm text-neutral-200 font-medium">
                            {detailCard.speaking_q2}
                          </p>
                          {detailCard.speaking_a2 && (
                            <p className="text-[13px] text-neutral-400 leading-relaxed mt-0.5">
                              {detailCard.speaking_a2}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  </section>
                )}

                {detailCard.cloze && (
                  <section className="pt-4 mt-1 border-t border-white/10 break-words">
                    <div className="pl-3 border-l-2 border-[color:var(--color-crimson)]/40">
                      <p className="label-mono mb-0.5 text-[9px] tracking-[0.15em] text-muted-foreground/60 select-none flex items-center gap-1.5">
                        CLOZE{" "}
                        <span className="text-[8px] text-muted-foreground/40 tracking-[0.1em]">
                          · SELF-TEST
                        </span>
                      </p>
                      <div
                        className="text-sm text-neutral-300"
                        dangerouslySetInnerHTML={{ __html: clozeToHtml(detailCard.cloze) }}
                      />
                    </div>
                  </section>
                )}

                {flipped && !hasHeavyFields && detailQuery.isLoading && (
                  <p className="text-xs text-muted-foreground flex items-center gap-2 pl-3">
                    <Loader2 size={12} className="animate-spin" /> Loading card details…
                  </p>
                )}

                {flipped && !hasHeavyFields && detailQuery.isError && (
                  <div className="pl-3 text-xs text-amber-200 space-y-1.5" role="alert">
                    <p>Could not load this card&apos;s details.</p>
                    <button
                      type="button"
                      onClick={() => void detailQuery.refetch()}
                      disabled={detailQuery.isFetching}
                      className="underline hover:text-white disabled:opacity-50"
                    >
                      {detailQuery.isFetching ? "Retrying…" : "Try again"}
                    </button>
                  </div>
                )}
              </div>
            </div>

            <div className="mt-auto pt-3 shrink-0 relative z-[1] border-t border-white/5">
              <div className="flex items-center justify-between h-8 min-h-[32px] max-h-[32px]">
                <button
                  type="button"
                  onClick={() => setOpenLesson(true)}
                  className="h-full bg-[var(--color-crimson)]/10 hover:bg-[var(--color-crimson)]/20 border border-[var(--color-crimson)]/30 text-white font-medium rounded-md px-3 text-xs flex items-center gap-1.5 transition shrink-0"
                >
                  <Book size={13} />
                  <span>Full lesson</span>
                </button>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setEditOpen(true)}
                    title="Edit card"
                    aria-label={`Edit ${displayWord}`}
                    className="p-1.5 h-8 w-8 rounded-md flex items-center justify-center border border-white/5 text-muted-foreground hover:text-white hover:bg-white/5 transition"
                  >
                    <Pencil size={14} />
                  </button>

                  <button
                    type="button"
                    onClick={toggleExport}
                    disabled={exportMutation.isPending}
                    title={!exported ? "Remove from export queue" : "Add to export queue"}
                    aria-label={
                      !exported
                        ? `Remove ${displayWord} from the export queue`
                        : `Add ${displayWord} to the export queue`
                    }
                    aria-pressed={!exported}
                    className={`p-1.5 h-8 w-8 rounded-md flex items-center justify-center border transition disabled:opacity-50 ${
                      !exported
                        ? "border-[color:var(--color-gold)]/40 text-[color:var(--color-gold)] bg-[color:var(--color-gold)]/10"
                        : "border-white/5 text-muted-foreground hover:text-white hover:bg-white/5"
                    }`}
                  >
                    {!exported ? <BookmarkCheck size={14} /> : <Bookmark size={14} />}
                  </button>

                  <button
                    type="button"
                    onClick={toggleNeedsReview}
                    disabled={reviewMutation.isPending}
                    title={needsReview ? "Mark as reviewed" : "Flag for review"}
                    aria-label={
                      needsReview
                        ? `Mark ${displayWord} as reviewed`
                        : `Flag ${displayWord} for review`
                    }
                    aria-pressed={needsReview}
                    className={`p-1.5 h-8 w-8 rounded-md flex items-center justify-center border transition disabled:opacity-50 ${
                      needsReview
                        ? "border-amber-500/40 text-amber-400 bg-amber-500/10 hover:bg-amber-500/20"
                        : "border-white/5 text-muted-foreground hover:text-amber-400 hover:border-amber-500/30 hover:bg-amber-500/5"
                    }`}
                  >
                    {needsReview ? <Check size={14} /> : <Flag size={14} />}
                  </button>

                  {onDelete && (
                    <button
                      type="button"
                      onClick={handleConfirmDelete}
                      disabled={deleting}
                      title="Delete card"
                      aria-label={`Delete ${displayWord}`}
                      className="p-1.5 h-8 w-8 rounded-md flex items-center justify-center text-neutral-500 hover:text-red-400 hover:bg-red-500/10 border border-transparent hover:border-red-500/10 transition disabled:opacity-50"
                    >
                      {deleting ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <Trash2 size={14} />
                      )}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </article>
        </div>
      </div>

      {openLesson && (
        <FullLessonModal
          cardId={card.id}
          word={displayWord}
          ipa={displayIpa ?? ""}
          level={displayLevel ?? ""}
          initialNeedsReview={needsReview}
          onReviewChange={setNeedsReview}
          onClose={() => setOpenLesson(false)}
        />
      )}

      {editOpen && (
        <EditCardDialog
          card={detailCard}
          onClose={() => setEditOpen(false)}
          onSaved={(patch) => {
            setOverrides((prev) => ({ ...prev, ...patch }));
          }}
        />
      )}
    </>
  );
}

/** Memoised so virtual-grid scroll ticks and parent re-renders skip unchanged cards. */
export const VocabCard = memo(VocabCardComponent);

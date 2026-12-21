import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Loader2, Plus, Sparkles } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { VocabPreviewModal } from "@/components/VocabPreviewModal";
import { FullLessonModal } from "@/components/FullLessonModal";
import type { CardRow, CardSourceType } from "@/components/VocabCard";
import { generateVocabCard } from "@/lib/vocab.functions";
import { supabase } from "@/integrations/supabase/client";
import { useVideoPlayer } from "@/lib/video-player-context";
import { useQuickAdd } from "@/lib/quick-add-context";
import { toLibraryListRow } from "@/lib/queries";

interface LessonTarget {
  cardId: string;
  word: string;
  ipa: string;
  level: string;
}

interface SourceInfo {
  type: CardSourceType;
  ref: string | null;
  label: string | null;
}

export function QuickAddHost() {
  const { open, setOpen, readingSource } = useQuickAdd();
  const { video } = useVideoPlayer();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const qc = useQueryClient();
  const genFn = useServerFn(generateVocabCard);

  const [word, setWord] = useState("");
  const [context, setContext] = useState("");
  const [existingCard, setExistingCard] = useState<CardRow | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [previewCard, setPreviewCard] = useState<CardRow | null>(null);
  const [lessonTarget, setLessonTarget] = useState<LessonTarget | null>(null);

  const source = useMemo<SourceInfo>(() => {
    if (pathname.startsWith("/shadowing") && video) {
      return {
        type: "shadowing",
        ref: video.title || "Shadowing video",
        label: `Shadowing · ${video.title || "Untitled video"}`,
      };
    }
    if (pathname.startsWith("/reading") && readingSource) {
      return {
        type: "reading",
        ref: readingSource.title,
        label: `Reading · ${readingSource.title}`,
      };
    }
    return { type: "manual", ref: null, label: null };
  }, [pathname, video, readingSource]);

  useEffect(() => {
    if (!open) return;
    setWord("");
    setContext("");
    setExistingCard(null);
    setSubmitting(false);
  }, [open]);

  function openCardPreview(card: CardRow) {
    setOpen(false);
    setPreviewCard(card);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const cleanWord = word.trim();
    if (!cleanWord || submitting) return;
    const normalized = cleanWord.toLowerCase();
    setSubmitting(true);
    setExistingCard(null);
    try {
      // Duplicate check before calling the AI: case-insensitive exact match on
      // the normalized word (trim + lowercase).
      const escaped = normalized.replace(/[\\%_]/g, "\\$&");
      const { data: matches, error: lookupError } = await supabase
        .from("cards")
        .select("*")
        .ilike("word", escaped)
        .limit(10);
      if (lookupError) throw lookupError;
      const existing = ((matches ?? []) as CardRow[]).find(
        (c) => c.word.trim().toLowerCase() === normalized,
      );
      if (existing) {
        setExistingCard(existing);
        return;
      }

      const card = (await genFn({
        data: {
          word: cleanWord,
          sourceType: source.type,
          sourceRef: source.ref ?? undefined,
          sourceContext: context.trim() || undefined,
        },
      })) as CardRow;

      // Optimistically prepend to the Library list cache so the new word shows
      // immediately in the newest-first list, then refresh the derived queries.
      qc.setQueryData<CardRow[]>(["cards", "list"], (old) => {
        if (!old) return old;
        return [toLibraryListRow(card), ...old.filter((c) => c.id !== card.id)];
      });
      qc.invalidateQueries({ queryKey: ["cards"] });
      qc.invalidateQueries({ queryKey: ["stats"] });
      qc.invalidateQueries({ queryKey: ["daily_count"] });
      qc.invalidateQueries({ queryKey: ["module-status"] });

      setOpen(false);
      setWord("");
      setContext("");
      toast.success(`Card for "${card.word}" ready`, {
        action: {
          label: "Open card",
          onClick: () => openCardPreview(card),
        },
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not generate card");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="glass-panel bg-[#0d0605]/95 border-[color:var(--color-border)]/50 max-w-md p-0 overflow-hidden gap-0">
          <DialogHeader className="p-4 pb-3 border-b border-[color:var(--color-border)]/40 text-left">
            <DialogTitle className="font-audiowide text-sm uppercase tracking-wider text-white flex items-center gap-2">
              <Plus size={15} className="text-[var(--color-crimson)]" /> Quick add word
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              {source.label
                ? `Source prefilled from ${source.label}.`
                : "Generate a full 13-field flashcard in one step."}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSubmit} className="p-4 space-y-3">
            {source.label && (
              <p className="text-[11px] text-[var(--color-gold)]/90 truncate">
                Seen in: {source.label}
              </p>
            )}

            <div className="space-y-1.5">
              <label htmlFor="quick-add-word" className="label-mono text-[10px] text-muted-foreground">
                Word or expression
              </label>
              <input
                id="quick-add-word"
                value={word}
                onChange={(e) => {
                  setWord(e.target.value);
                  if (existingCard) setExistingCard(null);
                }}
                placeholder="e.g. serendipity"
                autoComplete="off"
                autoFocus
                required
                maxLength={200}
                className="w-full glass-panel-soft px-3 py-2.5 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-[color:var(--color-crimson-glow)]"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="quick-add-context" className="label-mono text-[10px] text-muted-foreground">
                Where did you see it? <span className="opacity-60">(optional sentence)</span>
              </label>
              <textarea
                id="quick-add-context"
                value={context}
                onChange={(e) => setContext(e.target.value)}
                placeholder="Paste the sentence where you found it…"
                rows={2}
                maxLength={1000}
                className="w-full glass-panel-soft px-3 py-2 rounded-lg text-sm resize-none focus:outline-none focus:ring-2 focus:ring-[color:var(--color-crimson-glow)]"
              />
            </div>

            {existingCard && (
              <div className="glass-panel-soft rounded-lg p-3 space-y-2 border border-amber-500/30">
                <p className="text-xs text-amber-200">
                  “{existingCard.word}” is already in your library — generation skipped.
                </p>
                <button
                  type="button"
                  onClick={() => openCardPreview(existingCard)}
                  className="btn-crimson rounded-lg px-3 py-1.5 text-xs font-semibold"
                >
                  Open existing card
                </button>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-lg px-3 py-2 text-xs border border-[color:var(--color-border)] text-muted-foreground hover:text-foreground hover:bg-white/5 transition"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!word.trim() || submitting}
                className="btn-crimson rounded-lg px-4 py-2 text-xs font-semibold flex items-center gap-2 disabled:opacity-50"
              >
                {submitting ? (
                  <>
                    <Loader2 size={13} className="animate-spin" /> Checking…
                  </>
                ) : (
                  <>
                    <Sparkles size={13} /> Generate card
                  </>
                )}
              </button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {previewCard && (
        <VocabPreviewModal
          word={previewCard.word}
          card={previewCard}
          onOpenFullLesson={() => {
            setLessonTarget({
              cardId: previewCard.id,
              word: previewCard.word,
              ipa: previewCard.ipa ?? "",
              level: previewCard.level ?? "",
            });
            setPreviewCard(null);
          }}
          onClose={() => setPreviewCard(null)}
        />
      )}

      {lessonTarget && (
        <FullLessonModal
          cardId={lessonTarget.cardId}
          word={lessonTarget.word}
          ipa={lessonTarget.ipa}
          level={lessonTarget.level}
          onClose={() => setLessonTarget(null)}
        />
      )}
    </>
  );
}

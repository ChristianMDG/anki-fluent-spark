import { useId, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { CardRow } from "@/components/VocabCard";
import {
  cardEditSchema,
  CEFR_LEVELS,
  fieldErrorsFrom,
  toCardContentPatch,
  toCardEditValues,
  type CardContentPatch,
  type CardEditValues,
} from "@/lib/library";
import { updateCardContent } from "@/lib/queries";
import { patchLibraryCardCache } from "@/lib/card-cache";

interface EditCardDialogProps {
  card: CardRow;
  onClose: () => void;
  /** Called after a successful save with the normalised column patch. */
  onSaved?: (patch: CardContentPatch) => void;
}

type FieldErrors = Partial<Record<keyof CardEditValues, string>>;

const FIELD_CLASS =
  "w-full glass-panel-soft px-3 py-2 rounded-lg text-sm text-white placeholder:text-neutral-600 focus:outline-none focus:ring-2 focus:ring-[color:var(--color-crimson-glow)] disabled:opacity-50";

/**
 * Corrections dialog for the learner-owned fields of a card. Heavy generated
 * content (lesson, cloze…) stays untouched; changing the word invalidates the
 * cached full lesson so it is regenerated for the corrected word.
 */
export function EditCardDialog({ card, onClose, onSaved }: EditCardDialogProps) {
  const qc = useQueryClient();
  const fieldId = useId();
  const [values, setValues] = useState<CardEditValues>(() => toCardEditValues(card));
  const [errors, setErrors] = useState<FieldErrors>({});

  const saveMutation = useMutation({
    mutationFn: async (parsed: CardEditValues) => {
      const patch = toCardContentPatch(parsed);
      await updateCardContent(card.id, patch, { wordChanged: patch.word !== card.word });
      return patch;
    },
    onSuccess: (patch) => {
      patchLibraryCardCache(qc, card.id, patch);
      if (patch.word !== card.word) {
        qc.removeQueries({ queryKey: ["lesson", card.id] });
      }
      onSaved?.(patch);
      toast.success("Card updated");
      onClose();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Could not save the card.");
    },
  });

  const pending = saveMutation.isPending;

  function setField<K extends keyof CardEditValues>(key: K, value: CardEditValues[K]) {
    setValues((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => (prev[key] ? { ...prev, [key]: undefined } : prev));
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    const parsed = cardEditSchema.safeParse(values);
    if (!parsed.success) {
      setErrors(fieldErrorsFrom(parsed.error));
      return;
    }
    setErrors({});
    saveMutation.mutate(parsed.data);
  }

  const errorProps = (key: keyof CardEditValues) =>
    errors[key]
      ? { "aria-invalid": true as const, "aria-describedby": `${fieldId}-${key}-error` }
      : {};

  const fieldError = (key: keyof CardEditValues) =>
    errors[key] ? (
      <p id={`${fieldId}-${key}-error`} role="alert" className="text-[11px] text-red-300">
        {errors[key]}
      </p>
    ) : null;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DialogContent className="glass-panel bg-[#0d0605]/95 border-[color:var(--color-border)]/50 max-w-lg w-[calc(100%-2rem)] max-h-[92vh] overflow-y-auto custom-scrollbar">
        <DialogHeader>
          <DialogTitle className="font-audiowide text-sm uppercase tracking-wider text-white">
            Edit card
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            Correct or refine this card. Changes are saved to your library right away.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} noValidate className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label
                htmlFor={`${fieldId}-word`}
                className="label-mono text-[10px] text-muted-foreground"
              >
                Word or expression *
              </label>
              <input
                id={`${fieldId}-word`}
                value={values.word}
                onChange={(e) => setField("word", e.target.value)}
                maxLength={200}
                autoComplete="off"
                required
                className={FIELD_CLASS}
                {...errorProps("word")}
              />
              {fieldError("word")}
            </div>

            <div className="space-y-1">
              <label
                htmlFor={`${fieldId}-level`}
                className="label-mono text-[10px] text-muted-foreground"
              >
                CEFR level
              </label>
              <select
                id={`${fieldId}-level`}
                value={values.level}
                onChange={(e) => setField("level", e.target.value as CardEditValues["level"])}
                className={FIELD_CLASS}
                {...errorProps("level")}
              >
                <option value="">No level</option>
                {CEFR_LEVELS.map((level) => (
                  <option key={level} value={level}>
                    {level}
                  </option>
                ))}
              </select>
              {fieldError("level")}
            </div>

            <div className="space-y-1">
              <label
                htmlFor={`${fieldId}-ipa`}
                className="label-mono text-[10px] text-muted-foreground"
              >
                IPA
              </label>
              <input
                id={`${fieldId}-ipa`}
                value={values.ipa}
                onChange={(e) => setField("ipa", e.target.value)}
                maxLength={120}
                autoComplete="off"
                placeholder="/ˈwɜːd/"
                className={`${FIELD_CLASS} font-mono`}
                {...errorProps("ipa")}
              />
              {fieldError("ipa")}
            </div>

            <div className="space-y-1">
              <label
                htmlFor={`${fieldId}-pos`}
                className="label-mono text-[10px] text-muted-foreground"
              >
                Part of speech
              </label>
              <input
                id={`${fieldId}-pos`}
                value={values.pos}
                onChange={(e) => setField("pos", e.target.value)}
                maxLength={60}
                autoComplete="off"
                placeholder="noun, verb, expression…"
                className={FIELD_CLASS}
                {...errorProps("pos")}
              />
              {fieldError("pos")}
            </div>
          </div>

          <div className="space-y-1">
            <label
              htmlFor={`${fieldId}-definition`}
              className="label-mono text-[10px] text-muted-foreground"
            >
              Definition (English)
            </label>
            <textarea
              id={`${fieldId}-definition`}
              value={values.definition}
              onChange={(e) => setField("definition", e.target.value)}
              rows={3}
              maxLength={2000}
              className={`${FIELD_CLASS} resize-y leading-relaxed`}
              {...errorProps("definition")}
            />
            {fieldError("definition")}
          </div>

          <div className="space-y-1">
            <label
              htmlFor={`${fieldId}-french`}
              className="label-mono text-[10px] text-muted-foreground"
            >
              French translation
            </label>
            <textarea
              id={`${fieldId}-french`}
              value={values.french}
              onChange={(e) => setField("french", e.target.value)}
              rows={2}
              maxLength={2000}
              aria-describedby={`${fieldId}-french-hint${errors.french ? ` ${fieldId}-french-error` : ""}`}
              className={`${FIELD_CLASS} resize-y leading-relaxed`}
              {...(errors.french ? { "aria-invalid": true as const } : {})}
            />
            <p id={`${fieldId}-french-hint`} className="text-[10px] text-muted-foreground">
              One translation per line.
            </p>
            {fieldError("french")}
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={pending}
              className="rounded-lg px-3 py-2 text-xs border border-[color:var(--color-border)] text-muted-foreground hover:text-foreground hover:bg-white/5 transition disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={pending}
              className="btn-crimson rounded-lg px-4 py-2 text-xs font-semibold flex items-center gap-2 disabled:opacity-50"
            >
              {pending && <Loader2 size={13} className="animate-spin" />}
              {pending ? "Saving…" : "Save changes"}
            </button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

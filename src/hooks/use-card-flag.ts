import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { invalidateReviewBadges, patchLibraryCardCache } from "@/lib/card-cache";
import { cardFlagPatch } from "@/lib/library";
import { setCardNeedsReview } from "@/lib/queries";

interface UseCardFlagOptions {
  /** Notify a parent that also mirrors the local flag state. */
  onFlagChange?: (flagged: boolean) => void;
}

/**
 * Single optimistic mutation path for the Library "Flagged" state. The flag is
 * stored in the existing `cards.needs_review` column and is deliberately
 * independent from FSRS scheduling, lifecycle and mastery state.
 */
export function useCardFlag(cardId: string, storedFlag: boolean, options: UseCardFlagOptions = {}) {
  const qc = useQueryClient();
  const [flagged, setFlagged] = useState(storedFlag);
  const onFlagChangeRef = useRef(options.onFlagChange);

  useEffect(() => {
    onFlagChangeRef.current = options.onFlagChange;
  }, [options.onFlagChange]);

  useEffect(() => {
    setFlagged(storedFlag);
  }, [storedFlag]);

  const flagMutation = useMutation({
    mutationFn: (next: boolean) => setCardNeedsReview(cardId, next),
    onMutate: (next) => {
      const previous = flagged;
      setFlagged(next);
      onFlagChangeRef.current?.(next);
      patchLibraryCardCache(qc, cardId, cardFlagPatch(next));
      return { previous };
    },
    onError: (err, _next, context) => {
      if (context) {
        setFlagged(context.previous);
        onFlagChangeRef.current?.(context.previous);
        patchLibraryCardCache(qc, cardId, cardFlagPatch(context.previous));
      }
      toast.error(err instanceof Error ? err.message : "Could not update the review flag.");
    },
    onSuccess: (_data, next) => {
      invalidateReviewBadges(qc);
      toast.success(next ? "Flagged for review" : "Unflagged");
    },
  });

  function setFlag(next: boolean) {
    if (flagMutation.isPending || next === flagged) return;
    flagMutation.mutate(next);
  }

  return {
    flagged,
    isPending: flagMutation.isPending,
    setFlag,
    toggle: () => setFlag(!flagged),
    syncFlag: setFlagged,
  };
}

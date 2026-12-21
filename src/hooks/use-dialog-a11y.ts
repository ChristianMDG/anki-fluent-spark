import { useEffect, useRef, type RefObject } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "textarea:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function getFocusable(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.getAttribute("aria-hidden") !== "true" && el.getClientRects().length > 0,
  );
}

/**
 * Keyboard/focus management for custom portal dialogs:
 * - moves focus into the dialog (element marked `data-autofocus`, else first focusable)
 * - traps Tab / Shift+Tab inside it
 * - closes on Escape
 * - restores focus to the trigger and the previous body scroll lock on unmount
 *
 * Radix-based dialogs already provide this; use the hook for the hand-rolled modals.
 */
export function useDialogA11y<T extends HTMLElement>({
  containerRef,
  onClose,
}: {
  containerRef: RefObject<T | null>;
  onClose: () => void;
}): void {
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const dialog: T = container;

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const initialTarget =
      dialog.querySelector<HTMLElement>("[data-autofocus]") ?? getFocusable(dialog)[0];
    if (initialTarget) {
      initialTarget.focus({ preventScroll: true });
    } else {
      if (!dialog.hasAttribute("tabindex")) dialog.setAttribute("tabindex", "-1");
      dialog.focus({ preventScroll: true });
    }

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== "Tab") return;

      const focusable = getFocusable(dialog);
      const active = document.activeElement;
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const focusOutside = !(active instanceof Node) || !dialog.contains(active);

      if (event.shiftKey) {
        if (focusOutside || active === first || active === dialog) {
          event.preventDefault();
          last.focus();
        }
      } else if (focusOutside || active === last || active === dialog) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
      document.body.style.overflow = previousOverflow;
      if (previouslyFocused?.isConnected) {
        previouslyFocused.focus({ preventScroll: true });
      }
    };
  }, [containerRef]);
}

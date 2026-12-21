import { useEffect, useRef } from "react";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusableIn(container) {
  return [...container.querySelectorAll(FOCUSABLE)].filter((el) => el.getClientRects().length > 0);
}

/**
 * Modal behaviour for the element in `ref` while `open` is true:
 * - focus moves to the element marked `data-autofocus`, else the first
 *   focusable one, else the element itself (give it tabIndex={-1});
 * - Tab and Shift+Tab cycle inside it;
 * - Escape calls `onClose` (which may refuse, e.g. while saving);
 * - when `open` turns false, focus goes back to the element that had it
 *   before, normally the button that opened it. This runs when `open` changes,
 *   not on unmount, so it isn't delayed by an exit animation.
 *
 * Use `data-autofocus` instead of `autoFocus` inside: React's autoFocus moves
 * focus before this hook can note the opener.
 */
export function useDialog(ref, open, onClose) {
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    if (!open) return undefined;
    const opener = document.activeElement;
    const container = ref.current;
    if (container && !container.contains(document.activeElement)) {
      (container.querySelector("[data-autofocus]") ?? focusableIn(container)[0] ?? container).focus();
    }

    function onKeyDown(e) {
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current?.();
        return;
      }
      const box = ref.current;
      if (e.key !== "Tab" || !box) return;
      const items = focusableIn(box);
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      // The container itself (focusable via tabIndex -1, e.g. after a click on its padding) counts
      // as outside, or Shift+Tab from it would leave the dialog.
      const inside = box.contains(document.activeElement) && document.activeElement !== box;
      if (e.shiftKey && (!inside || document.activeElement === first)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (!inside || document.activeElement === last)) {
        e.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open, ref]);
}

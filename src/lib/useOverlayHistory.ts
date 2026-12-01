import { useEffect, useRef } from "react";

/**
 * Issue fix — a full-screen overlay owns exactly one browser history entry.
 *
 * The photo viewer, the highlight sheet and Wind Down are overlays, not routes,
 * so before this hook each of them left the site when the traveller pressed
 * Android/browser Back (the reader and the search bar already had their own
 * hand-rolled copies of this contract). One shared hook keeps the rules in one
 * place:
 *
 *  - opening the overlay *pushes* one entry, so Back has somewhere to go;
 *  - a real Back press lands on the entry underneath and only dismisses the
 *    overlay — the tab underneath is untouched;
 *  - closing from inside the app (the X control, Escape, **Cancel**) consumes
 *    the entry it pushed, so the traveller never has to press Back twice;
 *  - navigating *forward* into the entry reopens the overlay.
 *
 * The pushed entry deliberately keeps the current URL (only `history.state`
 * gains the overlay's key). The tab hash is what makes the app addressable, and
 * an overlay-specific hash (`#edition/gallery`) would survive a reload while
 * the overlay itself cannot — leaving the address bar claiming something that
 * is not on screen.
 */

export type OverlayHistoryOptions = {
  /** Whether the overlay is currently open. */
  open: boolean;
  /** The `history.state` key that identifies this overlay's entry. */
  stateKey: string;
  /** Reopen the overlay because the browser navigated forward into its entry. */
  onOpen: () => void;
  /** Dismiss the overlay because the browser navigated back out of its entry. */
  onClose: () => void;
};

function stateObject(state: unknown): Record<string, unknown> {
  return state && typeof state === "object" ? { ...(state as Record<string, unknown>) } : {};
}

/** Whether a history entry belongs to the overlay identified by `stateKey`. */
export function isOverlayEntry(state: unknown, stateKey: string): boolean {
  return Boolean(
    state &&
      typeof state === "object" &&
      (state as Record<string, unknown>)[stateKey]
  );
}

/**
 * Push one entry for an overlay, keeping the current URL and every key already
 * in `history.state` (`preflightTab` in particular, so Back out of the overlay
 * still knows which tab it is on).
 */
export function pushOverlayEntry(stateKey: string): void {
  // No URL argument: the tab hash underneath is the route, and pushState's
  // third parameter would otherwise have to repeat it.
  window.history.pushState(
    { ...stateObject(window.history.state), [stateKey]: true },
    ""
  );
}

/**
 * @param open      the overlay is open
 * @param stateKey  the `history.state` key that marks this overlay's entry
 * @param onOpen    reopen because the browser navigated *forward* to the entry
 * @param onClose   dismiss because the browser navigated *back* out of it
 */
export function useOverlayHistory({
  open,
  stateKey,
  onOpen,
  onClose,
}: OverlayHistoryOptions): void {
  const openRef = useRef(onOpen);
  const closeRef = useRef(onClose);
  openRef.current = onOpen;
  closeRef.current = onClose;

  /** Whether this hook currently owns the overlay's history entry. */
  const ownsEntry = useRef(false);

  useEffect(() => {
    if (open) {
      if (ownsEntry.current) return;
      pushOverlayEntry(stateKey);
      ownsEntry.current = true;
      return;
    }

    if (!ownsEntry.current) return;

    // Closed from inside the app: drop the entry we pushed. After a genuine Back
    // press the current entry is already the one underneath, so this is a no-op.
    ownsEntry.current = false;
    if (isOverlayEntry(window.history.state, stateKey)) window.history.back();
  }, [open, stateKey]);

  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      if (isOverlayEntry(event.state, stateKey)) {
        // Forward into the overlay's entry (or Back out of something stacked
        // above it, which is never the case today).
        if (ownsEntry.current) return;
        ownsEntry.current = true;
        openRef.current();
        return;
      }

      // The browser already left the overlay's entry — just dismiss it.
      if (!ownsEntry.current) return;
      ownsEntry.current = false;
      closeRef.current();
    };

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [stateKey]);
}

import { useEffect, useLayoutEffect, useRef } from "react";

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

function newOverlayToken(): string {
  return `overlay-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Push one entry for an overlay, keeping the current URL and every key already
 * in `history.state` (`preflightTab` in particular, so Back out of the overlay
 * still knows which tab it is on).
 *
 * Issue #27 — the marker is a fresh token, never a bare `true`. A reload (or an
 * interrupted close) can leave an old marker on the entry underneath; a token
 * that only this open produced lets `popstate` tell "my entry" apart from a
 * stale one instead of mistaking it for a forward navigation and refusing to
 * close. The stale key is also stripped before pushing, so the new entry is
 * clean even on browsers that restore a previous session's state.
 */
export function pushOverlayEntry(stateKey: string): string {
  const token = newOverlayToken();
  const state = stateObject(window.history.state);
  delete state[stateKey];

  // No URL argument: the tab hash underneath is the route, and pushState's
  // third parameter would otherwise have to repeat it.
  window.history.pushState({ ...state, [stateKey]: token }, "");
  return token;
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
  /** The token this open pushed; an older entry's marker never matches it. */
  const entryToken = useRef<string | null>(null);

  /**
   * Issue fix — push before paint, not after it.
   *
   * Wind Down is lazy-loaded and sits at the very bottom of the Edition, so a
   * Back press that lands in the frame between the overlay painting and the
   * deferred effect running would leave the app (there was no entry yet). A
   * layout effect guarantees the entry exists in the same commit that shows the
   * overlay, so the first Back always closes it instead of exiting.
   */
  useLayoutEffect(() => {
    if (open) {
      if (ownsEntry.current) return;
      entryToken.current = pushOverlayEntry(stateKey);
      ownsEntry.current = true;
      return;
    }

    if (!ownsEntry.current) return;

    // Closed from inside the app: drop the entry we pushed. After a genuine Back
    // press the current entry is already the one underneath, so this is a no-op.
    ownsEntry.current = false;
    entryToken.current = null;
    if (isOverlayEntry(window.history.state, stateKey)) window.history.back();
  }, [open, stateKey]);

  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      const state = event.state as Record<string, unknown> | null;
      const token = state?.[stateKey];
      const isOurs = Boolean(entryToken.current) && token === entryToken.current;

      if (isOurs) {
        // Forward into the entry this open pushed (or Back out of something
        // stacked above it): keep the overlay on screen.
        if (ownsEntry.current) return;
        ownsEntry.current = true;
        openRef.current();
        return;
      }

      // Issue #27 — anything else means the browser already left this overlay's
      // entry. Close it even when the marker is stale (an old `true` from a
      // previous session) or absent (`event.state === null`), which is exactly
      // the case that used to reopen or refuse to dismiss the overlay.
      entryToken.current = null;
      if (!ownsEntry.current) return;
      ownsEntry.current = false;
      closeRef.current();
    };

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [stateKey]);
}

import { useEffect, useLayoutEffect, useRef } from "react";
import { overlayHashFor, overlayKeysFromHash } from "./historyRouting";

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
 * Issue fix — the pushed entry now carries a real URL: the current route plus a
 * `~stateKey` suffix (`#edition/photos~preflightGallery`). A URL-less
 * `pushState` entry can be coalesced or dropped by real Chrome/Android Back, so
 * all seven overlays (Wind Down, the two lightboxes, Settings, the highlight
 * sheet, `Aa` and the picture viewer) now prove ownership in the address bar.
 * `historyRouting` strips the `~` chain before matching a tab or sub-view, and
 * stacked overlays append to the chain so a lower overlay stays open when a
 * higher one closes.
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
 * Push one entry for an overlay: the route it opened over plus its own `~key`
 * suffix. Every key already in `history.state` is kept (`preflightTab` in
 * particular, so Back out of the overlay still knows which tab it is on), and
 * the marker is a fresh token, never a bare `true`, so a stale entry from a
 * reload can never be mistaken for this open.
 */
export function pushOverlayEntry(stateKey: string): string {
  const token = newOverlayToken();
  const state = stateObject(window.history.state);
  delete state[stateKey];

  window.history.pushState(
    { ...state, [stateKey]: token },
    "",
    overlayHashFor(stateKey, window.location.hash)
  );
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
      pushOverlayEntry(stateKey);
      ownsEntry.current = true;
      return;
    }

    if (!ownsEntry.current) return;

    // Closed from inside the app: drop the entry we pushed. After a genuine Back
    // press the current entry is already the one underneath, so this is a no-op.
    ownsEntry.current = false;
    if (overlayKeysFromHash(window.location.hash).includes(stateKey)) {
      window.history.back();
    }
  }, [open, stateKey]);

  useEffect(() => {
    /**
     * Both events are listened to: Chromium fires `popstate` first for a
     * same-document Back, but some Android WebViews only deliver `hashchange`
     * when the fragment changes. Reading ownership from the URL (not the event
     * state) makes the two idempotent and lets real Back close every overlay.
     */
    const syncFromRoute = () => {
      const inUrl = overlayKeysFromHash(window.location.hash).includes(stateKey);

      if (inUrl) {
        // Forward into the entry this open pushed (or Back out of something
        // stacked above it): keep the overlay on screen.
        if (ownsEntry.current) return;
        ownsEntry.current = true;
        openRef.current();
        return;
      }

      // Anything else means the browser already left this overlay's entry.
      if (!ownsEntry.current) return;
      ownsEntry.current = false;
      closeRef.current();
    };

    window.addEventListener("popstate", syncFromRoute);
    window.addEventListener("hashchange", syncFromRoute);
    return () => {
      window.removeEventListener("popstate", syncFromRoute);
      window.removeEventListener("hashchange", syncFromRoute);
    };
  }, [stateKey]);
}

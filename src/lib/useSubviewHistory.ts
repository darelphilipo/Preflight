import { useEffect, useRef } from "react";
import { isRouteHash } from "./historyRouting";

/**
 * Issue fix — an inline *sub-view* of the Read tab owns exactly one history entry.
 *
 * Search and the `Photos` chapter are views inside Reading, not tabs, so
 * entering them used to leave the URL on `#read` with no new entry. Pressing
 * Browser/Android Back then left the Read tab completely instead of returning
 * to `All stories`. One shared hook keeps the contract in one place (mirroring
 * `useOverlayHistory`):
 *
 *  - opening the sub-view *pushes* a lightweight hash (`#read/search`,
 *    `#read/photos`) on top of the Read entry;
 *  - a real Back press lands on the Read entry and only closes the sub-view;
 *  - closing from inside the app (the ✕ control, the `All stories` pill) consumes
 *    the entry it pushed, so the traveller never has to press Back twice;
 *  - a reload/remount on the sub-view hash brings the view back instead of
 *    leaving the address bar claiming something that is not on screen.
 *
 * The pushed entry spreads the existing state, so the tab hash underneath
 * (`preflightTab`) survives and closing the sub-view lands on the Read tab.
 */

export type SubviewHistoryOptions = {
  /** Whether the sub-view is currently open. */
  open: boolean;
  /** The `history.state` key that identifies this sub-view's entry. */
  stateKey: string;
  /** The hash the sub-view owns, e.g. `#read/photos`. */
  hash: string;
  /** Reopen the sub-view because the browser navigated forward into its entry. */
  onOpen: () => void;
  /** Dismiss the sub-view because the browser navigated back out of its entry. */
  onClose: () => void;
};

function stateObject(state: unknown): Record<string, unknown> {
  return state && typeof state === "object" ? { ...(state as Record<string, unknown>) } : {};
}

/** Whether a history entry belongs to the sub-view identified by `stateKey`. */
export function isSubviewEntry(state: unknown, stateKey: string): boolean {
  return Boolean(
    state &&
      typeof state === "object" &&
      (state as Record<string, unknown>)[stateKey]
  );
}

export function useSubviewHistory({
  open,
  stateKey,
  hash,
  onOpen,
  onClose,
}: SubviewHistoryOptions): void {
  const openRef = useRef(onOpen);
  const closeRef = useRef(onClose);
  openRef.current = onOpen;
  closeRef.current = onClose;

  /** Whether this hook currently owns the sub-view's history entry. */
  const entryOpen = useRef(false);
  /** The token this open pushed; an old entry's marker never matches it. */
  const entryToken = useRef<string | null>(null);

  useEffect(() => {
    if (open) {
      if (entryOpen.current) return;

      // Issue #27 — a fresh token (never a bare `true`) plus a cleaned state
      // means a page restored with an old marker cannot be mistaken for this
      // open, and Back always has a clean sub-view entry to leave.
      const token = `subview-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const state = stateObject(window.history.state);
      delete state[stateKey];
      window.history.pushState({ ...state, [stateKey]: token }, "", hash);
      entryToken.current = token;
      entryOpen.current = true;
      return;
    }

    if (!entryOpen.current) return;

    // Closed from inside the app: drop the entry we pushed. After a genuine Back
    // press the current entry is already the Edition one, so this is a no-op.
    entryOpen.current = false;
    entryToken.current = null;
    if (isSubviewEntry(window.history.state, stateKey)) window.history.back();
  }, [open, stateKey, hash]);

  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      const state = event.state as Record<string, unknown> | null;
      const token = state?.[stateKey];
      const isOurs = Boolean(entryToken.current) && token === entryToken.current;

      if (isOurs) {
        // Forward into this open's entry: bring the sub-view back.
        if (entryOpen.current) return;
        entryOpen.current = true;
        openRef.current();
        return;
      }

      // Issue #27 — the browser left the sub-view entry. Close it even when the
      // marker is stale/absent, so the Photos pill cannot stay lit on #read.
      entryToken.current = null;
      if (!entryOpen.current) return;
      entryOpen.current = false;
      closeRef.current();
    };

    /**
     * The hash is the route a Back press updates. If it no longer names this
     * sub-view, close in the same tick — the pill follows the URL even when a
     * browser emits `hashchange` without a usable `popstate` state.
     */
    const handleHashChange = () => {
      // An overlay stacked on top of this sub-view (`#read/photos~preflightGallery`)
      // keeps the base route intact, so only the `~`-stripped hash is compared.
      // Legacy `#edition/photos` also counts as this sub-view.
      if (isRouteHash(window.location.hash, hash)) return;
      entryToken.current = null;
      if (!entryOpen.current) return;
      entryOpen.current = false;
      closeRef.current();
    };

    window.addEventListener("popstate", handlePopState);
    window.addEventListener("hashchange", handleHashChange);

    // Reload (or a tab remount) on the sub-view hash: bring the view back instead
    // of leaving the address bar claiming it is open when it is not.
    if (isSubviewEntry(window.history.state, stateKey) && isRouteHash(window.location.hash, hash)) {
      entryOpen.current = true;
      openRef.current();
    }

    return () => {
      window.removeEventListener("popstate", handlePopState);
      window.removeEventListener("hashchange", handleHashChange);
    };
  }, [stateKey, hash]);
}

/* -------------------------------------------------------------------------- */
/*  The two Read sub-views that own a hash today.                              */
/* -------------------------------------------------------------------------- */

export const SEARCH_HASH = "#read/search";

/** Back dismisses the Read search bar before it leaves the Read tab. */
export function useSearchHistory(open: boolean, onOpen: () => void, onClose: () => void): void {
  useSubviewHistory({
    open,
    stateKey: "preflightSearch",
    hash: SEARCH_HASH,
    onOpen,
    onClose,
  });
}

export const PHOTOS_HASH = "#read/photos";

/**
 * Back returns from the `Photos` chapter (the pill or an interlude's
 * **All N photos →**) to `All stories`, instead of leaving the Read tab.
 */
export function usePhotosHistory(open: boolean, onOpen: () => void, onClose: () => void): void {
  useSubviewHistory({
    open,
    stateKey: "preflightPhotos",
    hash: PHOTOS_HASH,
    onOpen,
    onClose,
  });
}

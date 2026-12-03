import { useEffect, useRef } from "react";

/**
 * Issue fix — an inline *sub-view* of the Edition owns exactly one history entry.
 *
 * Search and the `Photos` chapter are views inside the Edition, not tabs, so
 * entering them used to leave the URL on `#edition` with no new entry. Pressing
 * Browser/Android Back then left the Edition completely instead of returning to
 * `All stories`. One shared hook keeps the contract in one place (mirroring
 * `useOverlayHistory`):
 *
 *  - opening the sub-view *pushes* a lightweight hash (`#edition/search`,
 *    `#edition/photos`) on top of the Edition entry;
 *  - a real Back press lands on the Edition entry and only closes the sub-view;
 *  - closing from inside the app (the ✕ control, the `All stories` pill) consumes
 *    the entry it pushed, so the traveller never has to press Back twice;
 *  - a reload/remount on the sub-view hash brings the view back instead of
 *    leaving the address bar claiming something that is not on screen.
 *
 * The pushed entry spreads the existing state, so the tab hash underneath
 * (`preflightTab`) survives and closing the sub-view lands on the Edition tab.
 */

export type SubviewHistoryOptions = {
  /** Whether the sub-view is currently open. */
  open: boolean;
  /** The `history.state` key that identifies this sub-view's entry. */
  stateKey: string;
  /** The hash the sub-view owns, e.g. `#edition/photos`. */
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

  useEffect(() => {
    if (open) {
      if (entryOpen.current) return;

      window.history.pushState(
        { ...stateObject(window.history.state), [stateKey]: true },
        "",
        hash
      );
      entryOpen.current = true;
      return;
    }

    if (!entryOpen.current) return;

    // Closed from inside the app: drop the entry we pushed. After a genuine Back
    // press the current entry is already the Edition one, so this is a no-op.
    entryOpen.current = false;
    if (isSubviewEntry(window.history.state, stateKey)) window.history.back();
  }, [open, stateKey, hash]);

  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      if (isSubviewEntry(event.state, stateKey)) {
        // Forward into the sub-view entry (or Back across another overlay).
        if (entryOpen.current) return;
        entryOpen.current = true;
        openRef.current();
        return;
      }

      // The browser already left the sub-view entry — just dismiss it.
      if (!entryOpen.current) return;
      entryOpen.current = false;
      closeRef.current();
    };

    window.addEventListener("popstate", handlePopState);

    // Reload (or a tab remount) on the sub-view hash: bring the view back instead
    // of leaving the address bar claiming it is open when it is not.
    if (isSubviewEntry(window.history.state, stateKey) && window.location.hash === hash) {
      entryOpen.current = true;
      openRef.current();
    }

    return () => window.removeEventListener("popstate", handlePopState);
  }, [stateKey, hash]);
}

/* -------------------------------------------------------------------------- */
/*  The two Edition sub-views that own a hash today.                           */
/* -------------------------------------------------------------------------- */

export const SEARCH_HASH = "#edition/search";

/** Back dismisses the Edition search bar before it leaves the Edition. */
export function useSearchHistory(open: boolean, onOpen: () => void, onClose: () => void): void {
  useSubviewHistory({
    open,
    stateKey: "preflightSearch",
    hash: SEARCH_HASH,
    onOpen,
    onClose,
  });
}

export const PHOTOS_HASH = "#edition/photos";

/**
 * Back returns from the `Photos` chapter (the pill or an interlude's
 * **All N photos →**) to `All stories`, instead of leaving the Edition.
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

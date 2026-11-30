import { useEffect, useRef } from "react";

/**
 * Issue fix — the Edition search bar owns one history entry.
 *
 * Search is an inline overlay in Edition, not a route, so pressing Back while it
 * was open used to leave the Edition tab (and could leave the site). This hook
 * mirrors the reader's history contract:
 *
 *  - opening search pushes `#edition/search` on top of the Edition entry;
 *  - a real Back press lands on a non-search entry and closes the bar;
 *  - closing from inside the app (the X control) consumes the entry it pushed,
 *    so the traveller never has to press Back twice;
 *  - a reload/remount on the search entry brings the bar back.
 *
 * The pushed entry spreads the existing state, so the tab hash underneath
 * (`preflightTab`) survives and closing search lands on the Edition tab.
 */

const SEARCH_STATE_KEY = "preflightSearch";
const SEARCH_HASH = "#edition/search";

type SearchHistoryState = { [SEARCH_STATE_KEY]?: boolean };

function isSearchEntry(state: unknown): boolean {
  return Boolean(state && typeof state === "object" && (state as SearchHistoryState)[SEARCH_STATE_KEY]);
}

function stateObject(state: unknown): Record<string, unknown> {
  return state && typeof state === "object" ? { ...(state as Record<string, unknown>) } : {};
}

/**
 * @param open    the search bar is open
 * @param onOpen  reopen the bar because the browser navigated *forward* to it
 * @param onClose dismiss the bar because the browser navigated *back*
 */
export function useSearchHistory(open: boolean, onOpen: () => void, onClose: () => void): void {
  const openRef = useRef(onOpen);
  const closeRef = useRef(onClose);
  openRef.current = onOpen;
  closeRef.current = onClose;

  /** Whether this hook currently owns the search history entry. */
  const entryOpen = useRef(false);

  useEffect(() => {
    if (open) {
      if (entryOpen.current) return;

      window.history.pushState(
        { ...stateObject(window.history.state), [SEARCH_STATE_KEY]: true },
        "",
        SEARCH_HASH
      );
      entryOpen.current = true;
      return;
    }

    if (!entryOpen.current) return;

    // Closed from inside the app: drop the entry we pushed. After a genuine Back
    // press the current entry is already the Edition one, so this is a no-op.
    entryOpen.current = false;
    if (isSearchEntry(window.history.state)) window.history.back();
  }, [open]);

  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      if (isSearchEntry(event.state)) {
        // Forward into the search entry (or Back across another overlay).
        if (entryOpen.current) return;
        entryOpen.current = true;
        openRef.current();
        return;
      }

      // The browser already left the search entry — just close the bar.
      if (!entryOpen.current) return;
      entryOpen.current = false;
      closeRef.current();
    };

    window.addEventListener("popstate", handlePopState);

    // Reload (or a tab remount) on `#edition/search`: bring the bar back instead
    // of leaving the address bar claiming a search is open when it is not.
    if (isSearchEntry(window.history.state) && window.location.hash === SEARCH_HASH) {
      entryOpen.current = true;
      openRef.current();
    }

    return () => window.removeEventListener("popstate", handlePopState);
  }, []);
}

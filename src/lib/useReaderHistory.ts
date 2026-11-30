import { useEffect, useRef } from "react";

/**
 * T5b — put the cabin reader in the browser's history.
 *
 * The reader is a full-screen overlay, not a route, so on Android the system
 * Back button used to leave the site entirely — losing the traveller's place in
 * the edition. This hook pushes one history entry (with a shareable
 * `#article/<id>` hash) when a story opens, so Back closes the story instead.
 *
 * Rules that keep the history stack honest:
 *  - the first open *pushes* an entry, so Back has somewhere to go;
 *  - **Next story →** *replaces* that entry, so Back always returns to the
 *    cover instead of walking back through every story read;
 *  - closing from inside the app (Back control / Escape) consumes the entry it
 *    pushed, so the traveller never has to press Back twice;
 *  - a real Back press lands on a non-reader entry, which is how the reader
 *    knows the browser already moved and must not pop again.
 */

const HASH_PREFIX = "#article/";
const HISTORY_KEY = "preflightReader";

type ReaderHistoryState = { [HISTORY_KEY]?: string };

function readerIdFromState(state: unknown): string | null {
  if (!state || typeof state !== "object") return null;
  const id = (state as ReaderHistoryState)[HISTORY_KEY];
  return typeof id === "string" && id.length > 0 ? id : null;
}

function readerHash(articleId: string): string {
  return `${HASH_PREFIX}${encodeURIComponent(articleId)}`;
}

/**
 * @param articleId the story currently open in the reader, or `null`
 * @param onOpen    reopen a story the browser navigated *forward* to
 * @param onClose   dismiss the reader because the browser navigated *back*
 */
export function useReaderHistory(
  articleId: string | null,
  onOpen: (articleId: string) => void,
  onClose: () => void
): void {
  const openRef = useRef(onOpen);
  const closeRef = useRef(onClose);
  openRef.current = onOpen;
  closeRef.current = onClose;

  /** The story this hook currently owns a history entry for. */
  const entryId = useRef<string | null>(null);

  useEffect(() => {
    if (articleId) {
      const state: ReaderHistoryState = {
        ...(window.history.state && typeof window.history.state === "object"
          ? (window.history.state as object)
          : {}),
        [HISTORY_KEY]: articleId,
      };

      if (entryId.current === null) {
        window.history.pushState(state, "", readerHash(articleId));
      } else {
        window.history.replaceState(state, "", readerHash(articleId));
      }

      entryId.current = articleId;
      return;
    }

    if (entryId.current === null) return;

    // Closed from inside the app: drop the entry we pushed. (After a genuine
    // Back press the state is already the previous entry's, so this is a no-op.)
    entryId.current = null;
    if (readerIdFromState(window.history.state)) window.history.back();
  }, [articleId]);

  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      const stateId = readerIdFromState(event.state);

      if (stateId) {
        // Forward into a story again (or Back between two story entries).
        entryId.current = stateId;
        openRef.current(stateId);
        return;
      }

      // The browser already left the reader's entry — just close the overlay.
      if (entryId.current === null) return;
      entryId.current = null;
      closeRef.current();
    };

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  /**
   * A reload keeps the URL hash but not the open overlay. Strip the stale hash
   * so the address bar never claims a story is open when it is not.
   */
  useEffect(() => {
    if (entryId.current !== null) return;
    if (!window.location.hash.startsWith(HASH_PREFIX)) return;

    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${window.location.search}`
    );
  }, []);
}

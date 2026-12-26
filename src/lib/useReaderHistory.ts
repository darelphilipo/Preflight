import { useEffect, useLayoutEffect, useRef } from "react";

/**
 * T5b — put the cabin reader in the browser's history.
 *
 * The reader is a full-screen overlay, not a route, so on Android the system
 * Back button used to leave the site entirely — losing the traveller's place in
 * the edition. This hook pushes one history entry (with a shareable
 * `#article/<id>` hash) when a story opens, so Back closes the story instead.
 *
 * Rules that keep the history stack honest (Issue fix — consistent Back):
 *  - the first open *pushes* an entry, so Back has somewhere to go;
 *  - **Next story →** pushes a *new* entry, so Back walks B → A → cover, which is
 *    what the browser's Back button promises;
 *  - closing from inside the app (the `< BACK` control / Escape) steps back over
 *    **every** reader entry it pushed (each entry records its depth from the
 *    origin tab), so `< BACK` on the second story lands on the cover rather than
 *    on the first story;
 *  - a real Back press lands on another entry, which is how the reader knows the
 *    browser already moved and must not step back again.
 */

const HASH_PREFIX = "#article/";
const HISTORY_KEY = "preflightReader";
const DEPTH_KEY = "preflightReaderDepth";

type ReaderHistoryState = {
  [HISTORY_KEY]?: string;
  [DEPTH_KEY]?: number;
};

function stateObject(state: unknown): Record<string, unknown> {
  return state && typeof state === "object" ? { ...(state as Record<string, unknown>) } : {};
}

function readerIdFromState(state: unknown): string | null {
  if (!state || typeof state !== "object") return null;
  const id = (state as ReaderHistoryState)[HISTORY_KEY];
  return typeof id === "string" && id.length > 0 ? id : null;
}

/** How many reader entries sit between this one and the tab that opened it. */
function readerDepthFromState(state: unknown): number {
  if (!state || typeof state !== "object") return 1;
  const depth = (state as ReaderHistoryState)[DEPTH_KEY];
  return typeof depth === "number" && Number.isFinite(depth) && depth >= 1
    ? Math.min(99, Math.floor(depth))
    : 1;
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
  onClose: () => void,
  /**
   * The story reopened after a reload, when the browser is still on its entry.
   * That entry is taken over instead of pushing another, so Back needs one press.
   */
  adopt: { id: string; depth: number } | null = null
): void {
  const adoptRef = useRef(adopt);
  const openRef = useRef(onOpen);
  const closeRef = useRef(onClose);
  openRef.current = onOpen;
  closeRef.current = onClose;

  /** The reader entry this hook currently owns, and its depth from the tab. */
  const entry = useRef<{ id: string; depth: number } | null>(null);

  /** Set when a popstate (not a tap) is what moved the reader to a new story. */
  const fromHistory = useRef(false);

  // Before paint: a Back press can never find the story on screen without its entry.
  useLayoutEffect(() => {
    if (articleId) {
      const current = entry.current;

      if (current?.id === articleId) {
        fromHistory.current = false;
        return;
      }

      if (fromHistory.current) {
        // The browser already walked onto this story's own entry (Forward, or
        // Back between two stories) — pushing again would duplicate it.
        fromHistory.current = false;
        entry.current = {
          id: articleId,
          depth: readerDepthFromState(window.history.state),
        };
        return;
      }

      // A fresh open, or **Next story →**: one entry per story, so Back between
      // two stories is a real navigation.
      const adopted = adoptRef.current?.id === articleId ? adoptRef.current : null;
      adoptRef.current = null;
      const depth = adopted?.depth ?? (current ? current.depth + 1 : 1);
      window.history[adopted ? "replaceState" : "pushState"](
        {
          ...stateObject(window.history.state),
          [HISTORY_KEY]: articleId,
          [DEPTH_KEY]: depth,
        },
        "",
        readerHash(articleId)
      );
      entry.current = { id: articleId, depth };
      return;
    }

    const current = entry.current;
    if (!current) return;

    entry.current = null;
    fromHistory.current = false;

    // Closed from inside the app: step back over every reader entry we pushed,
    // so `< BACK` (and Escape) always returns to the tab that opened the story.
    // After a genuine Back press the current entry is no longer a reader entry,
    // so this never runs.
    if (readerIdFromState(window.history.state)) window.history.go(-current.depth);
  }, [articleId]);

  useEffect(() => {
    const handlePopState = (event: PopStateEvent) => {
      const stateId = readerIdFromState(event.state);

      if (stateId) {
        const depth = readerDepthFromState(event.state);
        const known = entry.current;

        if (known?.id === stateId) {
          // Back out of an overlay stacked above the reader (the highlight
          // sheet) lands on the story already on screen: keep the depth honest
          // and do not treat it as a new open.
          known.depth = depth;
          return;
        }

        // Forward into a story again (or Back between two story entries).
        fromHistory.current = true;
        entry.current = { id: stateId, depth };
        openRef.current(stateId);
        return;
      }

      // The browser already left the reader's entries — just close the overlay.
      fromHistory.current = false;
      if (!entry.current) return;
      entry.current = null;
      closeRef.current();
    };

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  /**
   * A reload keeps the URL hash but not the open overlay. Strip the stale hash
   * — and the stale `preflightReader` / `preflightReaderDepth` keys that survive
   * in `history.state` — so the boot entry never claims a story is open. Without
   * removing the state key, closing a story opened after the reload would step
   * back onto the reloaded entry, which still looks like a reader entry, and
   * reopen it.
   */
  useEffect(() => {
    if (entry.current !== null) return;

    const current = window.history.state;
    const staleState = readerIdFromState(current) !== null;
    const staleHash = window.location.hash.startsWith(HASH_PREFIX);

    if (!staleState && !staleHash) return;

    let state = current;
    if (staleState) {
      const cleaned = stateObject(current);
      delete cleaned[HISTORY_KEY];
      delete cleaned[DEPTH_KEY];
      state = cleaned;
    }

    window.history.replaceState(
      state,
      "",
      `${window.location.pathname}${window.location.search}`
    );
  }, []);
}

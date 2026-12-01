/**
 * Browser/Android Back across the app's three views (Issue: Back exiting the app).
 *
 * Every screen in Preflight is React state, not a route, so pressing Back used to
 * leave the site from anywhere except the cabin reader (which already pushes its
 * own `#article/<id>` entry). This module gives each tab a real history entry:
 *
 *  - `#preflight`, `#edition` and `#saved` are the three tab hashes;
 *  - the active tab is mirrored into `history.state` (`preflightTab`) so an
 *    unrelated hash — a reader's `#article/<id>`, a stale share link — can never
 *    be mistaken for a tab;
 *  - `resolveTab()` prefers the state (which survives a reload) and falls back
 *    to the hash, so refreshing on `#edition` restores the Edition tab.
 *
 * The hooks that overlay a view (the cabin reader, the Edition search bar) push
 * their own entries on top and spread the existing state, so the tab hash is
 * preserved underneath them.
 */

export type TabId = "preflight" | "edition" | "saved";

const TAB_STATE_KEY = "preflightTab";
const ARTICLE_HASH_PREFIX = "#article/";

/** The URL hash each tab owns. */
export const TAB_HASH: Record<TabId, string> = {
  preflight: "#preflight",
  edition: "#edition",
  saved: "#saved",
};

function isTabId(value: unknown): value is TabId {
  return value === "preflight" || value === "edition" || value === "saved";
}

function stateObject(state: unknown): Record<string, unknown> {
  return state && typeof state === "object" ? { ...(state as Record<string, unknown>) } : {};
}

/** The tab recorded in a history entry's state, if it has one. */
export function tabFromHistoryState(state: unknown): TabId | null {
  const value = stateObject(state)[TAB_STATE_KEY];
  return isTabId(value) ? value : null;
}

/**
 * The tab a hash belongs to. `#edition/search` and `#article/<id>` sit *on top of*
 * a tab entry, so only the first path segment is read — `#article/...` has no tab
 * and returns `null` (the state carried by that entry is the source of truth).
 */
export function tabFromHash(hash: string): TabId | null {
  const head = hash.replace(/^#/, "").split("/")[0];
  return isTabId(head) ? head : null;
}

/**
 * The story id in an `#article/<id>` hash, or `null` for any other URL.
 *
 * A shared deep link has no `preflightTab` state, so this is the only signal
 * that boot should wait for IndexedDB and open the cached story instead of
 * falling through to Pre-Flight.
 */
export function articleIdFromHash(hash: string): string | null {
  if (!hash.startsWith(ARTICLE_HASH_PREFIX)) return null;

  const raw = hash.slice(ARTICLE_HASH_PREFIX.length);
  if (!raw) return null;

  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** Which tab the current history entry belongs to. */
export function resolveTab(): TabId {
  return (
    tabFromHistoryState(window.history.state) ??
    tabFromHash(window.location.hash) ??
    "preflight"
  );
}

/** Push a new entry for a tab the traveller tapped (Back returns to the old one). */
export function pushTab(tab: TabId): void {
  window.history.pushState({ [TAB_STATE_KEY]: tab }, "", TAB_HASH[tab]);
}

/**
 * Normalise the entry the app booted on.
 *
 * A first visit has no hash at all, so nothing would tell a later `popstate`
 * which tab it landed on. This writes the tab into the *current* entry (no new
 * entry, so Back is not made longer) while keeping any extra keys already there
 * — a restored `#edition/search` entry must stay a search entry.
 */
export function syncTabEntry(tab: TabId): void {
  const state = stateObject(window.history.state);
  const hashMatches = tabFromHash(window.location.hash) === tab;
  const stateMatches = state[TAB_STATE_KEY] === tab;

  if (hashMatches && stateMatches) return;

  window.history.replaceState(
    { ...state, [TAB_STATE_KEY]: tab },
    "",
    hashMatches ? undefined : TAB_HASH[tab]
  );
}

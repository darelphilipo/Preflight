/**
 * Browser/Android Back across the app's three views (Issue: Back exiting the app).
 *
 * Every screen in Preflight is React state, not a route, so pressing Back used to
 * leave the site from anywhere except the cabin reader (which already pushes its
 * own `#article/<id>` entry). This module gives each tab a real history entry:
 *
 *  - `#preflight`, `#read` and `#saved` are the three tab hashes;
 *    `#read/search` and `#read/photos` are sub-views stacked on the Read tab;
 *  - the old `#edition`, `#edition/search` and `#edition/photos` hashes are
 *    kept as aliases and rewritten to their `#read` equivalents, so an old
 *    bookmark or share link still opens the right screen;
 *  - the active tab is mirrored into `history.state` (`preflightTab`) so an
 *    unrelated hash — a reader's `#article/<id>`, a stale share link — can never
 *    be mistaken for a tab;
 *  - `resolveTab()` prefers the state (which survives a reload) and falls back
 *    to the hash, so refreshing on `#read` restores the Read tab.
 *
 * The hooks that overlay a view (the cabin reader, the Edition search bar) push
 * their own entries on top and spread the existing state, so the tab hash is
 * preserved underneath them.
 */

export type TabId = "preflight" | "edition" | "saved";

const TAB_STATE_KEY = "preflightTab";
const ARTICLE_HASH_PREFIX = "#article/";

/**
 * Issue fix — overlays ride on the route as a `~key` suffix chain.
 *
 * An overlay used to push an entry with the *same* URL (only `history.state`
 * gained a marker). Real Chrome/Android Back can drop or coalesce a URL-less
 * `pushState` entry, so an overlay could stay open or the app could leave the
 * site. Every overlay now appends its own `~preflightX` segment to the current
 * hash (`#read/photos~preflightGallery`) and the route parsers strip the
 * whole chain before matching a tab or a sub-view.
 */
const OVERLAY_HASH_MARK = "~";

/** The route part of a hash, without any overlay suffix chain. */
export function baseHash(hash: string): string {
  const index = hash.indexOf(OVERLAY_HASH_MARK);
  return index === -1 ? hash : hash.slice(0, index);
}

/** Overlay keys stacked on a hash, bottom-most first. */
export function overlayKeysFromHash(hash: string): string[] {
  const index = hash.indexOf(OVERLAY_HASH_MARK);
  if (index === -1) return [];
  return hash.slice(index + 1).split(OVERLAY_HASH_MARK).filter(Boolean);
}

/** The hash an overlay should own when it opens on top of `hash`. */
export function overlayHashFor(stateKey: string, hash: string): string {
  const base = baseHash(hash);
  const stacked = [...overlayKeysFromHash(hash), stateKey];
  return `${base}${OVERLAY_HASH_MARK}${stacked.join(OVERLAY_HASH_MARK)}`;
}

/** The URL hash each tab owns. */
export const TAB_HASH: Record<TabId, string> = {
  preflight: "#preflight",
  edition: "#read",
  saved: "#saved",
};

/**
 * Legacy hash → canonical hash.
 *
 * `#edition` was the original route for the reading tab. It (and its two
 * sub-views) still resolve, but boot rewrites them to `#read` so every new
 * share, reload and Back step uses the canonical address.
 */
const ROUTE_ALIASES: Record<string, string> = {
  "#edition": "#read",
  "#edition/search": "#read/search",
  "#edition/photos": "#read/photos",
};

/** The canonical form of a route, preserving any `~overlay` suffix chain. */
export function canonicalRouteHash(hash: string): string {
  const route = baseHash(hash);
  const canonical = ROUTE_ALIASES[route];
  return canonical ? `${canonical}${hash.slice(route.length)}` : hash;
}

/**
 * Rewrite a legacy alias in the current entry (never a push) so old bookmarks
 * normalise to `#read` without adding a history stop.
 */
export function normaliseRouteHash(): void {
  const canonical = canonicalRouteHash(window.location.hash);
  if (canonical !== window.location.hash) {
    window.history.replaceState(window.history.state, "", canonical);
  }
}

/** Whether a live hash names `expected` (canonical), accepting legacy aliases. */
export function isRouteHash(hash: string, expected: string): boolean {
  return canonicalRouteHash(baseHash(hash)) === expected;
}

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
 * The tab a hash belongs to. `#read/search` and `#article/<id>` sit *on top of*
 * a tab entry, so only the first path segment is read — `#article/...` has no tab
 * and returns `null` (the state carried by that entry is the source of truth).
 * The legacy `#edition` first segment maps to the same internal Read tab.
 */
export function tabFromHash(hash: string): TabId | null {
  const head = baseHash(hash).replace(/^#/, "").split("/")[0];
  if (head === "read") return "edition";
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
  const route = baseHash(hash);
  if (!route.startsWith(ARTICLE_HASH_PREFIX)) return null;

  const raw = route.slice(ARTICLE_HASH_PREFIX.length);
  if (!raw) return null;

  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * Which tab a route belongs to.
 *
 * Issue fix — the *hash* wins over `history.state`. Every addressable Preflight
 * URL names its tab in the first segment (`#read`, `#read/search`,
 * `#read/photos`) and the hash is the one thing a Back press is guaranteed
 * to have updated, so deriving the tab from it keeps the bottom nav in step
 * with the route. `history.state` is only consulted for `#article/<id>`, whose
 * first segment is not a tab — the reader spreads the underlying tab into that
 * entry's state, which is what keeps a story opened from Saved on the Saved tab.
 */
export function resolveTabFromRoute(hash: string, state: unknown): TabId {
  return tabFromHash(hash) ?? tabFromHistoryState(state) ?? "preflight";
}

/** Which tab the current history entry belongs to. */
export function resolveTab(): TabId {
  return resolveTabFromRoute(window.location.hash, window.history.state);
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
 * — a restored `#read/search` entry must stay a search entry. A legacy
 * `#edition*` hash is rewritten to its canonical `#read*` form in the same pass.
 */
export function syncTabEntry(tab: TabId): void {
  const state = stateObject(window.history.state);
  const route = baseHash(window.location.hash);
  const canonical = canonicalRouteHash(route);
  const hashMatches = tabFromHash(route) === tab;
  const stateMatches = state[TAB_STATE_KEY] === tab;
  const urlNeedsUpdate = !hashMatches || canonical !== window.location.hash;

  if (!urlNeedsUpdate && stateMatches) return;

  window.history.replaceState(
    { ...state, [TAB_STATE_KEY]: tab },
    "",
    urlNeedsUpdate ? (hashMatches ? canonical : TAB_HASH[tab]) : undefined
  );
}

/**
 * Overlay state keys that a reload does **not** restore.
 *
 * The reader, the photo viewer, Wind Down, the highlight sheet and the Settings
 * sheet are all transient: the boot entry must not claim one is open, or the
 * next Back press would land on an entry that looks like an overlay and reopen
 * something the traveller never asked for. `preflightSearch` and
 * `preflightPhotos` are deliberately absent — those Edition sub-views *are*
 * restored on reload, which is why their keys have to survive.
 */
const EPHEMERAL_OVERLAY_KEYS = [
  "preflightReader",
  "preflightReaderDepth",
  "preflightHighlight",
  "preflightGallery",
  "preflightInterlude",
  "preflightImageViewer",
  "preflightTypography",
  "preflightSourceSheet",
  "preflightWindDown",
  "preflightSettings",
  "preflightMyFeeds",
  "preflightPreview",
  "preflightTriage",
  "preflightTriageReader",
] as const;

/**
 * Strip claims left behind by a reload while an overlay was open.
 *
 * `replaceState` (never a push), so the route the app just normalised —
 * including a restored `#read/search` entry — is untouched. Any `~overlay`
 * suffix chain is also removed from the URL, so a reload can never leave the
 * address bar claiming a sheet or viewer that is not on screen. A legacy
 * `#edition*` alias is rewritten to `#read*` here too, as a second safety net.
 */
export function clearStaleOverlayState(): void {
  const state = stateObject(window.history.state);
  const stale = EPHEMERAL_OVERLAY_KEYS.filter((key) => key in state);
  const route = canonicalRouteHash(window.location.hash);
  const base = baseHash(route);
  const urlNeedsUpdate = route !== window.location.hash || base !== route;

  if (stale.length === 0 && !urlNeedsUpdate) return;

  for (const key of stale) delete state[key];
  window.history.replaceState(state, "", urlNeedsUpdate ? base : undefined);
}

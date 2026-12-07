import {
  articleIdFromHash,
  isRouteHash,
  overlayKeysFromHash,
  type TabId,
} from "./historyRouting";
import { type AnalyticsEventName } from "./analyticsEvents";

/**
 * Aggregate drop-off — which high-level screen was on view when the app was
 * backgrounded or closed.
 *
 * The event that uses this (`session_exited { screen }`) is a **bucket only**:
 * never a URL, a story id, a search query or anything else a reader typed. The
 * allow-list below is therefore the whole vocabulary, and an unknown value is
 * refused rather than queued (`normalizeScreenBucket` returns `null`).
 *
 * This module is deliberately dependency-free apart from the pure routing
 * helpers, so a unit spec can exercise every mapping in Node.
 */
export const SCREEN_BUCKETS = [
  "preflight",
  "read",
  "article",
  "saved",
  "winddown",
  "settings",
  "photos",
] as const;

export type ScreenBucket = (typeof SCREEN_BUCKETS)[number];

/** The receipt name, checked against the fixed vocabulary at compile time. */
export const SESSION_EXIT_EVENT: AnalyticsEventName = "session_exited";

const SCREEN_BUCKET_SET: ReadonlySet<string> = new Set(SCREEN_BUCKETS);

/** Only an exact allow-list bucket survives; nothing is trimmed or coerced. */
export function normalizeScreenBucket(value: unknown): ScreenBucket | null {
  return typeof value === "string" && SCREEN_BUCKET_SET.has(value)
    ? (value as ScreenBucket)
    : null;
}

/**
 * Overlay history keys that name a *screen* rather than a layer inside one.
 * `preflightTypography`, `preflightImageViewer` and `preflightHighlight` are
 * layers of the article, so they deliberately fall through to `article`.
 */
const OVERLAY_SCREENS: Record<string, ScreenBucket> = {
  preflightWindDown: "winddown",
  preflightSettings: "settings",
  preflightGallery: "photos",
  preflightInterlude: "photos",
};

/** The Photos chapter lives at its own Read sub-view hash. */
const PHOTOS_ROUTE = "#read/photos";

/**
 * Map the current route and tab to exactly one allow-list bucket.
 *
 * The top-most overlay wins (the chain is bottom-most first), then the reader,
 * then the Photos sub-view, then the tab itself — so `#read/photos` is
 * `photos`, `#article/<id>` is `article` and a bare tab is its own name.
 */
export function screenBucketFromRoute(hash: string, tab: TabId): ScreenBucket {
  const overlays = overlayKeysFromHash(hash);

  for (let index = overlays.length - 1; index >= 0; index -= 1) {
    const screen = OVERLAY_SCREENS[overlays[index]];
    if (screen) return screen;
  }

  if (articleIdFromHash(hash)) return "article";
  if (isRouteHash(hash, PHOTOS_ROUTE)) return "photos";

  switch (tab) {
    case "edition":
      return "read";
    case "saved":
      return "saved";
    default:
      return "preflight";
  }
}

/**
 * The analytics abilities this one event needs, injected so the assembler stays
 * pure and testable. `App.tsx` supplies the real `analytics.ts` functions.
 */
export type SessionExitTracker = {
  isOptOut: () => Promise<boolean>;
  track: (name: string, props: Record<string, unknown>) => Promise<boolean>;
  flush: () => Promise<unknown>;
};

/**
 * Queue one `session_exited { screen }` and flush the batch.
 *
 * - An unknown screen is refused before anything is touched, so a caller can
 *   never smuggle a raw route into the event.
 * - Opt-out is checked first: no row is written and no flush is attempted.
 * - Any failure is swallowed — analytics must never break the app.
 */
export async function emitSessionExit(
  screen: unknown,
  tracker: SessionExitTracker
): Promise<boolean> {
  const bucket = normalizeScreenBucket(screen);
  if (!bucket) return false;

  try {
    if (await tracker.isOptOut()) return false;
    const queued = await tracker.track(SESSION_EXIT_EVENT, { screen: bucket });
    await tracker.flush();
    return queued;
  } catch {
    return false;
  }
}

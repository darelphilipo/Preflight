import { db, getPreference, setPreference } from "../db/preflightDb";
import { CATALOG_CACHE_NAME, IMAGE_CACHE_NAME, pruneImageCache } from "./flightPacker";
import { textByteLength } from "./format";
import { keepStoryNames } from "./highlights";
import { holdPhotoBackfill } from "./photoBackfill";

/**
 * T5b-b — Reclaiming the device's storage.
 *
 * A 45 MB flight pack is the whole product, but a traveller who has landed and
 * caught up should be able to hand that space back without losing the stories
 * they deliberately kept. Two scopes exist:
 *
 *  - `clearCachedEdition()` frees the packed edition (bodies + catalog cache,
 *    plus every photo the kept bookmarks do not own) while preserving
 *    bookmarks, their cached photos, highlights and the Read After Landing queue.
 *  - `resetAllLocalData()` erases everything on the device — edition, bookmarks,
 *    highlights, queued links, reading moments, saved preferences and the app's
 *    `localStorage` keys — with one exception: an analytics opt-out is written
 *    back, because a reset must never silently turn tracking on.
 *
 * Both are pure device operations: no network, and every failure degrades to a
 * no-op instead of throwing into a render path. `freedBytes` measures exactly
 * the two things the boarding card's "MB offline" figure counts — the stored
 * story bodies in IndexedDB plus the verified images in Cache Storage — so the
 * "Freed …" receipt and the meter can never disagree. The catalog JSON cache is
 * a rebuild cache, not part of the edition, so it is cleared but not reported.
 */

export interface ClearResult {
  /** Bytes actually reclaimed from Cache Storage + IndexedDB. */
  freedBytes: number;
  /** Bookmarked stories deliberately kept on the device. */
  keptBookmarks: number;
}

export interface ResetResult extends ClearResult {
  /** App-owned `localStorage` keys that were removed (e.g. `preflight:theme`). */
  clearedKeys: string[];
}

/**
 * T18c-b — the ⚙ sheet now owns both destructive actions.
 *
 * The boarding card reads the edition once on mount and the Saved tab caches
 * its library view, so a clear or reset that happens in an overlay has to tell
 * those screens to re-read the device. One tiny in-process bus keeps the sheet
 * from needing to know which tabs exist (and which are mounted).
 */
export type StorageClearedScope = "edition" | "all";

type StorageClearedListener = (scope: StorageClearedScope) => void;

const storageClearedListeners = new Set<StorageClearedListener>();

/** Subscribe to device wipes; returns the unsubscribe function. */
export function subscribeStorageCleared(listener: StorageClearedListener): () => void {
  storageClearedListeners.add(listener);
  return () => {
    storageClearedListeners.delete(listener);
  };
}

function notifyStorageCleared(scope: StorageClearedScope): void {
  for (const listener of storageClearedListeners) {
    try {
      listener(scope);
    } catch {
      // A screen that fails to refresh must not stop the others.
    }
  }
}

const CACHE_NAMES = [IMAGE_CACHE_NAME, CATALOG_CACHE_NAME] as const;

/** Every key this app writes to `localStorage` starts with this prefix. */
const LOCAL_STORAGE_PREFIX = "preflight:";

/** The one preference a reset must not silently re-enable (privacy, not content). */
const ANALYTICS_OPT_OUT_KEY = "analyticsOptOut";

/** Sum the real body size of every entry in one Cache Storage bucket. */
async function cacheBytes(name: string): Promise<number> {
  if (typeof caches === "undefined") return 0;

  try {
    const cache = await caches.open(name);
    let total = 0;

    for (const request of await cache.keys()) {
      const response = await cache.match(request);
      if (!response) continue;
      // Read one body at a time and discard it: a 45 MB pack must not be held
      // in memory just to report how big it was.
      total += (await response.blob()).size;
    }

    return total;
  } catch {
    return 0;
  }
}

/** Only the edition's images count toward the figure the meter shows. */
async function imageCacheBytes(): Promise<number> {
  return cacheBytes(IMAGE_CACHE_NAME);
}

async function deleteCaches(): Promise<void> {
  if (typeof caches === "undefined") return;

  for (const name of CACHE_NAMES) {
    try {
      await caches.delete(name);
    } catch {
      // A bucket the browser refuses to drop still gets pruned on the next pack.
    }
  }
}

/**
 * Drop the catalog rebuild cache only.
 *
 * The catalog payloads are a packing convenience, not part of the edition, so
 * clearing the edition removes them. The image bucket is different: a kept
 * bookmark may still own photos there (Issue #45), so it is pruned by URL rather
 * than deleted wholesale.
 */
async function deleteCatalogCache(): Promise<void> {
  if (typeof caches === "undefined") return;

  try {
    await caches.delete(CATALOG_CACHE_NAME);
  } catch {
    // A bucket the browser refuses to drop still gets pruned on the next pack.
  }
}

function htmlBytes(html: string | undefined): number {
  return textByteLength(html);
}

/**
 * Drop only the keys this app wrote (`preflight:theme`, …).
 *
 * A prefix filter rather than `localStorage.clear()`: this origin may host the
 * app next to other pages, and wiping their storage would be rude.
 */
function clearLocalStorageKeys(): string[] {
  if (typeof window === "undefined") return [];

  const cleared: string[] = [];

  try {
    const storage = window.localStorage;
    // Iterate backwards: removing an item re-indexes the live collection.
    for (let index = storage.length - 1; index >= 0; index -= 1) {
      const key = storage.key(index);
      if (!key || !key.startsWith(LOCAL_STORAGE_PREFIX)) continue;
      storage.removeItem(key);
      cleared.push(key);
    }
  } catch {
    // Blocked localStorage: nothing to clear, and never a crash.
  }

  return cleared;
}

/**
 * Free the packed edition, keeping everything the traveller deliberately kept.
 *
 * Bookmarks live in `articles.isBookmarked` and their text in `articleContent`,
 * so "keeping a bookmark" means keeping those two rows. Every other article and
 * body is deleted, the edition row is dropped (so the Edition tab honestly
 * shows "Your magazine lands here.") and the catalog cache is wiped. The image
 * bucket is *pruned* rather than deleted: a kept story keeps its cached photos
 * (Issue #45), so it still reads with pictures in airplane mode.
 */
export async function clearCachedEdition(): Promise<ClearResult> {
  const release = await holdPhotoBackfill();
  try {
    return await clearEditionRows();
  } finally {
    release();
  }
}

async function clearEditionRows(): Promise<ClearResult> {
  const imageBytesBefore = await imageCacheBytes();
  let freedBytes = 0;
  let keptBookmarks = 0;
  let keptImageUrls: string[] = [];

  try {
    const [articles, contents] = await Promise.all([
      db.articles.toArray(),
      db.articleContent.toArray(),
    ]);

    const keepIds = new Set(
      articles.filter((article) => article.isBookmarked).map((article) => article.id)
    );
    keptBookmarks = keepIds.size;

    for (const content of contents) {
      if (!keepIds.has(content.id)) freedBytes += htmlBytes(content.html);
    }

    // Photos of a kept bookmark stay in Cache Storage, so they must be excluded
    // from the prune below — the story's `heroImage` keeps pointing at them.
    keptImageUrls = contents
      .filter((content) => keepIds.has(content.id))
      .flatMap((content) => [content.heroImage, ...(content.imageUrls ?? [])])
      .filter((url): url is string => typeof url === "string" && url.length > 0);

    const removeArticleIds = articles
      .filter((article) => !keepIds.has(article.id))
      .map((article) => article.id);
    const removeContentIds = contents
      .filter((content) => !keepIds.has(content.id))
      .map((content) => content.id);

    const tables = [db.editions, db.articles, db.articleContent, db.highlights, db.queuedLinks];
    await db.transaction("rw", tables, async () => {
      await keepStoryNames(contents.filter((content) => !keepIds.has(content.id)));
      await db.editions.clear();
      if (removeArticleIds.length > 0) await db.articles.bulkDelete(removeArticleIds);
      if (removeContentIds.length > 0) await db.articleContent.bulkDelete(removeContentIds);
    });
  } catch {
    // Blocked storage still frees the caches below.
  }

  await deleteCatalogCache();
  // Keep exactly the kept bookmarks' photos; every other edition image goes.
  const removedImages = await pruneImageCache(keptImageUrls);
  if (removedImages > 0) {
    freedBytes += Math.max(0, imageBytesBefore - (await imageCacheBytes()));
  }
  notifyStorageCleared("edition");

  return { freedBytes, keptBookmarks };
}

/**
 * Erase every story, bookmark, highlight, saved link, reading moment, puzzle
 * board and saved preference on this device — plus the app's `localStorage`
 * keys — so "Reset all local data" really is the empty device it claims to be.
 *
 * The traveller's anonymous-analytics choice is the one exception: re-enabling
 * tracking as a side effect of a reset would be a privacy regression, so it is
 * read before the wipe and written back afterwards.
 */
export async function resetAllLocalData(): Promise<ResetResult> {
  const release = await holdPhotoBackfill();
  try {
    return await eraseEverything();
  } finally {
    release();
  }
}

async function eraseEverything(): Promise<ResetResult> {
  let freedBytes = await imageCacheBytes();

  let analyticsOptOut = false;
  try {
    analyticsOptOut = (await getPreference(ANALYTICS_OPT_OUT_KEY)) === true;
  } catch {
    // Blocked storage: the wipe below is still attempted.
  }

  try {
    const contents = await db.articleContent.toArray();
    for (const content of contents) freedBytes += htmlBytes(content.html);

    await db.transaction(
      "rw",
      [
        db.editions,
        db.articles,
        db.articleContent,
        db.highlights,
        db.queuedLinks,
        db.analyticsQueue,
        db.preferences,
        db.puzzles,
      ],
      async () => {
        await db.editions.clear();
        await db.articles.clear();
        await db.articleContent.clear();
        await db.highlights.clear();
        await db.queuedLinks.clear();
        await db.analyticsQueue.clear();
        await db.preferences.clear();
        await db.puzzles.clear();
      }
    );
  } catch {
    // Blocked storage still frees the caches below.
  }

  if (analyticsOptOut) {
    try {
      await setPreference(ANALYTICS_OPT_OUT_KEY, true);
    } catch {
      // The in-memory opt-out cache in `analytics.ts` still honours it.
    }
  }

  await deleteCaches();
  const clearedKeys = clearLocalStorageKeys();
  notifyStorageCleared("all");

  return { freedBytes, keptBookmarks: 0, clearedKeys };
}

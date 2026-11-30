import { db } from "../db/preflightDb";
import { CATALOG_CACHE_NAME, IMAGE_CACHE_NAME } from "./flightPacker";

/**
 * T5b-b — Reclaiming the device's storage.
 *
 * A 45 MB flight pack is the whole product, but a traveller who has landed and
 * caught up should be able to hand that space back without losing the stories
 * they deliberately kept. Two scopes exist:
 *
 *  - `clearCachedEdition()` frees the packed edition (bodies + images + catalog)
 *    while preserving bookmarks, highlights and the Read After Landing queue.
 *  - `resetAllLocalData()` erases everything on the device — edition, bookmarks,
 *    highlights, queued links and reading moments — but keeps preferences
 *    (theme, analytics opt-out) so a reset never feels like a factory wipe of
 *    the traveller's accessibility choices.
 *
 * Both are pure device operations: no network, and every failure degrades to a
 * no-op instead of throwing into a render path. `freedBytes` is measured from
 * the bytes actually about to leave the device (Cache Storage blobs + stored
 * HTML), not from the packer's estimate, so the copy can be honest.
 */

export interface ClearResult {
  /** Bytes actually reclaimed from Cache Storage + IndexedDB. */
  freedBytes: number;
  /** Bookmarked stories deliberately kept on the device. */
  keptBookmarks: number;
}

const CACHE_NAMES = [IMAGE_CACHE_NAME, CATALOG_CACHE_NAME] as const;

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

async function measureCaches(): Promise<number> {
  let total = 0;
  for (const name of CACHE_NAMES) total += await cacheBytes(name);
  return total;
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

function htmlBytes(html: string | undefined): number {
  if (!html) return 0;
  return new TextEncoder().encode(html).byteLength;
}

/**
 * Free the packed edition, keeping everything the traveller deliberately kept.
 *
 * Bookmarks live in `articles.isBookmarked` and their text in `articleContent`,
 * so "keeping a bookmark" means keeping those two rows. Every other article and
 * body is deleted, the edition row is dropped (so the Edition tab honestly
 * shows "Your magazine lands here.") and both Cache Storage buckets are wiped.
 */
export async function clearCachedEdition(): Promise<ClearResult> {
  let freedBytes = await measureCaches();
  let keptBookmarks = 0;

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

    const removeArticleIds = articles
      .filter((article) => !keepIds.has(article.id))
      .map((article) => article.id);
    const removeContentIds = contents
      .filter((content) => !keepIds.has(content.id))
      .map((content) => content.id);
    const keepWithHero = contents.filter((content) => keepIds.has(content.id) && content.heroImage);

    await db.transaction("rw", [db.editions, db.articles, db.articleContent], async () => {
      await db.editions.clear();
      if (removeArticleIds.length > 0) await db.articles.bulkDelete(removeArticleIds);
      if (removeContentIds.length > 0) await db.articleContent.bulkDelete(removeContentIds);

      // The images are leaving Cache Storage, so a kept bookmark must not keep
      // pointing at one. Its text stays fully readable in the cabin reader.
      for (const content of keepWithHero) {
        await db.articleContent.update(content.id, { heroImage: null });
      }
    });
  } catch {
    // Blocked storage still frees the caches below.
  }

  await deleteCaches();

  return { freedBytes, keptBookmarks };
}

/**
 * Erase every story, bookmark, highlight, saved link and reading moment on this
 * device. Preferences are deliberately preserved — a reset should not silently
 * flip a traveller back to Light theme or re-enable analytics they turned off.
 */
export async function resetAllLocalData(): Promise<ClearResult> {
  let freedBytes = await measureCaches();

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
      ],
      async () => {
        await db.editions.clear();
        await db.articles.clear();
        await db.articleContent.clear();
        await db.highlights.clear();
        await db.queuedLinks.clear();
        await db.analyticsQueue.clear();
      }
    );
  } catch {
    // Blocked storage still frees the caches below.
  }

  await deleteCaches();

  return { freedBytes, keptBookmarks: 0 };
}

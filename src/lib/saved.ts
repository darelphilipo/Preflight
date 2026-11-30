import {
  db,
  type ArticleContentRow,
  type ArticleRow,
  type QueuedLinkRow,
} from "../db/preflightDb";
import { getLocalStats, type LocalReadingStats } from "./analytics";

/**
 * T6a — The Saved library.
 *
 * Post-Pocket lock-in anxiety is a real thing: if the reader cannot get their
 * bookmarks and queued links back out, the app is a trap. Everything here is a
 * pure IndexedDB read on the device — no account, no sync, no network — so the
 * library is exactly as reliable as the edition it came from.
 */

export interface SavedStory {
  article: ArticleRow;
  content: ArticleContentRow | null;
}

export interface SavedLibraryView {
  /** Bookmarked stories, newest published first. */
  bookmarks: SavedStory[];
  /** "Read After Landing" links, newest first. */
  links: QueuedLinkRow[];
  /** Highlights are captured by T6b; the count is reported now so it can never drift. */
  highlightCount: number;
  stats: LocalReadingStats;
}

/** A calm, all-zero stats card for a device with nothing recorded (or blocked storage). */
export function emptyStats(): LocalReadingStats {
  return {
    totalEvents: 0,
    daysActive: 0,
    firstSeenAt: null,
    lastSeenAt: null,
    offlineEvents: 0,
    eventCounts: [],
  };
}

function publishedAtOf(story: SavedStory): number {
  const parsed = Date.parse(story.content?.publishedAt ?? "");
  return Number.isFinite(parsed) ? parsed : story.article.packedAt;
}

/**
 * Read everything the Saved tab renders in one pass.
 *
 * `isBookmarked` cannot be indexed (IndexedDB refuses boolean keys), so the
 * bookmark filter is an in-memory pass over the edition's article rows — the
 * edition is capped at a flight's worth of stories, so this stays tiny.
 */
export async function getSavedLibrary(): Promise<SavedLibraryView> {
  let bookmarks: SavedStory[] = [];
  let links: QueuedLinkRow[] = [];
  let highlightCount = 0;

  try {
    const [articles, contents, queued, highlights] = await Promise.all([
      db.articles.toArray(),
      db.articleContent.toArray(),
      db.queuedLinks.orderBy("savedAt").reverse().toArray(),
      db.highlights.count(),
    ]);

    const contentById = new Map(contents.map((content) => [content.id, content]));
    bookmarks = articles
      .filter((article) => article.isBookmarked)
      .map((article) => ({ article, content: contentById.get(article.id) ?? null }))
      .sort((a, b) => publishedAtOf(b) - publishedAtOf(a));

    links = queued;
    highlightCount = highlights;
  } catch {
    // Blocked storage degrades to an empty library, never a crash.
  }

  let stats = emptyStats();
  try {
    stats = await getLocalStats();
  } catch {
    // Same rule: the stats card is a nicety, not a dependency.
  }

  return { bookmarks, links, highlightCount, stats };
}

/** Unpin a story. Reading state only — the body is left alone. */
export async function removeBookmark(articleId: string): Promise<void> {
  try {
    await db.articles.update(articleId, { isBookmarked: false });
  } catch {
    // Blocked storage: the row disappears for this render only.
  }
}

/** Forget one saved link. */
export async function removeQueuedLink(id: number): Promise<void> {
  try {
    await db.queuedLinks.delete(id);
  } catch {
    // Blocked storage: the row disappears for this render only.
  }
}

/** Forget the whole "Read After Landing" queue. Returns how many were removed. */
export async function clearQueuedLinks(): Promise<number> {
  try {
    const removed = await db.queuedLinks.count();
    await db.queuedLinks.clear();
    return removed;
  } catch {
    return 0;
  }
}

/** Host only — a saved link's path or query could carry a token, so it is never reported. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host || "unknown";
  } catch {
    return "unknown";
  }
}

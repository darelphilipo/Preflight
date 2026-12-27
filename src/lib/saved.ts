import {
  db,
  getPreference,
  type ArticleContentRow,
  type ArticleRow,
  type HighlightRow,
  type QueuedLinkRow,
} from "../db/preflightDb";
import { getLocalStats, type LocalReadingStats } from "./analytics";
import {
  emptyInsights,
  getReadingInsights,
  topicNamesOf,
  type ReadingInsights,
} from "./readingInsights";
import { normalizePersonalWpm, scaleReadMinutes } from "./readingSpeed";
import { readTriageMap } from "./triage";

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
  /**
   * Issue fix — the very same minutes the Read tab shows.
   *
   * The Saved tab used to read the packed estimate straight from
   * `content.readMinutes`, while the edition had already re-priced every story
   * at the traveller's measured pace. A calibrated story could therefore read
   * `2 min` on Read and `4 min` in Saved. The library now prices each bookmark
   * exactly like `getEditionView()` does, so the card, the reader header and
   * the Markdown export all agree.
   */
  readMinutes: number;
}

/**
 * A kept passage joined with enough of its story to be useful on its own.
 *
 * The story body is deliberately not carried: a highlight list is a list of
 * sentences, and pulling 40 KB of HTML per row would make the Saved tab heavy
 * for no reason.
 */
export interface SavedHighlight {
  highlight: HighlightRow;
  topicId: string;
  /** Story title at capture time, or a calm fallback if the body is gone. */
  title: string;
  sourceName: string;
}

export interface SavedLibraryView {
  /** Bookmarked stories, newest published first. */
  bookmarks: SavedStory[];
  /** Kept passages, newest first. */
  highlights: SavedHighlight[];
  /** "Read After Landing" links, newest first. */
  links: QueuedLinkRow[];
  /**
   * v2.1c — edition stories the traveller marked "Later" in triage, priced at
   * the same measured pace as bookmarks.
   */
  later: SavedStory[];
  /** v2.1c — packed stories already marked read. */
  read: SavedStory[];
  /** v2.1c — packed stories skipped in triage, until restored. */
  skipped: SavedStory[];
  stats: LocalReadingStats;
  /** T13b-a — the on-device reading record shown above the privacy switch. */
  insights: ReadingInsights;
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
  let highlights: SavedHighlight[] = [];
  let links: QueuedLinkRow[] = [];
  let later: SavedStory[] = [];
  let read: SavedStory[] = [];
  let skipped: SavedStory[] = [];
  let contents: ArticleContentRow[] = [];

  try {
    const [articles, loadedContents, queued, keptPassages, storedWpm] = await Promise.all([
      db.articles.toArray(),
      db.articleContent.toArray(),
      db.queuedLinks.orderBy("savedAt").reverse().toArray(),
      db.highlights.orderBy("createdAt").reverse().toArray(),
      getPreference("personalWpm"),
    ]);
    contents = loadedContents;

    // Issue fix — price every bookmark at the same measured pace the edition
    // uses, so Read and Saved can never disagree about a story's length.
    const personalWpm = normalizePersonalWpm(storedWpm);
    const contentById = new Map(contents.map((content) => [content.id, content]));
    const articleById = new Map(articles.map((article) => [article.id, article]));
    const pricedStory = (article: ArticleRow): SavedStory => {
      const content = contentById.get(article.id) ?? null;
      const base = content?.readMinutes ?? article.readMinutes ?? 0;
      return { article, content, readMinutes: scaleReadMinutes(base, personalWpm) };
    };
    const newestFirst = (a: SavedStory, b: SavedStory) => publishedAtOf(b) - publishedAtOf(a);
    const triage = readTriageMap();

    bookmarks = articles
      .filter((article) => article.isBookmarked)
      .map(pricedStory)
      .sort(newestFirst);
    later = articles
      .filter((article) => triage[article.id] === "later")
      .map(pricedStory)
      .sort(newestFirst);
    read = articles
      .filter((article) => article.isRead)
      .map(pricedStory)
      .sort(newestFirst);
    skipped = articles
      .filter((article) => triage[article.id] === "skipped")
      .map(pricedStory)
      .sort(newestFirst);

    highlights = keptPassages.map((highlight) => {
      const content = contentById.get(highlight.articleId);
      const article = articleById.get(highlight.articleId);
      return {
        highlight,
        topicId: content?.topicId ?? article?.topicId ?? "",
        title: content?.title ?? highlight.storyTitle ?? "Removed story",
        sourceName: content?.sourceName ?? highlight.storySource ?? "This device",
      };
    });

    // Copies saved before links were kept once show as one.
    const seen = new Set<string>();
    links = queued
      .filter((link) => !seen.has(link.url) && seen.add(link.url))
      .map((link) => ({
        ...link,
        fromTitle: link.fromTitle ?? contentById.get(link.fromArticleId ?? "")?.title,
      }));
  } catch {
    // Blocked storage degrades to an empty library, never a crash.
  }

  let stats = emptyStats();
  try {
    stats = await getLocalStats();
  } catch {
    // Same rule: the stats card is a nicety, not a dependency.
  }

  let insights = emptyInsights();
  try {
    insights = await getReadingInsights(topicNamesOf(contents));
  } catch {
    // A reading record that cannot be read must never block the library.
  }

  return { bookmarks, highlights, links, later, read, skipped, stats, insights };
}

/**
 * T8b-c — how many passages this device is keeping.
 *
 * The End of Edition colophon is a receipt for a finished flight, so it needs
 * the count without paying for the joined library. Blocked storage degrades to
 * zero rather than turning the colophon into an error state.
 */
export async function countHighlights(): Promise<number> {
  try {
    return await db.highlights.count();
  } catch {
    return 0;
  }
}

/** Unpin a story. Reading state only — the body is left alone. */
export async function removeBookmark(articleId: string): Promise<void> {
  try {
    await db.articles.update(articleId, { isBookmarked: false });
  } catch {
    // Blocked storage: the row disappears for this render only.
  }
}

/** Forget one saved link, with any older copies of it. */
export async function removeQueuedLink(id: number): Promise<void> {
  try {
    const url = (await db.queuedLinks.get(id))?.url;
    await db.queuedLinks.filter((row) => row.id === id || row.url === url).delete();
  } catch {
    // Blocked storage: the row disappears for this render only.
  }
}

/** Forget one kept passage. Returns whether the row was really deleted. */
export async function removeHighlight(id: number): Promise<boolean> {
  try {
    await db.highlights.delete(id);
    return true;
  } catch {
    return false;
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

/**
 * Only ever hand the browser an absolute `http(s)` URL.
 *
 * The reader already refuses to queue anything else, but the Saved tab is a
 * rendering surface of its own: a legacy or hand-edited row must never become a
 * `javascript:` link, so the anchor is built from this validated string (and a
 * link that fails it renders as plain text instead of a dead tap target).
 */
export function safeHttpUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed.toString()
      : null;
  } catch {
    return null;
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

/**
 * T6b-b — the portable copy of everything the traveller kept.
 *
 * Pure and synchronous on purpose: the same function backs the file download
 * and the clipboard write, and it can be unit-tested without a browser. It is
 * built only when the traveller asks for it — nothing leaves the device on its
 * own — and it never contains analytics or reading-state flags.
 */
export function buildSavedMarkdown(
  view: SavedLibraryView,
  exportedAt: Date = new Date()
): string {
  const lines: string[] = [];
  const stamp = exportedAt.toISOString().slice(0, 10);

  lines.push("# Preflight — saved from this flight", "");
  lines.push(`Exported ${stamp} · kept on this device only.`, "");

  lines.push(`## Bookmarked stories (${view.bookmarks.length})`, "");
  if (view.bookmarks.length === 0) {
    lines.push("_No bookmarked stories yet._", "");
  } else {
    view.bookmarks.forEach((story) => {
      const title = story.content?.title ?? "Untitled story";
      const source = story.content?.sourceName ?? story.article.topicId;
      const minutes =
        story.readMinutes ?? story.content?.readMinutes ?? story.article.readMinutes;
      lines.push(`### ${title}`, "");
      lines.push(`${source} · ${minutes > 0 ? `${minutes} min read` : "Quick read"}`);
      if (story.content?.url) lines.push("", story.content.url);
      lines.push("");
    });
  }

  lines.push(`## Highlights (${view.highlights.length})`, "");
  if (view.highlights.length === 0) {
    lines.push("_No highlights yet._", "");
  } else {
    view.highlights.forEach((entry) => {
      const quote = entry.highlight.text.replace(/\s+/g, " ").trim();
      lines.push(
        quote
          .split("\n")
          .map((line) => `> ${line}`)
          .join("\n")
      );
      lines.push("");
      if (entry.highlight.note) lines.push(`**Note:** ${entry.highlight.note}`, "");
      lines.push(`_From: ${entry.title} — ${entry.sourceName}_`, "");
    });
  }

  lines.push(`## Links for later (${view.links.length})`, "");
  if (view.links.length === 0) {
    lines.push("_No links saved for later._", "");
  } else {
    view.links.forEach((link) => {
      const label = link.title || "Saved link";
      const from = link.fromTitle ? ` · from ${link.fromTitle}` : "";
      lines.push(`- [${label}](${link.url}) · ${hostOf(link.url)}${from}`);
    });
    lines.push("");
  }

  return `${lines.join("\n").trim()}\n`;
}

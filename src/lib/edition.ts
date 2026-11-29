import {
  db,
  type ArticleContentRow,
  type ArticleRow,
  type EditionRow,
} from "../db/preflightDb";

/**
 * T4 — Reading the packed edition.
 *
 * Mode 2 (the in-flight magazine) needs two things that must both work with the
 * radios off: an editorial view of the edition that is already on the device,
 * and an instant search over it. Both are pure IndexedDB reads — no network,
 * no service worker, no catalog re-fetch.
 *
 * `articles` (reading state) and `articleContent` (the story body) are joined
 * here so components never have to know about the split.
 */

export interface EditionStory {
  article: ArticleRow;
  content: ArticleContentRow | null;
}

export interface EditionChapter {
  id: string;
  name: string;
  /** Stories in the whole edition for this topic (not the filtered list). */
  count: number;
  readMinutes: number;
}

export interface EditionView {
  edition: EditionRow;
  /** Every story in the edition, newest first. */
  stories: EditionStory[];
  chapters: EditionChapter[];
  /** The newest story — the magazine's front page. */
  cover: EditionStory | null;
  totalReadMinutes: number;
  remainingMinutes: number;
  readCount: number;
  /**
   * False when the edition was packed by a build that did not store bodies yet
   * (a v1 database). The cover then asks for one repack instead of rendering
   * blank cards.
   */
  hasContent: boolean;
}

function minutesOf(story: EditionStory): number {
  return story.content?.readMinutes ?? story.article.readMinutes ?? 0;
}

function publishedAtOf(story: EditionStory): number {
  const parsed = Date.parse(story.content?.publishedAt ?? "");
  return Number.isFinite(parsed) ? parsed : story.article.packedAt;
}

/** Newest first; ties keep a stable order so the cover never jumps around. */
function newestFirst(a: EditionStory, b: EditionStory): number {
  return publishedAtOf(b) - publishedAtOf(a) || a.article.id.localeCompare(b.article.id);
}

/** `2h 40m`, `45m`, `3h` — a magazine's time-left stamp, never `2.67 hours`. */
export function formatReadingTime(minutes: number): string {
  const total = Math.max(0, Math.round(minutes));
  if (total < 60) return `${total}m`;

  const hours = Math.floor(total / 60);
  const rest = total % 60;
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
}

/** Read the active edition with its bodies joined, or `null` when none exists. */
export async function getEditionView(): Promise<EditionView | null> {
  try {
    const edition = await db.editions.orderBy("packedAt").last();
    if (!edition) return null;

    const [articles, contents] = await Promise.all([
      db.articles.where("editionId").equals(edition.id).toArray(),
      db.articleContent.where("editionId").equals(edition.id).toArray(),
    ]);

    const contentById = new Map(contents.map((content) => [content.id, content]));
    const stories: EditionStory[] = articles
      .map((article) => ({ article, content: contentById.get(article.id) ?? null }))
      .sort(newestFirst);

    const chapters = new Map<string, EditionChapter>();

    for (const story of stories) {
      const id = story.content?.topicId ?? story.article.topicId;
      const chapter = chapters.get(id) ?? {
        id,
        name: story.content?.topicName ?? id,
        count: 0,
        readMinutes: 0,
      };

      chapter.count += 1;
      chapter.readMinutes += minutesOf(story);
      chapters.set(id, chapter);
    }

    const totalReadMinutes = stories.reduce((sum, story) => sum + minutesOf(story), 0);
    const remainingMinutes = stories
      .filter((story) => !story.article.isRead)
      .reduce((sum, story) => sum + minutesOf(story), 0);

    return {
      edition,
      stories,
      chapters: [...chapters.values()].sort((a, b) => b.count - a.count),
      cover: stories.find((story) => story.content) ?? stories[0] ?? null,
      totalReadMinutes,
      remainingMinutes,
      readCount: stories.filter((story) => story.article.isRead).length,
      hasContent: stories.some((story) => story.content !== null),
    };
  } catch {
    // A blocked IndexedDB degrades to the empty cover, never a crash.
    return null;
  }
}

/** At most this many hits keep the search list calm instead of a wall of text. */
const SEARCH_LIMIT = 20;
/** Ignore the long tail of a pasted sentence rather than building a huge filter. */
const SEARCH_TOKEN_LIMIT = 6;

/**
 * Instant, fully offline search across the packed edition.
 *
 * Every token must appear somewhere the traveller can already see (title,
 * excerpt, source, byline, topic) — the query itself is never persisted or
 * reported, only its length and the number of hits.
 */
export async function searchEdition(query: string): Promise<EditionStory[]> {
  const tokens = query
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0)
    .slice(0, SEARCH_TOKEN_LIMIT);

  if (tokens.length === 0) return [];

  const view = await getEditionView();
  if (!view) return [];

  return view.stories
    .filter((story) => {
      const haystack = story.content?.searchText;
      return Boolean(haystack) && tokens.every((token) => haystack!.includes(token));
    })
    .slice(0, SEARCH_LIMIT);
}

/**
 * Flip the finished flag on one story. Reading state stays tiny and separate
 * from the body, so this is a cheap write even for a long article.
 */
export async function setArticleRead(articleId: string, isRead: boolean): Promise<void> {
  try {
    await db.articles.update(articleId, { isRead });
  } catch {
    // Blocked storage: the toggle still applies for this render.
  }
}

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

/**
 * T5a — Patch one story's reading state and return a fresh view.
 *
 * `EditionView` precomputes `cover`, `readCount` and `remainingMinutes`, so a
 * reader that finishes a story must refresh all three or the masthead would keep
 * promising time that has already been spent. Pure: no Dexie write here.
 */
export function patchEditionStory(
  view: EditionView,
  articleId: string,
  patch: Partial<Pick<ArticleRow, "isRead" | "isBookmarked" | "scrollProgress" | "isDismissed">>
): EditionView {
  const stories = view.stories.map((story) =>
    story.article.id === articleId
      ? { ...story, article: { ...story.article, ...patch } }
      : story
  );

  const readMinutesOf = (story: EditionStory) =>
    story.content?.readMinutes ?? story.article.readMinutes ?? 0;

  return {
    ...view,
    stories,
    cover: stories.find((story) => story.content) ?? stories[0] ?? null,
    readCount: stories.filter((story) => story.article.isRead).length,
    remainingMinutes: stories
      .filter((story) => !story.article.isRead)
      .reduce((sum, story) => sum + readMinutesOf(story), 0),
  };
}

/**
 * Persist how far through a story the traveller got (0…1).
 *
 * Called from a debounced scroll handler, so it must stay a single tiny row
 * write — never a rewrite of the 40 KB body in `articleContent`.
 */
export async function saveScrollProgress(articleId: string, progress: number): Promise<void> {
  const clamped = Math.min(1, Math.max(0, progress));

  try {
    await db.articles.update(articleId, { scrollProgress: clamped });
  } catch {
    // Blocked storage: the reader still resumes within this session.
  }
}

/** Pin or unpin a story in the Saved library (T6 renders the list). */
export async function setArticleBookmarked(
  articleId: string,
  isBookmarked: boolean
): Promise<void> {
  try {
    await db.articles.update(articleId, { isBookmarked });
  } catch {
    // Blocked storage: the button still reflects the tap for this render.
  }
}

/**
 * T8b-b — Skim a story away from the edition (or bring it back).
 *
 * A dismissed story is not read and not deleted: it is the traveller
 * intentionally passing on it right now. It stays in `articles` (and in the
 * Saved library if it was bookmarked), so Show dismissed can always restore it
 * and the masthead never subtracts minutes that were never spent.
 */
export async function setArticleDismissed(
  articleId: string,
  isDismissed: boolean
): Promise<void> {
  try {
    await db.articles.update(articleId, { isDismissed });
  } catch {
    // Blocked storage: the card still reacts for this session.
  }
}

/**
 * T5b — Keep a link for after landing instead of letting it die mid-flight.
 *
 * Only the URL, its visible label and the story it came from are stored: no
 * cookies, no referrer, nothing that identifies the reader.
 */
export async function queueLink(input: {
  url: string;
  title: string;
  fromArticleId?: string;
}): Promise<boolean> {
  try {
    await db.queuedLinks.add({
      url: input.url,
      title: input.title.slice(0, 200),
      fromArticleId: input.fromArticleId,
      savedAt: Date.now(),
    });
    return true;
  } catch {
    return false;
  }
}

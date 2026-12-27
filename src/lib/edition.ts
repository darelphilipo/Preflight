import {
  db,
  getPreference,
  type ArticleContentRow,
  type ArticleRow,
  type EditionRow,
} from "../db/preflightDb";
import { normalizePersonalWpm, scaleReadMinutes } from "./readingSpeed";
import { readTriageMap, type TriageValue } from "./triage";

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
  /**
   * T13a-b-b — this story's minutes at the traveller's own measured pace.
   *
   * Every view built by `getEditionView()` carries it, so the masthead, the
   * chapter split and the Length filter all read one number. It stays optional
   * because the Saved library can hand the reader a bare article/content pair
   * that never went through an edition view; `readMinutesOf()` falls back to
   * the packed estimate for those.
   */
  readMinutes?: number;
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
  /**
   * The magazine's front page: the newest story carrying a packer-verified
   * `heroImage`, so the cover is a real photo instead of a flat block while a
   * picture sits one card down. Falls back to the newest story with a body
   * (Text-only / Image-lite flights) and then to the newest story at all.
   */
  cover: EditionStory | null;
  totalReadMinutes: number;
  remainingMinutes: number;
  readCount: number;
  /**
   * T13a-b-b — the measured pace this view was priced with (`0` = the device
   * has not been calibrated, so every minute is still the packed estimate).
   */
  personalWpm: number;
  /**
   * False when the edition was packed by a build that did not store bodies yet
   * (a v1 database). The cover then asks for one repack instead of rendering
   * blank cards.
   */
  hasContent: boolean;
}

/** The story's reading time: priced by the view when it knew the pace. */
export function readMinutesOf(story: EditionStory): number {
  return story.readMinutes ?? story.content?.readMinutes ?? story.article.readMinutes ?? 0;
}

/**
 * Price one story at `personalWpm`. Uncalibrated (`0`) rounds the packed
 * estimate and therefore leaves today's numbers byte-identical.
 */
function priceStory(story: EditionStory, personalWpm: number): EditionStory {
  const base = story.content?.readMinutes ?? story.article.readMinutes ?? 0;
  const readMinutes = scaleReadMinutes(base, personalWpm);

  return story.readMinutes === readMinutes ? story : { ...story, readMinutes };
}

function publishedAtOf(story: EditionStory): number {
  const parsed = Date.parse(story.content?.publishedAt ?? "");
  return Number.isFinite(parsed) ? parsed : story.article.packedAt;
}

/** Newest first; ties keep a stable order so the cover never jumps around. */
function newestFirst(a: EditionStory, b: EditionStory): number {
  return publishedAtOf(b) - publishedAtOf(a) || a.article.id.localeCompare(b.article.id);
}

/**
 * Pick the front-page story.
 *
 * Issue — cover rotation: the cover must be one of the stories still waiting to
 * be read. Finishing the front page (or a repack that marks it read) rotates the
 * cover to the newest unread story that has a body, so a returning traveller
 * never opens the magazine on something they already finished.
 *
 * Within those unread stories a packer-verified photo (`heroImage`, never a raw
 * `imageUrls` claim) still outranks being newest — that is Issue #53: a text-only
 * headline must not sit on a flat block while a real picture waits one card down.
 * Once every story is read the photo-first fallback takes over, so an edition
 * that is entirely finished still has a front page.
 *
 * v2.1b — stories the traveller skipped are hidden from the front page. Accepts
 * the triage map, a set of skipped ids, or a predicate so the view builder and
 * the live Edition screen can both ask the same question. When every story is
 * skipped the cover is `null` (the screen owns its dedicated recovery state).
 */
export type CoverSkipFilter =
  | ReadonlySet<string>
  | Readonly<Record<string, TriageValue | null | undefined>>
  | ((articleId: string) => boolean);

function isCoverSkipped(articleId: string, skipped?: CoverSkipFilter): boolean {
  if (!skipped) return false;
  if (typeof skipped === "function") return skipped(articleId);
  if (skipped instanceof Set) return skipped.has(articleId);
  return (skipped as Record<string, TriageValue | null | undefined>)[articleId] === "skipped";
}

export function coverStoryOf(
  stories: EditionStory[],
  skipped?: CoverSkipFilter
): EditionStory | null {
  const visible = skipped
    ? stories.filter((story) => !isCoverSkipped(story.article.id, skipped))
    : stories;
  if (visible.length === 0) return null;

  const unread = visible.filter((story) => !story.article.isRead && story.content);
  const pool = unread.length > 0 ? unread : visible;

  return (
    pool.find((story) => Boolean(story.content?.heroImage)) ??
    pool.find((story) => story.content) ??
    visible[0] ??
    null
  );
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

    const [articles, contents, storedWpm] = await Promise.all([
      db.articles.where("editionId").equals(edition.id).toArray(),
      db.articleContent.where("editionId").equals(edition.id).toArray(),
      getPreference("personalWpm"),
    ]);

    // A hand-edited row is a claim, not a measurement: junk reads as today's
    // packing assumption instead of skewing the flight.
    const personalWpm = normalizePersonalWpm(storedWpm);

    const contentById = new Map(contents.map((content) => [content.id, content]));
    const stories: EditionStory[] = articles
      .map((article) =>
        priceStory({ article, content: contentById.get(article.id) ?? null }, personalWpm)
      )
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
      chapter.readMinutes += readMinutesOf(story);
      chapters.set(id, chapter);
    }

    const totalReadMinutes = stories.reduce((sum, story) => sum + readMinutesOf(story), 0);
    const remainingMinutes = stories
      .filter((story) => !story.article.isRead)
      .reduce((sum, story) => sum + readMinutesOf(story), 0);

    return {
      edition,
      stories,
      chapters: [...chapters.values()].sort((a, b) => b.count - a.count),
      cover: coverStoryOf(stories, readTriageMap()),
      totalReadMinutes,
      remainingMinutes,
      readCount: stories.filter((story) => story.article.isRead).length,
      personalWpm,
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
/** Give stories the thumbnails that arrived; the cover story stays the same one. */
export function patchEditionHeroes(
  view: EditionView,
  heroes: ReadonlyMap<string, string>
): EditionView {
  const stories = view.stories.map((story) => {
    const heroImage = heroes.get(story.article.id);
    return heroImage && story.content
      ? { ...story, content: { ...story.content, heroImage } }
      : story;
  });
  const cover = stories.find((story) => story.article.id === view.cover?.article.id);
  return { ...view, stories, cover: cover ?? view.cover };
}

export function patchEditionStory(
  view: EditionView,
  articleId: string,
  patch: Partial<
    Pick<
      ArticleRow,
      "isRead" | "isBookmarked" | "scrollProgress" | "scrollAnchor" | "lastReadAt"
    >
  >
): EditionView {
  const stories = view.stories.map((story) => {
    const next =
      story.article.id === articleId
        ? { ...story, article: { ...story.article, ...patch } }
        : story;

    // Re-price with the same pace the view loaded, so a patched cover can never
    // drift back to the packing estimate while the rest of the edition is priced.
    return priceStory(next, view.personalWpm);
  });

  return {
    ...view,
    stories,
    cover: coverStoryOf(stories, readTriageMap()),
    readCount: stories.filter((story) => story.article.isRead).length,
    remainingMinutes: stories
      .filter((story) => !story.article.isRead)
      .reduce((sum, story) => sum + readMinutesOf(story), 0),
  };
}

/**
 * T13a-b-b — re-price an already-loaded edition at a freshly measured pace.
 *
 * Called by the reader the moment a finished story calibrates the device, so the
 * masthead (hidden behind the reader) is already honest when the traveller closes
 * it. Pure and synchronous: no second IndexedDB read, and an unchanged pace
 * returns the very same view object.
 */
export function repriceEditionView(view: EditionView, personalWpm: number): EditionView {
  const pace = normalizePersonalWpm(personalWpm);
  if (pace === view.personalWpm) return view;

  const stories = view.stories.map((story) => priceStory(story, pace));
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
    chapter.readMinutes += readMinutesOf(story);
    chapters.set(id, chapter);
  }

  return {
    ...view,
    stories,
    chapters: [...chapters.values()].sort((a, b) => b.count - a.count),
    cover: coverStoryOf(stories, readTriageMap()),
    personalWpm: pace,
    totalReadMinutes: stories.reduce((sum, story) => sum + readMinutesOf(story), 0),
    remainingMinutes: stories
      .filter((story) => !story.article.isRead)
      .reduce((sum, story) => sum + readMinutesOf(story), 0),
  };
}

/**
 * Persist where in a story the traveller is.
 *
 * Called from a debounced scroll handler, so it must stay a single tiny row
 * write — never a rewrite of the 40 KB body in `articleContent`.
 */
export async function saveReadingPosition(
  articleId: string,
  position: Pick<ArticleRow, "scrollProgress" | "scrollAnchor" | "lastReadAt">
): Promise<void> {
  try {
    await db.articles.update(articleId, position);
  } catch {
    // Blocked storage: the reader still resumes within this session.
  }
}

/** The story someone is in the middle of: the last one scrolled, not finished. */
export function storyToContinue(stories: readonly EditionStory[]): EditionStory | null {
  let latest: EditionStory | null = null;
  for (const story of stories) {
    const { isRead, scrollProgress, lastReadAt = 0 } = story.article;
    if (isRead || !story.content || lastReadAt === 0) continue;
    if (scrollProgress <= 0.02 || scrollProgress >= 0.98) continue;
    if (!latest || lastReadAt > (latest.article.lastReadAt ?? 0)) latest = story;
  }
  return latest;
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
 * T5b — Keep a link for after landing instead of letting it die mid-flight.
 *
 * Only the URL, its visible label and the story it came from are stored: no
 * cookies, no referrer, nothing that identifies the reader.
 */
export async function queueLink(input: {
  url: string;
  title: string;
  fromArticleId?: string;
  fromTitle?: string;
}): Promise<"saved" | "already" | null> {
  try {
    // Tapping the same link again must not list it twice.
    if ((await db.queuedLinks.filter((row) => row.url === input.url).count()) > 0) return "already";
    await db.queuedLinks.add({
      url: input.url,
      title: input.title.slice(0, 200),
      fromArticleId: input.fromArticleId,
      fromTitle: input.fromTitle,
      savedAt: Date.now(),
    });
    return "saved";
  } catch {
    return null;
  }
}

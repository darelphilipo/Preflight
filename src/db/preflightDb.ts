import Dexie, { type Table } from "dexie";
import type { SoundscapeId } from "../lib/ambientAudio";
import type { GalleryEntry } from "../lib/gallery";
import type { Theme } from "../lib/theme";

/**
 * T2b — Local-first persistence.
 *
 * Everything Preflight knows about a traveller lives in ONE IndexedDB database
 * (`preflight-db`), on their own device. There is no account, no server copy and
 * no sync: the database is the product.
 *
 * Indexing rules worth remembering (IndexedDB only accepts number / string /
 * Date / ArrayBuffer / array keys):
 *  - booleans (`isOffline`, `isRead`, `isBookmarked`, `isDismissed`,
 *    `verifiedOffline`) are stored but never indexed,
 *  - `props` is an object and is never indexed,
 *  - `synced` is therefore stored as `0 | 1` so it *can* be indexed cheaply.
 */

export const DB_NAME = "preflight-db";

export type FlightMinutes = 60 | 180 | 360;
export type EditionStatus = "packing" | "ready" | "partial" | "failed";
export type FontFamily = "serif" | "sans";
/** T16a+c-a — the reader's line-spacing choice from the `Aa` popover. */
export type ReaderLineSpacing = "compact" | "calm" | "airy";
/**
 * T16a+c-b — what the reader bar's progress pill says: the time still to read
 * (`~12m left`) or the share of the story already read (`48% read`).
 */
export type ReaderProgressMode = "remaining" | "percent";
/**
 * T19b-d-a — the picture viewer's zoom level. Remembered because a traveller
 * who had to zoom a jet-engine diagram once will need it again on the next
 * picture, and re-tapping `1x → 2x` on every diagram is friction in a cabin.
 */
export type ReaderImageZoom = 1 | 2;
/** `fewer` keeps a story's first six photos; `lite` is text only. */
export type ImageMode = "full" | "fewer" | "lite";

/** A single `preferences` row. Values are typed through the `Preferences` map. */
export interface PreferenceRow {
  key: string;
  value: unknown;
  updatedAt: number;
}

/**
 * Whether the traveller's own feeds ride along with the chosen topics.
 * `only` records that every catalog topic was deliberately switched off, which
 * an empty `selectedTopics` cannot say: that is also what a first visit has.
 */
export type MyFeedsMode = "on" | "off" | "only";

export interface Preferences {
  selectedTopics: string[];
  myFeedsMode: MyFeedsMode;
  flightMinutes: FlightMinutes;
  theme: Theme;
  fontFamily: FontFamily;
  fontSize: number;
  /** T16a+c-a: the `Aa` popover's line spacing, applied to the story body. */
  readerLineSpacing: ReaderLineSpacing;
  /** T16a+c-b: the bar pill's unit — time left by default, percent on request. */
  readerProgressMode: ReaderProgressMode;
  /** T19b-d-a: the picture viewer's zoom, remembered across pictures/flights. */
  readerImageZoom: ReaderImageZoom;
  imageMode: ImageMode;
  analyticsOptOut: boolean;
  /** T4: "Hide read" keeps its position between visits. */
  hideRead: boolean;
  /** T6b-c: the iOS "Add to Home Screen" tip was dismissed for good. */
  iosTipDismissed: boolean;
  /**
   * T12c: Wind Down remembers the sound the traveller fell asleep to, so
   * reopening it (or coming back the next night) does not start from scratch.
   */
  windDownSoundscape: SoundscapeId;
  /** T12c: Wind Down volume as a 0–1 fraction (the slider shows `× 100`). */
  windDownVolume: number;
  /**
   * T13a: the traveller's measured reading pace, in words per minute.
   * `0` means "not calibrated yet" and every estimate falls back to
   * `DEFAULT_WPM`. Written only from `computeWpm()` samples, and always read
   * through `normalizePersonalWpm()` so a hand-edited row cannot skew a flight.
   */
  personalWpm: number;
  /** T13a: the newest few pace samples, so the stored pace is a rolling median. */
  personalWpmSamples: number[];
}

/** Defaults match the calm, text-first baseline the boarding card starts from. */
export const DEFAULT_PREFERENCES: Preferences = {
  selectedTopics: [],
  myFeedsMode: "on",
  flightMinutes: 60,
  theme: "light",
  fontFamily: "serif",
  fontSize: 18,
  readerLineSpacing: "calm",
  readerProgressMode: "remaining",
  readerImageZoom: 1,
  imageMode: "full",
  analyticsOptOut: false,
  hideRead: false,
  iosTipDismissed: false,
  windDownSoundscape: "cabin-rain",
  windDownVolume: 0.7,
  personalWpm: 0,
  personalWpmSamples: [],
};

export interface EditionRow {
  id: string;
  packedAt: number;
  flightMinutes: FlightMinutes;
  totalBytes: number;
  articleCount: number;
  verifiedImageCount: number;
  status: EditionStatus;
  /**
   * Catalog-relative image paths this edition owns (not indexed — only the
   * packer's Cache Storage pruning reads it).
   */
  imageUrls?: string[];
  /**
   * T9a: the verified photo-gallery entries for this flight (not indexed).
   * Only photos whose WebP really reached Cache Storage are recorded, so the
   * spread can never render a broken frame offline.
   */
  gallery?: GalleryEntry[];
  /** Gallery photos still to be saved in the background (`photoBackfill.ts`). */
  pendingGallery?: GalleryEntry[];
}

/** A place in a story: a paragraph or photo, and how far into it. */
export interface ReadingAnchor {
  /** Position among the body's blocks; -1 is the headline area. */
  block: number;
  /** Share of the block already read (pixels from the top when `block` is -1). */
  offset: number;
  /** How many blocks the body had, to notice a changed story. */
  blocks: number;
}

export interface ArticleRow {
  id: string;
  editionId: string;
  topicId: string;
  readMinutes: number;
  isRead: boolean;
  scrollProgress: number;
  /** Not indexed, and absent until the story has been scrolled. */
  scrollAnchor?: ReadingAnchor;
  /** When the reading position last changed (not indexed). */
  lastReadAt?: number;
  isBookmarked: boolean;
  /**
   * Legacy T8b-b field. The dismiss control was removed in favour of
   * **Mark read** + **Hide read**, but existing rows keep the column so an
   * upgrade can never leave a story stranded behind a flag with no way back;
   * the Edition view no longer reads it.
   */
  isDismissed: boolean;
  verifiedOffline: boolean;
  verifiedImageCount: number;
  /** Photos still to be saved in the background (not indexed). */
  pendingImages?: string[];
  /** The story's own thumbnail, when it is one of `pendingImages`. */
  pendingHero?: string | null;
  packedAt: number;
}

/**
 * T4a — The readable body of one packed story.
 *
 * Kept apart from `articles` on purpose: `articles` holds the tiny, frequently
 * rewritten *reading state* (scroll position, read/bookmark flags), while this
 * table holds the large immutable payload (HTML, excerpt, hero image). A reader
 * that debounce-saves `scrollProgress` must never rewrite a 40 KB article body.
 */
export interface ArticleContentRow {
  id: string;
  editionId: string;
  topicId: string;
  topicName: string;
  title: string;
  /** Stable feed slug (e.g. `wikipedia`). Never a URL or a reader identifier. */
  sourceId?: string;
  sourceName: string;
  byline?: string;
  publishedAt: string;
  url: string;
  excerpt?: string;
  html: string;
  heroImage?: string | null;
  imageUrls?: string[];
  wordCount: number;
  readMinutes: number;
  /** Lowercased haystack for instant on-device search (never indexed). */
  searchText: string;
}

export interface HighlightRow {
  id?: number;
  articleId: string;
  text: string;
  note?: string;
  createdAt: number;
  /** The story it came from, kept here because the story itself may leave. */
  storyTitle?: string;
  storySource?: string;
}

export interface QueuedLinkRow {
  id?: number;
  url: string;
  title: string;
  fromArticleId?: string;
  /** Title of that story, kept here because the story itself may leave. */
  fromTitle?: string;
  savedAt: number;
}

/** Zero-PII value types only — see `sanitizeAnalyticsProps` in `lib/analytics.ts`. */
export type AnalyticsPropValue = string | number | boolean | null;

/**
 * T10a — one back-of-the-magazine puzzle board.
 *
 * `board` is a compact string (`.` empty, `s` sun, `m` moon) so a tap writes a
 * few bytes instead of an object graph. `seed` identifies the generated board,
 * which is what makes "New board" a different puzzle and a reload the same one.
 */
export interface PuzzleStateRow {
  /** Puzzle type, e.g. `tango`. One row per puzzle. */
  id: string;
  seed: string;
  board: string;
  solved: boolean;
  startedAt: number;
  updatedAt: number;
}

export interface AnalyticsEventRow {
  id?: number;
  name: string;
  viewport: string;
  isOffline: boolean;
  props: Record<string, AnalyticsPropValue>;
  createdAt: number;
  synced: 0 | 1;
}

export class PreflightDatabase extends Dexie {
  declare preferences: Table<PreferenceRow, string>;
  declare editions: Table<EditionRow, string>;
  declare articles: Table<ArticleRow, string>;
  declare articleContent: Table<ArticleContentRow, string>;
  declare highlights: Table<HighlightRow, number>;
  declare queuedLinks: Table<QueuedLinkRow, number>;
  declare analyticsQueue: Table<AnalyticsEventRow, number>;
  declare puzzles: Table<PuzzleStateRow, string>;

  constructor() {
    super(DB_NAME);

    this.version(1).stores({
      preferences: "key",
      editions: "id, packedAt, flightMinutes, status",
      articles: "id, editionId, topicId, packedAt",
      highlights: "++id, articleId, createdAt",
      queuedLinks: "++id, fromArticleId, savedAt",
      analyticsQueue: "++id, name, viewport, createdAt, synced",
    });

    // T4a: story bodies for the magazine cover + instant offline search. Dexie
    // merges this with the v1 stores, so an existing device upgrades in place
    // (older editions simply have no content rows and are re-packed on demand).
    this.version(2).stores({
      articleContent: "id, editionId, topicId",
    });

    // T8b-b: dismissed stories were one more boolean on the existing `articles`
    // row, so no index changes. The dismiss UI is gone but the column is kept
    // for existing rows, so this version stays as a harmless backfill on a
    // device that upgraded with an edition already on it.
    this.version(3)
      .stores({})
      .upgrade((transaction) =>
        transaction
          .table("articles")
          .toCollection()
          .modify((row: { isDismissed?: boolean }) => {
            if (typeof row.isDismissed !== "boolean") row.isDismissed = false;
          })
      );

    // T10a: one row per back-of-the-magazine puzzle. A brand-new table, so the
    // upgrade is purely additive — an existing edition, its bookmarks and the
    // analytics queue are untouched.
    this.version(4).stores({
      puzzles: "id, updatedAt",
    });
  }
}

export const db = new PreflightDatabase();

function cloneDefault<T>(value: T): T {
  return typeof structuredClone === "function" ? structuredClone(value) : value;
}

/**
 * Read one preference, falling back to its documented default.
 *
 * IndexedDB can be *blocked* rather than merely empty (Safari private mode, a
 * third-party-cookie-style storage lockdown, an evicted database mid-session).
 * These helpers are called from render paths, so a storage failure must degrade
 * to the documented default instead of throwing an unhandled rejection.
 */
export async function getPreference<K extends keyof Preferences>(
  key: K
): Promise<Preferences[K]> {
  try {
    const row = await db.preferences.get(key);
    if (!row) return cloneDefault(DEFAULT_PREFERENCES[key]);
    return row.value as Preferences[K];
  } catch {
    return cloneDefault(DEFAULT_PREFERENCES[key]);
  }
}

/**
 * Persist one preference. Never throws into the caller's render path: a blocked
 * database simply means the choice applies to this session only.
 */
export async function setPreference<K extends keyof Preferences>(
  key: K,
  value: Preferences[K]
): Promise<void> {
  try {
    await db.preferences.put({ key, value, updatedAt: Date.now() });
  } catch {
    // Blocked / read-only storage: keep the in-memory choice, drop the write.
  }
}

/** Read every preference at once, merged over the defaults. */
export async function getPreferences(): Promise<Preferences> {
  const merged = cloneDefault(DEFAULT_PREFERENCES);

  try {
    const rows = await db.preferences.toArray();

    for (const { key, value } of rows) {
      if (Object.hasOwn(merged, key)) {
        (merged as unknown as Record<string, unknown>)[key] = value;
      }
    }
  } catch {
    return merged;
  }

  return merged;
}

export default db;

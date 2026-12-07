/**
 * Types for the pure Wikipedia curiosity-read helpers used by
 * `scripts/build-feeds.mjs`. The E2E suite imports the module directly to prove
 * the normaliser without a deploy or network access.
 */

export declare const CURIOSITY_API_URL: string;
export declare const CURIOSITY_SOURCE_NAME: string;
export declare const CURIOSITY_TOPIC_ID: string;
export declare const CURIOSITY_TOPIC_NAME: string;
export declare const CURIOSITY_MAX_ARTICLES: number;
export declare const CURIOSITY_MAX_DAYS: number;
export declare const CURIOSITY_DEFAULT_DAYS: number;
export declare const CURIOSITY_MAX_TITLE_CHARS: number;
export declare const CURIOSITY_MAX_EXCERPT_CHARS: number;
export declare const CURIOSITY_MIN_WORDS: number;
export declare const CURIOSITY_MAX_WORDS: number;

export declare function isCuriosityTooLong(wordCount: unknown): boolean;

export declare type CuriosityKind = "featured" | "onthisday";

export declare interface RawCuriosityItem {
  title: string;
  url: string;
  summary: string;
  imageSrc: string;
  kind: CuriosityKind;
  year: number;
  publishedAt: string;
}

export declare interface CuriosityTopic {
  id: string;
  name: string;
}

export declare interface CuriosityTopicPayload {
  generatedAt: string;
  topic: CuriosityTopic;
  articles: unknown[];
}

export declare interface CuriosityIndexEntry {
  id: string;
  name: string;
  articleCount: number;
  wordCount: number;
  estimatedBytes: number;
  regions: Record<
    string,
    { articleCount: number; estimatedBytes: number; wordCount?: number }
  >;
  file: string;
}

export declare function curiosityDayKey(value: string | Date): string;
export declare function curiosityDayKeys(
  endDate: string | Date,
  count?: number
): string[];
export declare function curiosityFeedUrl(day: string | Date): string;
export declare function curiosityArticleUrl(title: string): string;
export declare function curiosityArticleHtmlUrl(title: string): string;
export declare function curiosityTitle(value: string): string;
export declare function curiosityExcerpt(value: string): string;
export declare function isFeaturedPayload(payload: unknown): boolean;
/**
 * The declared chapter cap: `maxArticles` first, then the older `maxItems`,
 * then `CURIOSITY_MAX_ARTICLES`.
 */
export declare function resolveCuriosityLimit(settings?: {
  maxArticles?: unknown;
  maxItems?: unknown;
} | null): number;
export declare function pickCuriosityItems(
  payload: unknown,
  options?: { day?: string | Date; maxItems?: number }
): RawCuriosityItem[];
export declare function curiosityTopicPayload(
  articles: unknown[],
  generatedAt: string
): CuriosityTopicPayload;
export declare function curiosityIndexEntry(articles: unknown[]): CuriosityIndexEntry;

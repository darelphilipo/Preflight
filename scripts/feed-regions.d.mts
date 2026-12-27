/**
 * Types for the feed-level regional targeting helpers used by
 * `scripts/build-feeds.mjs`. The E2E suite imports the module directly so the
 * schema is proven without a deploy or network access.
 */

export declare const REGION_CODES: ReadonlyArray<
  "IN" | "US" | "UK" | "EU" | "AU" | "CA" | "APAC" | "global"
>;

export declare function normalizeRegions(
  value: unknown
): Array<"IN" | "US" | "UK" | "EU" | "AU" | "CA" | "APAC" | "global"> | undefined;

export declare function regionFields(feed: { regions?: unknown } | null | undefined): {
  regions?: Array<"IN" | "US" | "UK" | "EU" | "AU" | "CA" | "APAC" | "global">;
};

export interface TopicStats {
  articleCount: number;
  wordCount: number;
  estimatedBytes: number;
  extraPhotoBytes: number;
  regions: Record<
    "IN" | "US" | "UK" | "EU" | "AU" | "CA" | "APAC" | "global",
    { articleCount: number; wordCount: number; estimatedBytes: number; extraPhotoBytes: number }
  >;
}

export declare function summariseTopicStats(
  articles: Array<{
    regions?: string[];
    wordCount?: number;
    estimatedBytes?: number;
    extraPhotoBytes?: number;
  }> | null | undefined
): TopicStats;

/** One line per story, newest first: `id words bytes extra-photo-bytes regions`. */
export declare function storySizesOf(
  articles: ReadonlyArray<{
    id: string;
    publishedAt: string;
    regions?: string[];
    wordCount?: number;
    estimatedBytes?: number;
    extraPhotoBytes?: number;
  }>
): string[];

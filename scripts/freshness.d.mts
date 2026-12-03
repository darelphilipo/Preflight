/**
 * Types for the pure freshness-cap helpers used by `scripts/build-feeds.mjs`.
 * The E2E suite imports the module directly to prove the policy without a
 * deploy or network access.
 */

export declare const NEWS_TOPIC_MAX_AGE_DAYS: Readonly<Record<string, number>>;

export declare function parsePublishedMs(value: unknown): number | null;

export declare function resolveMaxAgeDays(topic: {
  id?: string;
  maxAgeDays?: number | null | false;
} | null | undefined): number | null;

export declare function isStaleArticle(
  publishedAt: unknown,
  maxAgeDays: number | null | undefined,
  now?: number | string | Date
): boolean;

export declare function countStaleArticles(
  items:
    | ReadonlyArray<
        string | { publishedAt?: unknown; published?: unknown } | null | undefined
      >
    | null
    | undefined,
  maxAgeDays: number | null | undefined,
  now?: number | string | Date
): number;

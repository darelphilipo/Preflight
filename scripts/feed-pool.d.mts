/**
 * Types for the pure feed worker-pool helpers used by
 * `scripts/build-feeds.mjs`. The E2E suite imports the module directly to prove
 * concurrency, ordering and budget safety without a deploy or network access.
 */

export declare const FEED_CONCURRENCY: number;

export declare const GALLERY_CONCURRENCY: number;

export declare function resolveConcurrency(
  requested: unknown,
  total: unknown,
  fallback?: number
): number;

export declare function runPool<T, R>(
  items: readonly T[] | null | undefined,
  worker: (item: T, index: number) => R | Promise<R>,
  concurrency?: number
): Promise<R[]>;

export declare function flattenFeedJobs<
  Feed extends { id: string },
  Topic extends { id: string; feeds: readonly Feed[] }
>(topics: readonly Topic[] | null | undefined): Array<{ topic: Topic; feed: Feed }>;

export declare function collectTopicArticles<Article>(
  topics: readonly { id: string }[] | null | undefined,
  jobs: readonly { topic: { id: string } }[] | null | undefined,
  results:
    | readonly (
        | { articles?: Article[]; staleDropped?: number }
        | null
        | undefined
      )[]
    | null
    | undefined
): { buckets: Map<string, Article[]>; stale: Map<string, number> };

export declare function sortNewestFirst<Article extends { publishedAt?: string }>(
  articles: readonly Article[] | null | undefined
): Article[];

export declare type BudgetState = {
  maxBytes: number;
  usedBytes: number;
  seen: Map<string, number>;
  pending: Map<string, Promise<unknown>>;
};

export declare function createBudgetState(maxBytes: unknown): BudgetState;

export declare function reserveBudget(state: BudgetState, bytes: unknown): boolean;

export declare function releaseBudget(state: BudgetState, bytes: unknown): void;

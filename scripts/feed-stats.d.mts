/** Types for the per-feed run statistics behind the weekly Feed QA report. */

export declare const FEED_STATS_FILE: string;
export declare const STATS_DAYS: number;
export declare const MIN_PROBLEM_DAYS: number;
export declare const SKIP_KINDS: readonly string[];

export interface FeedTally {
  failed: boolean;
  photosFailed: number;
  pagesFailed: number;
  lost: number;
  skips: Record<string, number>;
  dates: string[];
}
export interface StatsArticle {
  wordCount?: number;
  imageUrls?: string[];
  estimatedBytes?: number;
}
export interface FeedStats {
  version: number;
  feeds: Record<string, Record<string, number[]>>;
}
export interface FeedTrend {
  key: string;
  runs: number;
  foundPerRun: number;
  keptPerRun: number;
  words: number;
  thinDays: number;
  emptyDays: number;
  onlyOld: boolean;
  photos: number;
  bytesPerRun: number;
  photosFailed: number;
  pagesFailed: number;
  problems: string[];
}
export interface FeedAssessment {
  days: number;
  runs: number;
  feeds: FeedTrend[];
}

export declare function skipKind(reason?: string): string;
export declare function createTally(): FeedTally;
export declare function countSkip(tally: FeedTally, reason: string, pageFailed?: boolean): void;
export declare function parseFeedStats(value: unknown): FeedStats;
export declare function recordBuild(
  stats: FeedStats,
  results: ReadonlyArray<{ key: string; tally: FeedTally; articles: StatsArticle[] }>,
  now?: number
): FeedStats;
export declare function recordFilterDrops(
  stats: FeedStats,
  drops: ReadonlyArray<{ key: string; reason: string; article?: StatsArticle }>,
  now?: number
): FeedStats;
export declare function readFeedStats(dataDir: string): Promise<FeedStats>;
export declare function writeFeedStats(dataDir: string, stats: FeedStats): Promise<void>;
export declare function assessFeeds(stats: FeedStats, now?: number): FeedAssessment;
export declare function isDeadFeed(trend: FeedTrend | undefined, historyDays: number): boolean;
export declare function isQuietFeed(ownTrend: FeedTrend | undefined): boolean;
export declare function formatFeedTrends(assessment: FeedAssessment, unread?: string): string[];

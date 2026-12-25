import { useMemo, useSyncExternalStore } from "react";
import type { CustomFeedFetchResult } from "./customFeedFetcher";
import { readCustomFeeds, type CustomFeed } from "./customFeeds";
import { FEED_PHOTO_ESTIMATE_BYTES } from "./feedPhotos";
import type { EstimateTopic } from "./flightPacker";

/**
 * How much reading each of the traveller's own feeds held last time it was read.
 *
 * Catalog chapters ship their totals in `index.json`; a personal feed has no
 * such index. So the size is noted whenever a feed is fetched anyway (when it is
 * added, and on every download) and the boarding card's estimate reads it back
 * without making a request of its own. Lives under the `preflight:` prefix, so a
 * full reset clears it with everything else.
 */

export interface CustomFeedStats {
  stories: number;
  words: number;
  bytes: number;
  /** Stories that come with a photo. */
  photos: number;
}

type StatsMap = Record<string, CustomFeedStats>;

export const CUSTOM_FEED_STATS_STORAGE_KEY = "preflight:customFeedStats";

const listeners = new Set<() => void>();

function readRawStats(): string {
  try {
    return localStorage.getItem(CUSTOM_FEED_STATS_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : null;
}

export function parseCustomFeedStats(raw: string): StatsMap {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};

    const stats: StatsMap = {};
    for (const [url, entry] of Object.entries(parsed as Record<string, unknown>)) {
      const row = (entry ?? {}) as Partial<Record<keyof CustomFeedStats, unknown>>;
      const stories = count(row.stories);
      const words = count(row.words);
      const bytes = count(row.bytes);
      if (stories === null || words === null || bytes === null) continue;
      stats[url] = { stories, words, bytes, photos: count(row.photos) ?? 0 };
    }
    return stats;
  } catch {
    return {};
  }
}

/** Note the size of every feed that answered; a failed one keeps its last size. */
export function recordCustomFeedStats(results: readonly CustomFeedFetchResult[]): void {
  const saved = new Set(readCustomFeeds().map((feed) => feed.url));
  const stats = parseCustomFeedStats(readRawStats());

  for (const { feed, ok, articles } of results) {
    if (!ok) continue;
    stats[feed.url] = {
      stories: articles.length,
      words: articles.reduce((sum, article) => sum + (article.wordCount || 0), 0),
      bytes: articles.reduce((sum, article) => sum + (article.estimatedBytes || 0), 0),
      photos: articles.filter((article) => article.feedPhoto).length,
    };
  }
  // A deleted feed leaves nothing behind.
  for (const url of Object.keys(stats)) {
    if (!saved.has(url)) delete stats[url];
  }

  try {
    localStorage.setItem(CUSTOM_FEED_STATS_STORAGE_KEY, JSON.stringify(stats));
  } catch {
    return; // Blocked storage only costs the estimate its precision.
  }
  for (const listener of [...listeners]) listener();
}

/**
 * The enabled feeds as one estimate chapter, or `null` while none of them has
 * been read yet. A feed that has not been read (an OPML import, say) is counted
 * at the average of the ones that have.
 */
export function customFeedsEstimateTopic(
  feeds: readonly Pick<CustomFeed, "url">[],
  stats: StatsMap,
  withPhotos: boolean
): EstimateTopic | null {
  const known = feeds.flatMap((feed) =>
    Object.hasOwn(stats, feed.url) ? [stats[feed.url]] : []
  );
  if (known.length === 0) return null;

  const scale = feeds.length / known.length;
  const total = (key: keyof CustomFeedStats) =>
    Math.round(known.reduce((sum, entry) => sum + entry[key], 0) * scale);

  return {
    articleCount: total("stories"),
    wordCount: total("words"),
    estimatedBytes:
      total("bytes") + (withPhotos ? total("photos") * FEED_PHOTO_ESTIMATE_BYTES : 0),
    // Photos are already in or out here, so Text only must not discount them again.
    textOnly: true,
  };
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** React hook: the estimate chapter for these feeds, live as sizes are noted. */
export function useCustomFeedsEstimate(
  feeds: readonly Pick<CustomFeed, "url">[],
  withPhotos: boolean
): EstimateTopic | null {
  const raw = useSyncExternalStore(subscribe, readRawStats, () => "");
  return useMemo(
    () => customFeedsEstimateTopic(feeds, parseCustomFeedStats(raw), withPhotos),
    [feeds, raw, withPhotos]
  );
}


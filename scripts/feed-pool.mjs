/**
 * T22 — feed-level worker pool.
 *
 * `scripts/build-feeds.mjs` used to fetch one feed at a time, so ~90 sources
 * made `npm run sync:feeds` a multi-minute crawl. This module flattens the
 * `(topic, feed)` pairs and runs up to `FEED_CONCURRENCY` *different* feeds at
 * once. Articles and images stay sequential inside one feed, so no single
 * publisher (or host) ever sees two of our requests at the same moment.
 *
 * The photo gallery keeps its own smaller pool (`GALLERY_CONCURRENCY`) because
 * every request there hits the same Wikimedia host.
 *
 * Pure, dependency-free and deterministic: `e2e/feed-concurrency.spec.ts`
 * drives it in Node with no network and no filesystem.
 */

/** How many different feeds may be in flight at once. */
export const FEED_CONCURRENCY = 5;

/** Wikimedia Commons is one host, so its own requests stay at two at most. */
export const GALLERY_CONCURRENCY = 2;

/**
 * Clamp a requested pool width to a sane lane count. Junk, zero and negative
 * values fall back to the default instead of stalling the pool.
 */
export function resolveConcurrency(requested, total, fallback = FEED_CONCURRENCY) {
  const requestedSize = Math.floor(Number(requested));
  const limit =
    Number.isFinite(requestedSize) && requestedSize > 0 ? requestedSize : fallback;
  const jobs = Math.max(0, Math.floor(Number(total)) || 0);
  return Math.max(1, Math.min(limit, jobs || 1));
}

/**
 * Run `worker(item, index)` for every item with at most `concurrency` in
 * flight, and return the results in **input order** — no matter which lane
 * finished first. A worker rejection propagates (the caller decides whether one
 * bad feed may fail the build).
 */
export async function runPool(items, worker, concurrency = FEED_CONCURRENCY) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];

  const results = new Array(list.length);
  const lanes = resolveConcurrency(concurrency, list.length);
  let cursor = 0;

  const lane = async () => {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= list.length) return;
      results[index] = await worker(list[index], index);
    }
  };

  await Promise.all(Array.from({ length: lanes }, () => lane()));
  return results;
}

/**
 * Flatten `config.topics` into `(topic, feed)` jobs in `feeds.json` order, so
 * the pool can schedule whole feeds instead of whole topics.
 */
export function flattenFeedJobs(topics) {
  const jobs = [];
  for (const topic of topics ?? []) {
    for (const feed of topic?.feeds ?? []) {
      jobs.push({ topic, feed });
    }
  }
  return jobs;
}

/**
 * Put every feed's articles back into its parent topic bucket. Buckets are
 * created in `config.topics` order (a Map keeps insertion order), so the index
 * and the per-topic files are written exactly as `feeds.json` declares them no
 * matter how the pool finished.
 */
export function collectTopicArticles(topics, jobs, results) {
  const buckets = new Map();
  const stale = new Map();

  for (const topic of topics ?? []) {
    buckets.set(topic.id, []);
    stale.set(topic.id, 0);
  }

  (jobs ?? []).forEach((job, index) => {
    const topicId = job?.topic?.id;
    const bucket = buckets.get(topicId);
    if (!bucket) return;
    const result = results?.[index];
    if (!result) return;
    if (Array.isArray(result.articles)) bucket.push(...result.articles);
    stale.set(topicId, stale.get(topicId) + (Number(result.staleDropped) || 0));
  });

  return { buckets, stale };
}

/** A copy of `articles` ordered newest-first (stable for equal timestamps). */
export function sortNewestFirst(articles) {
  return [...(articles ?? [])].sort(
    (a, b) => Date.parse(b?.publishedAt) - Date.parse(a?.publishedAt)
  );
}

/**
 * The shared image budget, now safe for concurrent lanes.
 *
 * `seen` maps an image hash to its packed byte size, `pending` deduplicates an
 * in-flight download of the same URL, and `usedBytes` is only ever changed
 * synchronously (see `reserveBudget`) so two lanes can never both spend the
 * last free megabyte.
 */
export function createBudgetState(maxBytes) {
  return {
    maxBytes: Math.max(0, Math.floor(Number(maxBytes) || 0)),
    usedBytes: 0,
    seen: new Map(),
    pending: new Map(),
  };
}

/**
 * Synchronously check-and-reserve `bytes`. There must be no `await` between the
 * check and the increment, which is exactly what this function guarantees.
 */
export function reserveBudget(state, bytes) {
  if (!state) return false;
  const size = Math.max(0, Math.ceil(Number(bytes) || 0));
  if (state.usedBytes + size > state.maxBytes) return false;
  state.usedBytes += size;
  return true;
}

/** Hand bytes back when a reserved image could not be written. */
export function releaseBudget(state, bytes) {
  if (!state) return;
  const size = Math.max(0, Math.ceil(Number(bytes) || 0));
  state.usedBytes = Math.max(0, state.usedBytes - size);
}

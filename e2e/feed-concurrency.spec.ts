import fs from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  FEED_CONCURRENCY,
  GALLERY_CONCURRENCY,
  collectTopicArticles,
  createBudgetState,
  flattenFeedJobs,
  releaseBudget,
  reserveBudget,
  resolveConcurrency,
  runPool,
  sortNewestFirst,
} from "../scripts/feed-pool.mjs";

/**
 * T22 — feed-level concurrency pool.
 *
 * `npm run sync:feeds` used to fetch ~90 sources one at a time. The builder now
 * runs up to `FEED_CONCURRENCY` *different* feeds at once, keeps every feed's
 * articles/images sequential, and writes its output in the exact `feeds.json`
 * order regardless of which lane finished first.
 *
 * Everything here is pure: the pool takes a plain async function, and the
 * grouping helpers take plain objects. No network, no build, no clock reads.
 * The builder's own wiring is asserted from source, the same way
 * `e2e/freshness.spec.ts` and `e2e/image-budget.spec.ts` gate their contracts.
 */

const ROOT = process.cwd();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test.describe("feed worker pool", () => {
  test("runs at most five feeds at once and keeps input order", async () => {
    // Deliberately out of order: the slowest item is first, so a naive
    // "return when finished" pool would scramble the results.
    const items = [40, 5, 25, 1, 12, 2, 18, 3, 9, 1, 6, 2];
    let active = 0;
    let peak = 0;

    const results = await runPool(items, async (ms, index) => {
      active += 1;
      peak = Math.max(peak, active);
      await sleep(ms);
      active -= 1;
      return `${index}:${ms}`;
    });

    expect(FEED_CONCURRENCY).toBe(5);
    // Five lanes start before any timer fires, so the peak is exactly five.
    expect(peak).toBe(5);
    // Input order, not completion order.
    expect(results).toEqual(items.map((ms, index) => `${index}:${ms}`));
    expect(active).toBe(0);

    // An explicit smaller pool is honoured (the gallery uses two lanes).
    let galleryPeak = 0;
    let galleryActive = 0;
    await runPool(
      [8, 8, 8, 8, 8],
      async () => {
        galleryActive += 1;
        galleryPeak = Math.max(galleryPeak, galleryActive);
        await sleep(4);
        galleryActive -= 1;
        return null;
      },
      GALLERY_CONCURRENCY
    );
    expect(GALLERY_CONCURRENCY).toBe(2);
    expect(galleryPeak).toBe(2);

    // Empty work never starts a lane, and a rejection is not swallowed.
    let calls = 0;
    expect(await runPool([], async () => {
      calls += 1;
      return 1;
    })).toEqual([]);
    expect(calls).toBe(0);
    await expect(
      runPool([1, 2], async () => {
        throw new Error("feed exploded");
      })
    ).rejects.toThrow("feed exploded");
  });

  test("clamps junk, zero and oversized pool widths", () => {
    expect(resolveConcurrency(5, 100)).toBe(5);
    expect(resolveConcurrency(2, 100)).toBe(2);
    // Never more lanes than jobs.
    expect(resolveConcurrency(5, 3)).toBe(3);
    expect(resolveConcurrency(5, 1)).toBe(1);
    // Junk, zero and negatives fall back to the default instead of stalling.
    for (const junk of [0, -4, Number.NaN, Infinity, "junk", null, undefined, {}]) {
      expect(resolveConcurrency(junk, 100), String(junk)).toBe(FEED_CONCURRENCY);
    }
    // Nothing to do still yields one safe lane.
    expect(resolveConcurrency(5, 0)).toBe(1);
  });

  test("flattens feeds.json into (topic, feed) jobs in declared order", async () => {
    const config = (await fs.readFile(path.join(ROOT, "feeds.json"), "utf-8")) as string;
    const parsed = JSON.parse(config) as {
      topics: { id: string; feeds: { id: string }[] }[];
    };

    const jobs = flattenFeedJobs(parsed.topics);
    const expected = parsed.topics.flatMap((topic) =>
      topic.feeds.map((feed) => `${topic.id}/${feed.id}`)
    );

    // Every feed appears exactly once, in the order the config declares it.
    expect(jobs.map((job) => `${job.topic.id}/${job.feed.id}`)).toEqual(expected);
    expect(jobs).toHaveLength(expected.length);
    // A real build has far more feeds than the pool has lanes.
    expect(jobs.length).toBeGreaterThan(FEED_CONCURRENCY);

    expect(flattenFeedJobs([])).toEqual([]);
    expect(flattenFeedJobs(undefined)).toEqual([]);
    expect(flattenFeedJobs([{ id: "empty", feeds: [] }])).toEqual([]);
  });

  test("groups articles back into config topic order with per-topic stale counts", () => {
    const topics = [{ id: "world" }, { id: "tech" }, { id: "longreads" }];
    const jobs = [
      { topic: { id: "world" } },
      { topic: { id: "tech" } },
      { topic: { id: "world" } },
    ];
    const results = [
      {
        articles: [
          { id: "world-old", publishedAt: "2026-11-01T00:00:00.000Z" },
          { id: "world-new", publishedAt: "2026-11-30T00:00:00.000Z" },
        ],
        staleDropped: 1,
      },
      { articles: [{ id: "tech", publishedAt: "2026-11-20T00:00:00.000Z" }], staleDropped: 2 },
      { articles: [{ id: "world-mid", publishedAt: "2026-11-15T00:00:00.000Z" }] },
    ];

    const { buckets, stale } = collectTopicArticles(topics, jobs, results);

    // Map insertion order *is* the index order: feeds.json topics first.
    expect([...buckets.keys()]).toEqual(["world", "tech", "longreads"]);
    expect(
      sortNewestFirst(buckets.get("world") ?? []).map((article) => article.id)
    ).toEqual(["world-new", "world-mid", "world-old"]);
    expect(buckets.get("longreads")).toEqual([]);
    // Two world feeds add up, and a feed without a count contributes zero.
    expect(stale.get("world")).toBe(1);
    expect(stale.get("tech")).toBe(2);
    expect(stale.get("longreads")).toBe(0);

    // A result that never arrived cannot erase a chapter.
    const missing = collectTopicArticles(topics, jobs, [null, undefined, {}]);
    expect(missing.buckets.get("world")).toEqual([]);
    expect(missing.stale.get("tech")).toBe(0);
  });

  test("concurrent completion order never reorders the edition", async () => {
    const topics = [
      { id: "world", name: "World", feeds: [{ id: "alpha" }, { id: "beta" }] },
      { id: "tech", name: "Tech", feeds: [{ id: "gamma" }] },
    ];
    const jobs = flattenFeedJobs(topics);

    /** Pack the topics with a given per-lane delay, then read the output back. */
    const build = async (delays: number[]) => {
      const results = await runPool(
        jobs,
        async (_job, index) => {
          await sleep(delays[index] ?? 0);
          return {
            articles: [
              {
                id: `${jobs[index].feed.id}-${index}`,
                publishedAt:
                  index === 0 ? "2026-11-01T00:00:00.000Z" : "2026-11-30T00:00:00.000Z",
              },
            ],
            staleDropped: 0,
          };
        },
        FEED_CONCURRENCY
      );
      const { buckets } = collectTopicArticles(topics, jobs, results);
      return topics.map((topic) => ({
        id: topic.id,
        articles: sortNewestFirst(buckets.get(topic.id) ?? []).map((article) => article.id),
      }));
    };

    const forward = await build([0, 0, 0]);
    // The first feed now finishes last; the files must be byte-identical.
    const reversed = await build([40, 20, 0]);
    expect(reversed).toEqual(forward);
    expect(forward.map((topic) => topic.id)).toEqual(["world", "tech"]);
    expect(forward[0].articles).toEqual(["beta-1", "alpha-0"]);
  });

  test("the shared image budget cannot be overspent by concurrent lanes", async () => {
    const budget = createBudgetState(1000);
    expect(budget.maxBytes).toBe(1000);
    expect(budget.usedBytes).toBe(0);
    expect(budget.seen.size).toBe(0);
    // `pending` is what dedupes two lanes downloading the same picture.
    expect(budget.pending.size).toBe(0);

    expect(reserveBudget(budget, 600)).toBe(true);
    // 600 + 600 would pass the ceiling, so the second lane is refused.
    expect(reserveBudget(budget, 600)).toBe(false);
    expect(budget.usedBytes).toBe(600);
    // A failed write hands its bytes straight back.
    releaseBudget(budget, 600);
    expect(budget.usedBytes).toBe(0);
    expect(reserveBudget(budget, 1000)).toBe(true);
    expect(reserveBudget(budget, 1)).toBe(false);
    expect(budget.usedBytes).toBe(1000);

    // Four lanes racing for 100 bytes: only 60 + 40 may win, never 120.
    const shared = createBudgetState(100);
    const grants = await Promise.all(
      [60, 60, 40, 40].map(async (bytes) => {
        await Promise.resolve();
        return reserveBudget(shared, bytes);
      })
    );
    expect(grants.filter(Boolean)).toHaveLength(2);
    expect(shared.usedBytes).toBeLessThanOrEqual(100);

    // A zero-byte cap refuses everything, and junk never throws.
    const empty = createBudgetState(0);
    expect(reserveBudget(empty, 1)).toBe(false);
    expect(createBudgetState(Number.NaN).maxBytes).toBe(0);
    expect(releaseBudget(empty, 50)).toBeUndefined();
    expect(empty.usedBytes).toBe(0);
  });

  test("`build-feeds.mjs` schedules feeds through the pool, gallery first", async () => {
    const builder = await fs.readFile(
      path.join(ROOT, "scripts", "build-feeds.mjs"),
      "utf-8"
    );

    expect(builder).toContain('from "./feed-pool.mjs"');
    expect(builder).toContain("FEED_CONCURRENCY");
    expect(builder).toContain("GALLERY_CONCURRENCY");
    expect(builder).toContain("runPool(");
    expect(builder).toContain("flattenFeedJobs(config.topics)");
    expect(builder).toContain("collectTopicArticles(config.topics, feedJobs, feedResults)");
    expect(builder).toContain("sortNewestFirst(");
    expect(builder).toContain("createBudgetState(");

    // Order: the finite gallery reserves its images, then the feed pool runs,
    // then curiosity is built cleanly afterwards.
    const galleryAt = builder.indexOf("await buildGallery(");
    const poolAt = builder.indexOf("flattenFeedJobs(config.topics)");
    const curiosityAt = builder.indexOf("await buildCuriosity(");
    expect(galleryAt).toBeGreaterThan(-1);
    expect(poolAt).toBeGreaterThan(galleryAt);
    expect(curiosityAt).toBeGreaterThan(poolAt);

    // One feed's articles and images stay sequential: the topic loop no longer
    // owns a `for (const feed …)` fetch of its own.
    expect(builder).not.toContain("for (const feed of topic.feeds) {");
    expect(builder).toContain("async function processFeed(");
    expect(builder).toContain("return await processFeed(job");

    // Budget safety: the reservation is synchronous and lands before the write,
    // and an identical in-flight image is shared instead of re-downloaded.
    const reserveAt = builder.indexOf("reserveBudget(budgetState, outBuf.byteLength)");
    const writeAt = builder.indexOf("await fs.writeFile(diskPath, outBuf)");
    expect(reserveAt).toBeGreaterThan(-1);
    expect(writeAt).toBeGreaterThan(reserveAt);
    expect(builder).toContain("budgetState.pending?.get(hash)");
    expect(builder).toContain("releaseBudget(budgetState, outBuf.byteLength)");
  });
});

import { expect, test } from "@playwright/test";
import {
  STATS_DAYS,
  assessFeeds,
  countSkip,
  createTally,
  formatFeedTrends,
  isDeadFeed,
  isQuietFeed,
  parseFeedStats,
  recordBuild,
  recordFilterDrops,
  skipKind,
  type FeedStats,
} from "../scripts/feed-stats.mjs";
import { storySkipReason } from "../scripts/skip-rules.mjs";

/** Per-feed run statistics and the weekly reading of them (pure Node). */

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-28T04:17:00Z");
const KEY = "world/npr-news";

interface Run {
  words?: number;
  photos?: number;
  kept?: number;
  skips?: string[];
  lost?: number;
  failed?: boolean;
  /** Days before the run of the newest post, then the spacing of the rest. */
  newest?: number;
  spacing?: number;
}

function addRun(stats: FeedStats, at: number, run: Run, key = KEY) {
  const tally = createTally();
  tally.failed = run.failed ?? false;
  for (const reason of run.skips ?? []) countSkip(tally, reason);
  for (let i = 0; i < (run.lost ?? 0); i += 1) countSkip(tally, "too short, needs 120 words", true);
  if (!run.failed) {
    tally.dates = [0, 1, 2, 3].map((step) =>
      new Date(at - ((run.newest ?? 0) + step * (run.spacing ?? 1)) * DAY).toISOString()
    );
  }
  const articles = Array.from({ length: run.failed ? 0 : (run.kept ?? 6) }, () => ({
    wordCount: run.words ?? 600,
    imageUrls: Array.from({ length: run.photos ?? 1 }, (_, i) => `./data/images/${i}.webp`),
    estimatedBytes: 100_000,
  }));
  return recordBuild(stats, [{ key, tally, articles }], at);
}

/** Four runs a day; `runOf(daysAgo, runOfDay)` describes each. */
function history(days: number, runOf: (daysAgo: number, run: number) => Run) {
  let stats = parseFeedStats(null);
  for (let ago = days - 1; ago >= 0; ago -= 1) {
    for (let run = 0; run < 4; run += 1) {
      stats = addRun(stats, NOW - ago * DAY - (3 - run) * 60_000, runOf(ago, run));
    }
  }
  return stats;
}

const problems = (stats: FeedStats) => assessFeeds(stats, NOW).feeds[0].problems.join("; ");

test("runs add up by day and old days are dropped", () => {
  const stats = history(STATS_DAYS + 5, () => ({}));
  expect(Object.keys(stats.feeds[KEY])).toHaveLength(STATS_DAYS);
  const { feeds, runs, days } = assessFeeds(stats, NOW);
  expect({ runs, days }).toEqual({ runs: 28, days: 7 });
  expect(feeds[0]).toMatchObject({ keptPerRun: 6, foundPerRun: 6, words: 600, photos: 1, problems: [] });
  expect(JSON.stringify(stats).length).toBeLessThan(4_000);
});

test("a feed that leaves feeds.json loses its history, and a broken file starts again", () => {
  const stats = addRun(history(3, () => ({})), NOW, {}, "world/other");
  expect(Object.keys(stats.feeds)).toEqual(["world/other"]);
  for (const bad of [null, "text", {}, { version: 99, feeds: {} }, { version: 1 }]) {
    expect(parseFeedStats(bad).feeds).toEqual({});
  }
});

test("every skip reason lands in the right group", () => {
  const cases = {
    "older than 2d": "old",
    "too short, needs 120 words": "short",
    "mostly links": "links",
    paywalled: "paywall",
    "no photo": "photo",
    "shopping post": "promo",
    "affiliate links disclosure": "promo",
    "obvious store/fundraiser promo": "promo",
    "promo CTA: enrol-now CTA": "promo",
    "meetup notice": "junk",
    "offline-useless: link-dump roundup": "junk",
  };
  for (const [reason, kind] of Object.entries(cases)) expect(skipKind(reason), reason).toBe(kind);
});

test("the later promo filter moves a story from kept to skipped", () => {
  const stats = addRun(parseFeedStats(null), NOW, { kept: 4 });
  const drop = { key: KEY, reason: "promo CTA: enrol-now CTA", article: { wordCount: 600 } };
  const [feed] = assessFeeds(recordFilterDrops(stats, [drop, { ...drop, key: "world/gone" }], NOW), NOW).feeds;
  expect(feed).toMatchObject({ keptPerRun: 3, foundPerRun: 4, words: 600 });
});

test.describe("what gets reported", () => {
  test("a feed that often fails, but not a one-day outage", () => {
    expect(problems(history(7, (_, run) => ({ failed: run === 0 })))).toBe("feed did not load in 7 of 28 runs");
    expect(problems(history(7, (ago) => ({ failed: ago === 2 })))).toBe("");
    // Two bad days are over a quarter of the runs, yet still not a pattern.
    expect(problems(history(7, (ago) => ({ failed: ago < 2 })))).toBe("");
  });

  test("stories lost to pages that would not load", () => {
    expect(problems(history(7, () => ({ kept: 4, lost: 4 })))).toContain("lost 50% of stories");
    expect(problems(history(7, (ago) => ({ kept: 4, lost: ago === 0 ? 4 : 0 })))).toBe("");
  });

  test("a quiet feed is judged by its own pace", () => {
    expect(problems(history(7, () => ({ newest: 340, spacing: 1 })))).toMatch(/no new post for 3\d\d days/);
    // A quarterly magazine three months on is on schedule.
    expect(problems(history(7, () => ({ newest: 95, spacing: 60 })))).toBe("");
  });

  test("a feed that slips back to old posts", () => {
    const slipped = history(7, (ago) => ({ newest: ago < 3 ? 300 : 0 }));
    expect(problems(slipped)).toBe("keeps sending old posts instead of its newest");
    expect(problems(history(7, (ago) => ({ newest: ago < 1 ? 300 : 0 })))).toBe("");
  });

  test("a feed whose stories are mostly skipped or promotional", () => {
    const short = Array(6).fill("too short, needs 150 words");
    expect(problems(history(7, () => ({ kept: 2, skips: short })))).toBe("75% of stories skipped, mostly too short");
    expect(problems(history(7, () => ({ kept: 5, skips: ["shopping post", "shopping post"] })))).toBe(
      "29% of stories were promotional"
    );
    // News past its age limit is the freshness rule working.
    expect(problems(history(7, () => ({ kept: 2, skips: Array(6).fill("older than 2d") })))).toBe("");
  });

  test("a feed getting worse than the week before", () => {
    const worse = history(14, (ago) => (ago < 7 ? { words: 200, photos: 0 } : { words: 900, photos: 2 }));
    expect(problems(worse)).toBe(
      "stories shrank from about 900 to 200 words; photos per story fell from 2.0 to 0.0"
    );
  });

  test("a working feed with only old posts is quiet, not dead", () => {
    const own = (run: Parameters<typeof addRun>[2]) =>
      assessFeeds(addRun(parseFeedStats(null), NOW, run), NOW).feeds[0];
    const old = Array(8).fill("older than 2d");
    expect(isQuietFeed(own({ kept: 0, skips: old }))).toBe(true);
    expect(isQuietFeed(own({ kept: 0, skips: [...old, "paywalled"] }))).toBe(false);
    expect(isQuietFeed(own({ kept: 0 }))).toBe(false);
    expect(isQuietFeed(own({ kept: 0, failed: true }))).toBe(false);
    expect(isQuietFeed(undefined)).toBe(false);
  });

  test("nothing is judged before three days, and the report says so", () => {
    const early = assessFeeds(history(2, () => ({ failed: true })), NOW);
    expect(early.feeds[0].problems).toEqual([]);
    expect(formatFeedTrends(early).join("\n")).toContain("Collecting: 2 day(s) so far");
    expect(formatFeedTrends(assessFeeds(parseFeedStats(null), NOW)).join("\n")).toContain("today's check only");
    expect(formatFeedTrends(assessFeeds(parseFeedStats(null), NOW), "HTTP 403").join("\n")).toContain("(HTTP 403)");

    const report = formatFeedTrends(assessFeeds(history(7, (_, run) => ({ failed: run === 0 })), NOW)).join("\n");
    expect(report).toContain("| `world/npr-news` | feed did not load in 7 of 28 runs |");
    expect(report).toContain("Nothing is removed automatically.");
  });
});

test("a comic wrapped in a link is kept, an ordinary page of links is not", () => {
  const page = { text: "Click here to go see the bonus panel!", wordCount: 15, minWords: 5, photoCount: 1, isNavDump: true };
  expect(storySkipReason({ ...page, isComic: true })).toBeNull();
  expect(storySkipReason(page)).toBe("mostly links");
});

test("a feed is dead after several empty days, not one bad fetch", () => {
  const trend = (runOf: (daysAgo: number, run: number) => Run) =>
    assessFeeds(history(7, runOf), NOW).feeds[0];
  expect(isDeadFeed(trend((ago) => ({ failed: ago === 0 })), 7)).toBe(false);
  expect(isDeadFeed(trend((ago) => ({ kept: ago < 2 ? 0 : 6 })), 7)).toBe(false);
  expect(isDeadFeed(trend((ago) => ({ kept: ago < 3 ? 0 : 6 })), 7)).toBe(true);
  // One good run in a day means the feed still works.
  expect(trend((_, run) => ({ failed: run !== 2 })).emptyDays).toBe(0);
  // Too little history to excuse it, so it stays on the list.
  expect(isDeadFeed(trend(() => ({})), 2)).toBe(true);
  expect(isDeadFeed(undefined, 7)).toBe(true);
});

test("thin stories count by day", () => {
  const { feeds } = assessFeeds(history(7, (ago) => ({ words: ago < 2 ? 90 : 700 })), NOW);
  expect(feeds[0].thinDays).toBe(2);
});

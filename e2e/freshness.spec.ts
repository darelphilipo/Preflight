import fs from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  NEWS_TOPIC_MAX_AGE_DAYS,
  countStaleArticles,
  isStaleArticle,
  parsePublishedMs,
  resolveMaxAgeDays,
} from "../scripts/freshness.mjs";

/**
 * T19b-a — news freshness caps.
 *
 * A feed is not a newspaper: it keeps serving whatever it last published. The
 * builder now drops items older than a topic's `maxAgeDays`, so `world`,
 * `business` and `sports` cannot land a fortnight-old headline in tomorrow's
 * edition while `longreads` keeps its slow essays.
 *
 * Everything here is pure — the same contract `scripts/freshness.mjs` gives
 * `scripts/build-feeds.mjs`. No network, no build, no clock reads.
 */

const ROOT = process.cwd();
const NOW = Date.parse("2026-12-03T12:00:00.000Z");
const daysAgo = (days: number) => new Date(NOW - days * 24 * 60 * 60 * 1000).toISOString();

test.describe("freshness caps", () => {
  test("every capped chapter declares its cap in feeds.json", async () => {
    const config = JSON.parse(await fs.readFile(path.join(ROOT, "feeds.json"), "utf-8"));
    const byId = new Map<string, { id: string; maxAgeDays?: number }>(
      config.topics.map((topic: { id: string; maxAgeDays?: number }) => [topic.id, topic])
    );

    expect(byId.get("world")?.maxAgeDays).toBe(2);
    expect(byId.get("business")?.maxAgeDays).toBe(2);
    expect(byId.get("sports")?.maxAgeDays).toBe(2);
    // Issue #37 — slower chapters keep their backlog: investigative tech and
    // the merged Light & Fun comic/photo chapter publish too rarely for 7d.
    expect(byId.get("tech")?.maxAgeDays).toBe(21);
    expect(byId.get("light")?.maxAgeDays).toBe(30);
    expect(byId.get("entertainment")?.maxAgeDays).toBe(21);

    for (const evergreen of ["longreads", "science", "life", "health", "food"]) {
      expect(byId.get(evergreen)?.maxAgeDays, evergreen).toBeUndefined();
      expect(resolveMaxAgeDays(byId.get(evergreen)), evergreen).toBeNull();
    }
  });

  test("the Feed QA dead feeds are gone and Works in Progress is evergreen", async () => {
    const config = JSON.parse(await fs.readFile(path.join(ROOT, "feeds.json"), "utf-8"));
    const feedIdsByTopic = new Map<string, string[]>(
      config.topics.map((topic: { id: string; feeds: { id: string }[] }) => [
        topic.id,
        topic.feeds.map((feed) => feed.id),
      ])
    );

    // Issue #37 — four 0-image feeds were removed after the Feed QA audit.
    const allFeedIds = [...feedIdsByTopic.values()].flat();
    for (const dead of [
      "asterisk-mag",
      "espncricinfo",
      "formula-1",
      "know-your-meme",
      "ie-bollywood",
      "the-ringer",
      "ie-good-news",
      "cup-of-jo",
      "loading-artist",
    ]) {
      expect(allFeedIds, dead).not.toContain(dead);
    }

    // Evergreen essays must not be pruned by Business's 48-hour news cap.
    expect(feedIdsByTopic.get("longreads")).toContain("works-in-progress");
    expect(feedIdsByTopic.get("business")).not.toContain("works-in-progress");
    const longreads = config.topics.find((topic: { id: string }) => topic.id === "longreads");
    expect(resolveMaxAgeDays(longreads)).toBeNull();
  });

  test("resolveMaxAgeDays honours config, safe defaults and explicit opt-outs", () => {
    expect(resolveMaxAgeDays({ id: "world", maxAgeDays: 2 })).toBe(2);
    // A news chapter that forgets the field still gets its safe default.
    expect(resolveMaxAgeDays({ id: "world" })).toBe(2);
    expect(resolveMaxAgeDays({ id: "sports" })).toBe(2);
    expect(resolveMaxAgeDays({ id: "tech" })).toBe(21);
    expect(resolveMaxAgeDays({ id: "light" })).toBe(30);
    // Evergreen chapters stay uncapped.
    expect(resolveMaxAgeDays({ id: "longreads" })).toBeNull();
    expect(resolveMaxAgeDays({ id: "science" })).toBeNull();
    // Explicit opt-outs and junk must never crash the build.
    expect(resolveMaxAgeDays({ id: "world", maxAgeDays: 0 })).toBeNull();
    expect(resolveMaxAgeDays({ id: "world", maxAgeDays: null })).toBeNull();
    expect(resolveMaxAgeDays({ id: "world", maxAgeDays: false })).toBeNull();
    expect(resolveMaxAgeDays({ id: "world", maxAgeDays: Number.NaN })).toBeNull();
    expect(resolveMaxAgeDays({ id: "brand-new-topic" })).toBeNull();
    expect(resolveMaxAgeDays(null)).toBeNull();
    expect(resolveMaxAgeDays(undefined)).toBeNull();
  });

  test("news caps drop old dated items but keep fresh ones", () => {
    // Two-day cap: a 3-day-old headline is stale, a 1-day-old one is not.
    expect(isStaleArticle(daysAgo(3), 2, NOW)).toBe(true);
    expect(isStaleArticle(daysAgo(2.5), 2, NOW)).toBe(true);
    expect(isStaleArticle(daysAgo(1), 2, NOW)).toBe(false);
    expect(isStaleArticle(daysAgo(0.1), 2, NOW)).toBe(false);
    // Exactly on the boundary is still acceptable; one second past is not.
    expect(isStaleArticle(daysAgo(2), 2, NOW)).toBe(false);
    expect(isStaleArticle(NOW - 2 * 24 * 60 * 60 * 1000 - 1000, 2, NOW)).toBe(true);
    // A future/scheduled post is not "stale".
    expect(isStaleArticle(daysAgo(-1), 2, NOW)).toBe(false);
    // The 21-day tech cap keeps a two-week-old investigation and drops a piece
    // from last month.
    expect(isStaleArticle(daysAgo(14), 21, NOW)).toBe(false);
    expect(isStaleArticle(daysAgo(22), 21, NOW)).toBe(true);
    // The 30-day visuals cap keeps a three-week-old comic strip.
    expect(isStaleArticle(daysAgo(21), 30, NOW)).toBe(false);
    expect(isStaleArticle(daysAgo(31), 30, NOW)).toBe(true);
  });

  test("missing or invalid dates are dropped only in capped chapters", () => {
    for (const undated of [null, undefined, "", "not a date", "2026-13-45"]) {
      expect(isStaleArticle(undated, 2, NOW), String(undated)).toBe(true);
      expect(isStaleArticle(undated, 7, NOW), String(undated)).toBe(true);
      // Evergreen chapters keep undated essays exactly as before.
      expect(isStaleArticle(undated, null, NOW), String(undated)).toBe(false);
      expect(isStaleArticle(undated, 0, NOW), String(undated)).toBe(false);
    }
    // A two-week-old *dated* item must never survive a news chapter.
    expect(isStaleArticle(daysAgo(14), 2, NOW)).toBe(true);
  });

  test("a 14-day-old world item is dropped while longreads keeps its essay", () => {
    const items = [
      { topicId: "world", publishedAt: daysAgo(14) },
      { topicId: "world", publishedAt: daysAgo(1) },
      { topicId: "longreads", publishedAt: daysAgo(14) },
    ];
    const worldCap = resolveMaxAgeDays({ id: "world" });
    const longreadsCap = resolveMaxAgeDays({ id: "longreads" });

    const world = items.filter(
      (item) => item.topicId === "world" && !isStaleArticle(item.publishedAt, worldCap, NOW)
    );
    const longreads = items.filter(
      (item) =>
        item.topicId === "longreads" && !isStaleArticle(item.publishedAt, longreadsCap, NOW)
    );

    expect(world).toHaveLength(1);
    expect(world[0].publishedAt).toBe(daysAgo(1));
    expect(longreads).toHaveLength(1);
    expect(countStaleArticles(items.slice(0, 2), worldCap, NOW)).toBe(1);
  });

  test("parsePublishedMs never throws and countStaleArticles tolerates junk", () => {
    expect(parsePublishedMs("2026-12-03T12:00:00.000Z")).toBe(NOW);
    expect(parsePublishedMs(new Date(NOW))).toBe(NOW);
    expect(parsePublishedMs("nope")).toBeNull();
    expect(parsePublishedMs(null)).toBeNull();
    expect(parsePublishedMs({})).toBeNull();
    expect(parsePublishedMs(new Date("nope"))).toBeNull();

    // One dated item is past the cap, and the null/junk entries have no
    // provable date, so a capped chapter counts them as stale too.
    expect(
      countStaleArticles(
        [{ publishedAt: daysAgo(5) }, { published: daysAgo(1) }, null, "junk"],
        2,
        NOW
      )
    ).toBe(3);
    expect(countStaleArticles(null, 2, NOW)).toBe(0);
    expect(countStaleArticles([{ publishedAt: daysAgo(5) }], null, NOW)).toBe(0);
  });

  test("build-feeds applies the cap in both the adapter and Lemmy paths", async () => {
    const builder = await fs.readFile(
      path.join(ROOT, "scripts", "build-feeds.mjs"),
      "utf-8"
    );

    expect(builder).toContain('from "./freshness.mjs"');
    expect(builder).toContain("resolveMaxAgeDays(topic)");
    expect(builder).toContain("isStaleArticle(item.publishedAt, maxAgeDays, generatedAt)");
    expect(builder).toContain("isStaleArticle(post.published, maxAgeDays, generatedAt)");
    // The cap is checked before Readability/image work, so stale items are free.
    const staleCheck = builder.indexOf("isStaleArticle(item.publishedAt");
    const extract = builder.indexOf("await extractFullArticle(");
    expect(staleCheck).toBeGreaterThan(-1);
    expect(staleCheck).toBeLessThan(extract);
    expect(NEWS_TOPIC_MAX_AGE_DAYS.world).toBe(2);
    expect(NEWS_TOPIC_MAX_AGE_DAYS.tech).toBe(21);
    expect(NEWS_TOPIC_MAX_AGE_DAYS.visuals).toBeUndefined();
    expect(NEWS_TOPIC_MAX_AGE_DAYS.light).toBe(30);
  });
});

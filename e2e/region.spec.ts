import fs from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { planPack, type CatalogArticle, type TopicPayload } from "../src/lib/flightPacker";
import {
  detectUserRegion,
  regionFromLanguage,
  regionFromTimeZone,
} from "../src/lib/region";
import { normalizeRegions, regionFields, summariseTopicStats } from "../scripts/feed-regions.mjs";

/**
 * Privacy-preserving regional feed localization (pure Node).
 *
 * The product never asks for GPS or calls an IP-geolocation service. A coarse
 * region comes from the device's own time zone (language only when the zone is
 * missing/UTC), a feed declares its regions in `feeds.json`, and `planPack()`
 * keeps regional stories only for the matching flight. Everything here runs
 * without a browser, network or deploy.
 */

const ROOT = process.cwd();

function story(
  id: string,
  sourceId: string,
  regions: string[] | undefined,
  hourOffset: number
): CatalogArticle {
  return {
    id,
    topicId: "world",
    sourceId,
    sourceName: sourceId,
    title: `${sourceId} story`,
    publishedAt: new Date(
      Date.parse("2026-12-05T00:00:00.000Z") - hourOffset * 3_600_000
    ).toISOString(),
    url: `https://example.com/${id}`,
    excerpt: "A calm offline story.",
    html: "<p>word</p>",
    wordCount: 100,
    readMinutes: 1,
    estimatedBytes: 1_000,
    regions,
  };
}

function worldPayload(articles: CatalogArticle[]): TopicPayload[] {
  return [{ topic: { id: "world", name: "World News" }, articles }];
}

/** One global, one Indian, one Australian, one US and one Asia-Pacific feed. */
const MIXED_FEED = [
  story("global-1", "bbc-world", undefined, 1),
  story("hindu-1", "the-hindu", ["IN"], 2),
  story("abc-1", "abc-australia", ["AU"], 3),
  story("espn-1", "espn-news", ["US", "CA"], 4),
  story("cna-1", "cna-asia", ["APAC", "IN", "AU"], 5),
];

test.describe("region detection", () => {
  test("maps IANA time zones to coarse regions", () => {
    expect(regionFromTimeZone("Asia/Kolkata")).toBe("IN");
    expect(regionFromTimeZone("Asia/Calcutta")).toBe("IN");
    expect(regionFromTimeZone("America/New_York")).toBe("US");
    expect(regionFromTimeZone("Europe/London")).toBe("UK");
    expect(regionFromTimeZone("Europe/Berlin")).toBe("EU");
    expect(regionFromTimeZone("Australia/Sydney")).toBe("AU");
    expect(regionFromTimeZone("America/Toronto")).toBe("CA");
    expect(regionFromTimeZone("Asia/Singapore")).toBe("APAC");
    expect(regionFromTimeZone("Africa/Nairobi")).toBe("global");
    expect(regionFromTimeZone("Mars/Olympus_Mons")).toBe("global");
    expect(regionFromTimeZone(undefined)).toBe("global");
  });

  test("falls back to the language tag only when the zone is missing or UTC", () => {
    expect(detectUserRegion("UTC", "en-IN")).toBe("IN");
    expect(detectUserRegion("Etc/UTC", "en-AU")).toBe("AU");
    expect(detectUserRegion("GMT", "en-GB")).toBe("UK");
    expect(detectUserRegion("", "en-CA")).toBe("CA");
    expect(detectUserRegion("UTC", "fr-FR")).toBe("EU");
    expect(detectUserRegion("UTC", "ja-JP")).toBe("APAC");
    expect(detectUserRegion("UTC", "en")).toBe("global");
    // A real zone wins over a conflicting language tag.
    expect(detectUserRegion("Asia/Kolkata", "en-US")).toBe("IN");
    expect(regionFromLanguage("en-SG")).toBe("APAC");
    expect(regionFromLanguage("en-GB")).toBe("UK");
  });
});

test.describe("regional packer", () => {
  test("India receives The Hindu and global stories but not ABC Australia", () => {
    const plan = planPack(worldPayload(MIXED_FEED), 60, undefined, 1, "IN");
    const ids = plan.articles.map((article) => article.id);

    expect(ids).toContain("hindu-1");
    expect(ids).toContain("global-1");
    expect(ids).toContain("cna-1");
    expect(ids).not.toContain("abc-1");
    expect(ids).not.toContain("espn-1");
  });

  test("the US receives ESPN and global stories but not The Hindu", () => {
    const plan = planPack(worldPayload(MIXED_FEED), 60, undefined, 1, "US");
    const ids = plan.articles.map((article) => article.id);

    expect(ids).toContain("espn-1");
    expect(ids).toContain("global-1");
    expect(ids).not.toContain("hindu-1");
    expect(ids).not.toContain("abc-1");
    expect(ids).not.toContain("cna-1");
  });

  test("an explicit Global choice excludes every region-only feed", () => {
    const plan = planPack(worldPayload(MIXED_FEED), 60, undefined, 1, "global");
    expect(plan.articles.map((article) => article.id)).toEqual(["global-1"]);
  });

  test("omitting the region keeps the legacy unfiltered draw", () => {
    const plan = planPack(worldPayload(MIXED_FEED), 60, undefined, 1);
    expect(plan.articles).toHaveLength(MIXED_FEED.length);
  });

  test("interleaves regional and global lanes so neither dominates", () => {
    const articles = [
      story("global-1", "bbc-world", undefined, 1),
      story("global-2", "bbc-world", undefined, 2),
      story("global-3", "bbc-world", undefined, 3),
      story("hindu-1", "the-hindu", ["IN"], 4),
      story("hindu-2", "the-hindu", ["IN"], 5),
      story("hindu-3", "the-hindu", ["IN"], 6),
    ];

    const plan = planPack(worldPayload(articles), 60, undefined, 1, "IN");
    const firstFour = plan.articles.slice(0, 4).map((article) => article.id);

    // Global and regional alternate, starting with the newest global story.
    expect(firstFour).toEqual(["global-1", "hindu-1", "global-2", "hindu-2"]);
  });
});

test.describe("feed schema", () => {
  test("regional feeds are tagged in feeds.json and global feeds are left untagged", async () => {
    const config = JSON.parse(await fs.readFile(path.join(ROOT, "feeds.json"), "utf-8"));
    const feeds = new Map<string, { regions?: string[] }>();
    for (const topic of config.topics) {
      for (const feed of topic.feeds) feeds.set(feed.id, feed);
    }

    expect(feeds.get("the-hindu")?.regions).toEqual(["IN"]);
    expect(feeds.get("abc-australia")?.regions).toEqual(["AU"]);
    expect(feeds.get("cna-asia")?.regions).toEqual(["APAC", "IN", "AU"]);
    expect(feeds.get("cna-sport")?.regions).toEqual(["APAC", "IN", "AU"]);
    expect(feeds.get("bbc-cricket")?.regions).toEqual(["IN", "UK", "AU"]);
    expect(feeds.get("yahoo-sports")?.regions).toEqual(["US", "CA"]);
    // A world feed stays for every traveller.
    expect(feeds.get("bbc-world")?.regions).toBeUndefined();
  });

  test("the builder copies normalized regions onto every generated article", async () => {
    expect(regionFields({ regions: ["in", "GLOBAL", "bogus"] })).toEqual({
      regions: ["IN", "global"],
    });
    expect(regionFields({ regions: [] })).toEqual({});
    expect(normalizeRegions(undefined)).toBeUndefined();

    const builder = await fs.readFile(
      path.join(ROOT, "scripts", "build-feeds.mjs"),
      "utf-8"
    );
    // One spread in the Lemmy path, one in the RSS/JSON Feed path.
    expect(builder.match(/\.\.\.regionFields\(feed\)/g)).toHaveLength(2);
  });

  test("the index aggregates a chapter's real words per region", () => {
    const stats = summariseTopicStats([
      { wordCount: 1_000, estimatedBytes: 10_000 },
      { regions: ["global"], wordCount: 500, estimatedBytes: 5_000 },
      { regions: ["IN"], wordCount: 2_000, estimatedBytes: 20_000, extraPhotoBytes: 5_000 },
      { regions: ["US", "CA"], wordCount: 3_000, estimatedBytes: 30_000 },
    ]);

    expect(stats.articleCount).toBe(4);
    expect(stats.wordCount).toBe(6_500);
    expect(stats.estimatedBytes).toBe(65_000);
    expect(stats.extraPhotoBytes).toBe(5_000);

    // Every slice keeps global stories; a regional story only its own codes.
    expect(stats.regions.IN).toEqual({
      articleCount: 3,
      wordCount: 3_500,
      estimatedBytes: 35_000,
      extraPhotoBytes: 5_000,
    });
    expect(stats.regions.US).toEqual({
      articleCount: 3,
      wordCount: 4_500,
      estimatedBytes: 45_000,
      extraPhotoBytes: 0,
    });
    expect(stats.regions.UK).toEqual({
      articleCount: 2,
      wordCount: 1_500,
      estimatedBytes: 15_000,
      extraPhotoBytes: 0,
    });
    // The explicit Global choice hides regional stories entirely.
    expect(stats.regions.global).toEqual({
      articleCount: 2,
      wordCount: 1_500,
      estimatedBytes: 15_000,
      extraPhotoBytes: 0,
    });
  });
});

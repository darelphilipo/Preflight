import { expect, test } from "@playwright/test";
import {
  estimatePack,
  planPack,
  type CatalogArticle,
  type TopicPayload,
} from "../src/lib/flightPacker";
import { customFeedsEstimateTopic, parseCustomFeedStats } from "../src/lib/customFeedStats";

/** Pure gate: fair turns between personal feeds, and their share of the estimate. */

function story(sourceId: string, index: number, day: number): CatalogArticle {
  return {
    id: `${sourceId}-${index}`,
    topicId: "my-feeds",
    sourceId,
    sourceName: sourceId,
    title: `${sourceId} ${index}`,
    publishedAt: new Date(Date.UTC(2026, 11, day, 12, 0, 60 - index)).toISOString(),
    url: `https://${sourceId}.example/${index}`,
    excerpt: "",
    html: "<p>word</p>",
    wordCount: 1_000,
    readMinutes: 5,
    estimatedBytes: 1_000,
  };
}

const feeds = (id: string): TopicPayload => ({
  topic: { id, name: id },
  articles: [
    ...Array.from({ length: 50 }, (_, index) => story("busy", index, 24)),
    ...Array.from({ length: 3 }, (_, index) => story("quiet", index, 10)),
    ...Array.from({ length: 2 }, (_, index) => story("slow", index, 2)),
  ],
});

test.describe("My Feeds planning", () => {
  test("feeds take turns, so a busy one cannot fill the chapter", () => {
    const ids = planPack([feeds("my-feeds")], 60, undefined, 1).articles.map((entry) => entry.id);
    expect(ids.slice(0, 8)).toEqual([
      "busy-0",
      "quiet-0",
      "slow-0",
      "busy-1",
      "quiet-1",
      "slow-1",
      "busy-2",
      "quiet-2",
    ]);
    // Once the quiet feeds run dry the busy one still fills the time.
    expect(ids.length).toBeGreaterThan(8);
    expect(ids.slice(8).every((id) => id.startsWith("busy-"))).toBe(true);
  });

  test("unread stories still come first, with turns kept inside each group", () => {
    const ids = planPack([feeds("my-feeds")], 60, undefined, 1, undefined, {
      readIds: ["quiet-0", "quiet-1", "quiet-2"],
    }).articles.map((entry) => entry.id);
    expect(ids.slice(0, 4)).toEqual(["busy-0", "slow-0", "busy-1", "slow-1"]);
    expect(ids.some((id) => id.startsWith("quiet-"))).toBe(false);
  });

  test("catalog chapters keep their newest-first order", () => {
    const ids = planPack([feeds("tech")], 60, undefined, 1).articles.map((entry) => entry.id);
    expect(ids.every((id) => id.startsWith("busy-"))).toBe(true);
  });

  test("sizes feeds from what was last read and averages the unread ones", () => {
    const stats = parseCustomFeedStats(
      JSON.stringify({
        "https://a.example/": { stories: 10, words: 5_000, bytes: 40_000, photos: 10 },
        "https://b.example/": { stories: 30, words: 15_000, bytes: 80_000 },
        "https://broken.example/": { stories: "many" },
      })
    );
    const url = (host: string) => ({ url: `https://${host}.example/` });

    expect(customFeedsEstimateTopic([url("a")], stats, false)).toMatchObject({ articleCount: 10 });
    expect(customFeedsEstimateTopic([url("a"), url("b"), url("new"), url("other")], stats, false)).toEqual({
      articleCount: 80,
      wordCount: 40_000,
      estimatedBytes: 240_000,
      textOnly: true,
    });
    // Photos count only when they will be downloaded.
    expect(customFeedsEstimateTopic([url("a")], stats, true)?.estimatedBytes).toBe(640_000);
    expect(customFeedsEstimateTopic([url("new")], stats, true)).toBeNull();
    expect(customFeedsEstimateTopic([], stats, true)).toBeNull();
    expect(parseCustomFeedStats("not json")).toEqual({});
  });

  test("the estimate matches the plan, and Text only never discounts feeds twice", () => {
    const payload = feeds("my-feeds");
    const chapter = {
      articleCount: payload.articles.length,
      wordCount: payload.articles.length * 1_000,
      estimatedBytes: payload.articles.length * 1_000,
      textOnly: true,
    };
    const full = estimatePack([chapter], 60);
    expect(full.stories).toBe(planPack([payload], 60).articles.length);
    expect(estimatePack([chapter], 60, { imageMode: "lite", imageShare: 0.9 }).bytes).toBe(
      full.bytes
    );
  });
});

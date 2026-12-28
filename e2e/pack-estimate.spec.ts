import { expect, test } from "@playwright/test";
import {
  ESTIMATE_WORDS_PER_STORY,
  FLIGHT_BUFFER,
  MAX_PACK_BYTES,
  WORDS_PER_FLIGHT_HOUR,
  estimatePack,
  planPack,
  type CatalogArticle,
} from "../src/lib/flightPacker";
import { storySizesOf, summariseTopicStats } from "../scripts/feed-regions.mjs";
import { formatBytes } from "../src/lib/format";
import {
  downloadForFlight,
  expandMoreOptions,
  mockCatalog,
  mockPillCatalog,
  mockVibeCatalog,
  waitForBoardingCard,
  waitForSixTopicBoardingCard,
} from "./support/catalogFixture";
import {
  contentFloor,
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  readTable,
  waitForAnalyticsEvent,
  watchForErrors,
  type AnalyticsEventRow,
} from "./support/harness";

/**
 * T5d — the pre-pack estimate on the boarding card.
 *
 * Before this, the card only told the traveller how big the *packed* edition
 * was. Now it answers "how much will this flight cost me?" from the catalog
 * index alone — and it has to stay honest while it does: the number must move
 * with the flight length and the chosen chapters, it must never promise more
 * stories than the chapters hold, and it must never survive as a stale promise
 * beside a verified "Ready offline".
 *
 * The pure half is proven in Node; the UI half runs against the shared mocked
 * catalogs on both viewports with the service worker blocked so `page.route`
 * can answer the catalog requests.
 */

test.use({ serviceWorkers: "block" });

/** A topic row as the estimate sees it — the index only carries these two. */
const topic = (articleCount: number, estimatedBytes: number) => ({
  articleCount,
  estimatedBytes,
});

/** A minimally valid catalog story for the pure `planPack()` comparison. */
function storyForEstimate(id: string, topicId: string): CatalogArticle {
  return {
    id,
    topicId,
    sourceId: topicId,
    sourceName: topicId,
    title: `${topicId} story ${id}`,
    publishedAt: "2026-11-29T00:00:00.000Z",
    url: `https://example.com/${id}`,
    excerpt: "A calm offline story.",
    html: "<p>word</p>",
    wordCount: 700,
    readMinutes: 3,
    estimatedBytes: 8_000,
  };
}

test.describe("pack estimate (pure)", () => {
  test("sizes stories from the flight-length word budget and never over-promises", () => {
    // Six chapters of two stories each: 12 available, 24 KB per story.
    const twelve = Array.from({ length: 6 }, () => topic(2, 48_000));

    // T21b: a 1h flight carries 2.5× reading = 33,000 words. At the fallback
    // 1,500 words per story that is 22 slots — the ceiling here is what the
    // chapters hold, not the word budget, so 3h and 6h promise the same 12.
    const oneHour = estimatePack(twelve, 60);
    expect(oneHour).toMatchObject({
      stories: 12,
      available: 12,
      cappedByBytes: false,
    });
    expect(oneHour.stories).toBe(
      Math.min(
        twelve[0].articleCount * twelve.length,
        Math.floor(
          ((60 / 60) * WORDS_PER_FLIGHT_HOUR * FLIGHT_BUFFER) / ESTIMATE_WORDS_PER_STORY
        )
      )
    );
    expect(oneHour.bytes).toBe(12 * 24_000);

    // 3h and 6h both hit the ceiling of what the chapters actually hold.
    expect(estimatePack(twelve, 180).stories).toBe(12);
    expect(estimatePack(twelve, 360).stories).toBe(12);

    // A narrow selection can never promise more than it holds.
    expect(estimatePack([topic(2, 48_000)], 360).stories).toBe(2);

    // Nothing selected — nothing promised.
    expect(estimatePack([], 60)).toMatchObject({ stories: 0, bytes: 0, available: 0 });
    expect(estimatePack([topic(0, 0)], 60).stories).toBe(0);
  });

  test("promises exactly the stories the packer draws when the index lists their sizes", () => {
    const story = (id: string, wordCount: number, day: number, regions?: string[]) => ({
      id,
      topicId: id[0],
      sourceId: "s",
      title: id,
      url: "",
      html: "",
      publishedAt: `2026-01-${String(day).padStart(2, "0")}T00:00:00Z`,
      wordCount,
      estimatedBytes: wordCount * 10,
      extraPhotoBytes: wordCount,
      regions,
    });
    // One very long story used to drag the whole chapter's average up.
    const a = [story("a0", 17_000, 20), ...Array.from({ length: 30 }, (_, i) => story(`a${i + 1}`, 200, 19 - (i % 18), i % 3 === 0 ? ["IN"] : undefined))];
    const b = Array.from({ length: 25 }, (_, i) => story(`b${i}`, 900 + i * 40, 1 + i));
    // The same story in both chapters is downloaded once.
    b[20] = { ...a[5], topicId: "b" };
    const index = [a, b].map((articles, i) => ({ id: String(i), name: "", file: "", ...summariseTopicStats(articles), sizes: storySizesOf(articles) }));
    const payloads = [a, b].map((articles, i) => ({ topic: { id: String(i), name: "" }, articles }));

    for (const minutes of [60, 180, 360] as const) {
      for (const region of ["IN", "UK", "global"] as const) {
        const plan = planPack(payloads, minutes, undefined, undefined, region);
        const estimate = estimatePack(index, minutes, { region });
        expect(estimate.stories, `${minutes} ${region}`).toBe(plan.articles.length);
        expect(estimate.bytes).toBe(plan.estimatedBytes);
        expect(estimatePack(index, minutes, { region, imageMode: "fewer" }).bytes).toBe(
          plan.articles.reduce((sum, article) => sum + article.wordCount! * 9, 0)
        );
      }
    }
  });

  test("clamps to the 45 MB ceiling and honours the build's image share", () => {
    const huge = [topic(4, MAX_PACK_BYTES * 2)];

    const capped = estimatePack(huge, 360);
    expect(capped.cappedByBytes).toBe(true);
    expect(capped.bytes).toBe(MAX_PACK_BYTES);

    const normal = [topic(4, 40_000)];
    const full = estimatePack(normal, 60, { imageMode: "full", imageShare: 0.5 });
    const lite = estimatePack(normal, 60, { imageMode: "lite", imageShare: 0.5 });

    expect(full.bytes).toBe(40_000);
    // Image-lite drops the measured photo share instead of guessing a constant.
    expect(lite.bytes).toBe(20_000);
    expect(lite.stories).toBe(full.stories);
    // Without a reported share the estimate stays an upper bound, never a lie.
    expect(estimatePack(normal, 60, { imageMode: "lite" }).bytes).toBe(40_000);
    // "Fewer photos" leaves out exactly what the build measured, never more.
    const heavy = normal.map((topic) => ({ ...topic, extraPhotoBytes: topic.estimatedBytes / 4 }));
    expect(estimatePack(heavy, 60, { imageMode: "fewer" }).bytes).toBe(30_000);
    expect(estimatePack(normal, 60, { imageMode: "fewer" }).bytes).toBe(40_000);
  });

  test("prices each chapter at its own bytes per story, not one global average", () => {
    // A small, cheap chapter beside a large one. A selection-wide average would
    // charge all promised stories at the blended cost, over-promising the long
    // chapter's bytes because of a chapter the flight barely draws from.
    const mixed = [topic(2, 10_000), topic(30, 900_000)];
    const estimate = estimatePack(mixed, 60);

    // 33,000 buffered words / 1,500 fallback words = 22 slots: both cheap
    // stories, then twenty from the long chapter.
    expect(estimate.stories).toBe(22);
    expect(estimate.bytes).toBe(2 * 5_000 + 20 * 30_000);

    const flatAverage = Math.round(((10_000 + 900_000) / 32) * 22);
    expect(estimate.bytes).not.toBe(flatAverage);
    expect(estimate.bytes).toBeLessThan(flatAverage);
  });

  test("uses real average story length and mirrors planPack's draw", () => {
    // World + Sports on a 1-hour flight: 50 short 700-word stories each. The
    // old flat 1,500-word assumption promised 22 stories; the real edition
    // holds ~48. Both paths must draw the same plan.
    const topics = [
      { articleCount: 50, wordCount: 50 * 700, estimatedBytes: 50 * 8_000 },
      { articleCount: 50, wordCount: 50 * 700, estimatedBytes: 50 * 8_000 },
    ];
    const estimate = estimatePack(topics, 60);

    expect(estimate.stories).toBeGreaterThanOrEqual(44);
    expect(estimate.stories).toBeLessThanOrEqual(51);

    const packed = planPack(
      [
        {
          topic: { id: "world", name: "World" },
          articles: Array.from({ length: 50 }, (_, i) => ({
            ...storyForEstimate(`world-${i}`, "world"),
            topicId: "world",
            wordCount: 700,
          })),
        },
        {
          topic: { id: "sports", name: "Sports" },
          articles: Array.from({ length: 50 }, (_, i) => ({
            ...storyForEstimate(`sports-${i}`, "sports"),
            topicId: "sports",
            wordCount: 700,
          })),
        },
      ],
      60
    );

    expect(estimate.stories).toBe(packed.articles.length);
  });

  test("keeps World + Sports within 20% of the real packed count in every region", () => {
    // The live 2026-12-05 catalog: World holds 51 stories / 41,323 words and
    // Sports 35 / 21,921, with a regional slice per coarse code. These are the
    // exact numbers that used to read "About 22 stories" under the old flat
    // 1,500-word assumption while the packer handed back ~48.
    const world = {
      articleCount: 51,
      wordCount: 41_323,
      estimatedBytes: 1_655_519,
      regions: {
        IN: { articleCount: 48, wordCount: 38_434, estimatedBytes: 1_446_468 },
        US: { articleCount: 33, wordCount: 28_826, estimatedBytes: 848_341 },
        UK: { articleCount: 33, wordCount: 28_826, estimatedBytes: 848_341 },
        EU: { articleCount: 33, wordCount: 28_826, estimatedBytes: 848_341 },
        AU: { articleCount: 44, wordCount: 38_831, estimatedBytes: 1_479_045 },
        CA: { articleCount: 33, wordCount: 28_826, estimatedBytes: 848_341 },
        APAC: { articleCount: 41, wordCount: 35_942, estimatedBytes: 1_269_994 },
        global: { articleCount: 33, wordCount: 28_826, estimatedBytes: 848_341 },
      },
    };
    const sports = {
      articleCount: 35,
      wordCount: 21_921,
      estimatedBytes: 743_927,
      regions: {
        IN: { articleCount: 28, wordCount: 16_620, estimatedBytes: 476_639 },
        US: { articleCount: 23, wordCount: 16_833, estimatedBytes: 685_108 },
        UK: { articleCount: 22, wordCount: 13_927, estimatedBytes: 459_783 },
        EU: { articleCount: 16, wordCount: 11_532, estimatedBytes: 417_820 },
        AU: { articleCount: 28, wordCount: 16_620, estimatedBytes: 476_639 },
        CA: { articleCount: 23, wordCount: 16_833, estimatedBytes: 685_108 },
        APAC: { articleCount: 22, wordCount: 14_225, estimatedBytes: 434_676 },
        global: { articleCount: 16, wordCount: 11_532, estimatedBytes: 417_820 },
      },
    };
    type Slice = { articleCount: number; wordCount: number; estimatedBytes: number };

    /** Newest half 10% shorter than the pool average, oldest half 10% longer. */
    function mixedStories(prefix: string, topicId: string, slice: Slice): CatalogArticle[] {
      const recent = Math.ceil(slice.articleCount / 2);
      const older = slice.articleCount - recent;
      const unit = slice.wordCount / (recent * 0.9 + older * 1.1);
      const words = [
        ...Array.from({ length: recent }, () => Math.round(unit * 0.9)),
        ...Array.from({ length: older }, () => Math.round(unit * 1.1)),
      ];
      // Correct rounding drift on the last story so the chapter total is exact.
      words[words.length - 1] += slice.wordCount - words.reduce((sum, n) => sum + n, 0);

      return words.map((wordCount, index) => ({
        id: `${prefix}-${index}`,
        topicId,
        sourceId: topicId,
        sourceName: topicId,
        title: `${topicId} story ${index}`,
        publishedAt: new Date(
          Date.parse("2026-12-05T00:00:00.000Z") - index * 3_600_000
        ).toISOString(),
        url: `https://example.com/${prefix}/${index}`,
        excerpt: "A calm offline story.",
        html: "<p>word</p>",
        wordCount,
        readMinutes: Math.max(1, Math.round(wordCount / 220)),
        estimatedBytes: slice.estimatedBytes / slice.articleCount,
      }));
    }

    const codes = ["IN", "US", "UK", "EU", "AU", "CA", "APAC", "global"] as const;
    for (const region of [undefined, ...codes]) {
      const estimate = estimatePack([world, sports], 60, region ? { region } : {});
      const packed = planPack(
        [
          {
            topic: { id: "world", name: "World" },
            articles: mixedStories(
              "world",
              "world",
              region ? world.regions[region] : world
            ),
          },
          {
            topic: { id: "sports", name: "Sports" },
            articles: mixedStories(
              "sports",
              "sports",
              region ? sports.regions[region] : sports
            ),
          },
        ],
        60
      );

      // Every region estimates within 20% of what planPack really packs.
      const ratio = packed.articles.length / estimate.stories;
      expect(ratio, `region ${region ?? "all"}`).toBeGreaterThanOrEqual(0.8);
      expect(ratio).toBeLessThanOrEqual(1.2);
    }

    // The regression itself: the old flat longread rate promised 22 stories.
    expect(estimatePack([world, sports], 60).stories).toBeGreaterThan(35);
    expect(estimatePack([world, sports], 60).stories).not.toBe(22);
  });

  test("draws from the active region's slice of each chapter", () => {
    const world = {
      articleCount: 50,
      wordCount: 50 * 700,
      estimatedBytes: 50 * 8_000,
      regions: {
        global: { articleCount: 20, wordCount: 20 * 700, estimatedBytes: 20 * 8_000 },
        IN: { articleCount: 30, wordCount: 30 * 700, estimatedBytes: 30 * 8_000 },
      },
    };

    const everywhere = estimatePack([world], 60);
    const india = estimatePack([world], 60, { region: "IN" });
    const globalOnly = estimatePack([world], 60, { region: "global" });

    // 33,000 words / 700 = 47 whole stories; each region then caps its pool.
    expect(everywhere.stories).toBe(47);
    expect(india.stories).toBe(30);
    expect(globalOnly.stories).toBe(20);
    expect(globalOnly.available).toBe(20);
  });

  test("falls back to the known flat rate when a chapter reports no bytes", () => {
    // An older index can carry a count without an estimated size. The chapters
    // that do report bytes set the rate for the one that does not.
    const estimate = estimatePack([topic(2, 0), topic(2, 48_000)], 60);
    expect(estimate.stories).toBe(4);
    expect(estimate.bytes).toBe(4 * 24_000);
  });
});

test.describe("pack estimate with mixed chapters", () => {
  test("shows the per-chapter total, not the flat average", async ({ page }) => {
    const errors = watchForErrors(page);

    const mixedIndex = {
      version: 2,
      generatedAt: "2026-11-29T00:00:00.000Z",
      totalArticles: 32,
      totalImagesBytes: 0,
      topics: [
        {
          id: "light",
          name: "Light & Fun",
          articleCount: 2,
          estimatedBytes: 10_000,
          file: "./data/topics/light.json",
        },
        {
          id: "longreads",
          name: "Deep Longreads",
          articleCount: 30,
          estimatedBytes: 900_000,
          file: "./data/topics/longreads.json",
        },
      ],
    };

    await page.route("**/data/index.json", (route) =>
      route.fulfill({ json: mixedIndex })
    );
    // A safety net for the legacy `Preview sample stories` tap: answer with an
    // empty but valid payload so the read is a clean 200, not a console 404.
    await page.route("**/data/topics/*.json", (route) => {
      const id = route.request().url().endsWith("/longreads.json")
        ? "longreads"
        : "light";
      return route.fulfill({
        json: {
          generatedAt: mixedIndex.generatedAt,
          topic: { id, name: id },
          articles: [],
        },
      });
    });
    await gotoApp(page);
    await expect(page.getByTestId("topic-pill-light")).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    const expected = estimatePack(mixedIndex.topics, 60);
    const flatAverage = Math.round(((10_000 + 900_000) / 32) * expected.stories);
    // The two prices really differ, or the assertion below proves nothing.
    expect(expected.bytes).not.toBe(flatAverage);

    const estimate = page.getByTestId("pack-estimate");
    await expect(estimate).toContainText(
      `About ${expected.stories} stories, ${formatBytes(expected.bytes)}`
    );
    await expect(estimate).not.toContainText(formatBytes(flatAverage));

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("uses real story lengths from the index, not a flat longread rate", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await mockPillCatalog(page);
    await gotoApp(page);
    await expect(page.getByTestId("topic-pill-light")).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    // Four default chapters × 20 stories × 700 words, with the shipped 2.5×
    // buffer: ~47 stories fit the 1-hour flight. The old flat 1,500-word
    // assumption promised far fewer.
    const estimate = page.getByTestId("pack-estimate");
    await expect(estimate).toContainText("About 47 stories");
    await expect(estimate).not.toContainText("About 22 stories");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

test.describe("pack estimate on the boarding card", () => {
  test("moves with the flight length and the chosen chapters", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockVibeCatalog(page);
    await gotoApp(page);
    await waitForSixTopicBoardingCard(page);

    const estimate = page.getByTestId("pack-estimate");
    await expect(estimate).toBeVisible();
    // T21b: a 1h buffered budget (33,000 words ≈ 22 fallback slots) carries the
    // whole twelve-story catalog, so availability — not the budget — is the cap.
    await expect(estimate).toContainText("About 12 stories");
    // Issue — the estimate is just the promise: stories and megabytes. The old
    // `· extra reading` suffix asked travellers to decode the buffer.
    await expect(estimate).not.toContainText("extra reading");
    await expect(estimate).not.toContainText("text only");

    // The estimate sits right under the button it describes, above the fold.
    const packButton = page.getByRole("button", { name: "Download to read offline" });
    // Two reads of a page that is still settling can disagree, so try again.
    await expect(async () => {
      const estimateBox = await estimate.boundingBox();
      const packBox = await packButton.boundingBox();
      expect(estimateBox).not.toBeNull();
      expect(packBox).not.toBeNull();
      expect(estimateBox!.y).toBeGreaterThanOrEqual(packBox!.y + packBox!.height);
      expect(estimateBox!.y - packBox!.y - packBox!.height).toBeLessThan(24);
      expect(estimateBox!.y + estimateBox!.height).toBeLessThanOrEqual(await contentFloor(page));
    }).toPass({ timeout: 5_000 });

    // A longer flight cannot promise more than the chapters hold.
    await page.getByTestId("flight-length-180").click();
    await expect(estimate).toContainText("About 12 stories");

    // Dropping five of the six chapters leaves exactly two stories to promise.
    for (const id of ["longreads", "science", "light", "entertainment", "world"]) {
      await page.getByTestId(`topic-pill-${id}`).click();
      await expect(page.getByTestId(`topic-pill-${id}`)).toHaveAttribute(
        "aria-pressed",
        "false"
      );
    }
    await expect(estimate).toContainText("About 2 stories");

    // No topics at all: the card stops promising anything.
    await page.getByTestId("topic-pill-tech").click();
    await expect(estimate).toBeHidden();
    await expect(page.getByText("Pick at least one topic to download.")).toBeVisible();

    // Anonymous analytics: counts only, emitted once per boarding card.
    const shown = await waitForAnalyticsEvent(page, "pack_estimate_shown");
    expect(shown.props).toMatchObject({ stories: 12, available: 12, flightMinutes: 60 });
    expect(shown.props.megabytes).toBeGreaterThan(0);

    const rows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
    expect(rows.filter((row) => row.name === "pack_estimate_shown")).toHaveLength(1);
    // Never a story title, a feed URL or a chapter name in the payload.
    expect(JSON.stringify(shown.props)).not.toContain("story");
    expect(JSON.stringify(shown.props)).not.toContain("http");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("is replaced by the verified handoff once the flight is packed", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    const estimate = page.getByTestId("pack-estimate");
    // The shared four-story catalog: the word budget holds more than exists.
    await expect(estimate).toContainText("About 4 stories");
    await expect(estimate).not.toContainText("extra reading");

    // Image-lite changes the bytes, never the number of stories promised, and
    // says so in two words instead of a decoded suffix.
    await expandMoreOptions(page);
    await page.getByRole("switch", { name: "Text only" }).click();
    await expect(estimate).toContainText("About 4 stories");
    await expect(estimate).toContainText("text only");

    await downloadForFlight(page);
    await expect(page.getByTestId("cover-story")).toBeVisible();

    // One primary action at a time: the estimate is gone once the flight lands.
    await expect(estimate).toHaveCount(0);

    // Returning to Preflight keeps the ready handoff.
    await page
      .getByRole("navigation", { name: "Primary" })
      .getByRole("button", { name: "Preflight" })
      .click();
    await expect(page.getByTestId("open-edition")).toBeVisible();
    await expect(estimate).toBeHidden();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

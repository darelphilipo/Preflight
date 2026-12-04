import { expect, test } from "@playwright/test";
import {
  ESTIMATE_WORDS_PER_STORY,
  FLIGHT_BUFFER,
  MAX_PACK_BYTES,
  WORDS_PER_FLIGHT_HOUR,
  estimatePack,
} from "../src/lib/flightPacker";
import { formatBytes } from "../src/lib/format";
import {
  expandMoreOptions,
  mockCatalog,
  mockVibeCatalog,
  waitForBoardingCard,
  waitForSixTopicBoardingCard,
} from "./support/catalogFixture";
import {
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

test.describe("pack estimate (pure)", () => {
  test("sizes stories from the flight-length word budget and never over-promises", () => {
    // Six chapters of two stories each: 12 available, 24 KB per story.
    const twelve = Array.from({ length: 6 }, () => topic(2, 48_000));

    // T21b: a 1h flight carries 1.75× reading = 23,100 words. At 1,500 words
    // per story that is 15 slots — the ceiling here is what the chapters hold,
    // not the word budget, so 3h and 6h promise the same 12.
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
  });

  test("prices each chapter at its own bytes per story, not one global average", () => {
    // A small, cheap chapter beside a large one. A selection-wide average would
    // charge all fifteen promised stories at the blended cost, over-promising
    // the long chapter's bytes because of a chapter the flight barely draws from.
    const mixed = [topic(2, 10_000), topic(18, 900_000)];
    const estimate = estimatePack(mixed, 60);

    expect(estimate.stories).toBe(15);
    // Round-robin takes both cheap stories, then thirteen long ones.
    expect(estimate.bytes).toBe(2 * 5_000 + 13 * 50_000);

    const flatAverage = Math.round(((10_000 + 900_000) / 20) * 15);
    expect(estimate.bytes).not.toBe(flatAverage);
    expect(estimate.bytes).toBeLessThan(flatAverage);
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
      totalArticles: 20,
      totalImagesBytes: 0,
      topics: [
        {
          id: "visuals",
          name: "Memes & Visuals",
          articleCount: 2,
          estimatedBytes: 10_000,
          file: "./data/topics/visuals.json",
        },
        {
          id: "longreads",
          name: "Deep Longreads",
          articleCount: 18,
          estimatedBytes: 900_000,
          file: "./data/topics/longreads.json",
        },
      ],
    };

    await page.route("**/data/index.json", (route) =>
      route.fulfill({ json: mixedIndex })
    );
    await gotoApp(page);
    await expect(page.getByTestId("topic-pill-visuals")).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    const expected = estimatePack(mixedIndex.topics, 60);
    const flatAverage = Math.round(((10_000 + 900_000) / 20) * expected.stories);
    // The two prices really differ, or the assertion below proves nothing.
    expect(expected.bytes).not.toBe(flatAverage);

    const estimate = page.getByTestId("pack-estimate");
    await expect(estimate).toContainText(
      `≈ ${expected.stories} stories · ${formatBytes(expected.bytes)}`
    );
    await expect(estimate).not.toContainText(formatBytes(flatAverage));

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
    // T21b: a 1h buffered budget (23,100 words ≈ 15 slots) carries the whole
    // twelve-story catalog, so availability — not the budget — is the cap.
    await expect(estimate).toContainText("≈ 12 stories");
    // Issue — the estimate is just the promise: stories and megabytes. The old
    // `· extra reading` suffix asked travellers to decode the buffer.
    await expect(estimate).not.toContainText("extra reading");
    await expect(estimate).not.toContainText("Text only");

    // The estimate sits above the primary action, never below the fold.
    const packButton = page.getByRole("button", { name: "Pack for flight" });
    const estimateBox = await estimate.boundingBox();
    const packBox = await packButton.boundingBox();
    expect(estimateBox).not.toBeNull();
    expect(packBox).not.toBeNull();
    expect(estimateBox!.y).toBeLessThan(packBox!.y);

    // A longer flight cannot promise more than the chapters hold.
    await page.getByTestId("flight-length-180").click();
    await expect(estimate).toContainText("≈ 12 stories");

    // Dropping five of the six chapters leaves exactly two stories to promise.
    for (const id of ["longreads", "science", "breaks", "culture", "world"]) {
      await page.getByTestId(`topic-pill-${id}`).click();
      await expect(page.getByTestId(`topic-pill-${id}`)).toHaveAttribute(
        "aria-pressed",
        "false"
      );
    }
    await expect(estimate).toContainText("≈ 2 stories");

    // No topics at all: the card stops promising anything.
    await page.getByTestId("topic-pill-tech").click();
    await expect(estimate).toBeHidden();
    await expect(page.getByText("Pick at least one topic to pack.")).toBeVisible();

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
    await expect(estimate).toContainText("≈ 4 stories");
    await expect(estimate).not.toContainText("extra reading");

    // Image-lite changes the bytes, never the number of stories promised, and
    // says so in two words instead of a decoded suffix.
    await expandMoreOptions(page);
    await page.getByRole("switch", { name: "Text only" }).click();
    await expect(estimate).toContainText("≈ 4 stories");
    await expect(estimate).toContainText("Text only");

    await page.getByRole("button", { name: "Pack for flight" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline", {
      timeout: 20_000,
    });

    // One primary action at a time: the estimate retires when the handoff lands.
    await expect(page.getByTestId("open-edition")).toBeVisible();
    await expect(estimate).toBeHidden();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

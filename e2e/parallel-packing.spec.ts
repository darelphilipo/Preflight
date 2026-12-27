import { expect, test, type Page } from "@playwright/test";
import {
  FAST_IMAGE_CONCURRENCY,
  IMAGE_CONCURRENCY,
  estimateSecondsLeft,
  nextLaneCount,
  IMAGE_FETCH_ATTEMPTS,
  IMAGE_TIMEOUT_MS,
  createImageBudget,
  runWithConcurrency,
} from "../src/lib/flightPacker";
import {
  GENERATED_AT,
  IMAGE_BYTES,
  makeArticle,
  type TestIndex,
  type TestTopicPayload,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  readTable,
  waitForAnalyticsEvent,
  watchForErrors,
  type AnalyticsEventRow,
} from "./support/harness";

/**
 * T15c-a — parallel image verification.
 *
 * Airport Wi-Fi is the reason this exists: a twenty-photo edition used to wait
 * for one request after another, so a single slow CDN stretched a one-minute
 * pack into several. Images now verify through a bounded pool of
 * `IMAGE_CONCURRENCY` (6) requests, each with its own `IMAGE_TIMEOUT_MS`
 * deadline, while one budget meter keeps the 45 MB ceiling exact — six
 * simultaneous completions may never overshoot it.
 *
 * Two rules are proven in Node (fast, deterministic) and one against the real
 * packer in Chromium (the behaviour that actually ships):
 *
 *  1. the pool never exceeds six in flight and processes every item in order;
 *  2. reservations are serialised, so `used` can never pass the ceiling and a
 *     refused reservation writes nothing;
 *  3. a real pack opens up to six downloads at once, a dropped socket is
 *     retried once, and one stalled image is abandoned after its retry instead
 *     of hanging the whole flight.
 */

test.use({ serviceWorkers: "block" });

/** A one-topic catalog where every story is short, so all of them pack. */
function batchIndex(count: number, name = "Batched"): TestIndex {
  return {
    version: 2,
    generatedAt: GENERATED_AT,
    totalArticles: count,
    totalImagesBytes: count * IMAGE_BYTES.byteLength,
    topics: [
      {
        id: "tech",
        name,
        articleCount: count,
        estimatedBytes: count * 2_000,
        file: "./data/topics/tech.json",
      },
    ],
  };
}

function batchTopic(imageUrlsFor: (index: number) => string[]): TestTopicPayload {
  const count = 8;

  return {
    generatedAt: GENERATED_AT,
    topic: { id: "tech", name: "Batched" },
    articles: Array.from({ length: count }, (_, position) => ({
      ...makeArticle(position + 1, "tech"),
      // Short stories so the 1-hour word budget keeps every card (and its photo).
      wordCount: 1_000,
      readMinutes: 4,
      estimatedBytes: 2_000,
      imageUrls: imageUrlsFor(position + 1),
    })),
  };
}

/** Serve a catalog whose images answer only after `delayMs`. */
async function mockSlowImages(
  page: Page,
  payload: TestTopicPayload,
  options: { delayMs: number; stalls?: Set<string> }
): Promise<{ peakInFlight: () => number; requests: () => number }> {
  let inFlight = 0;
  let peak = 0;
  let requests = 0;

  await page.route("**/data/index.json", (route) =>
    route.fulfill({ json: batchIndex(payload.articles.length) })
  );
  await page.route("**/data/topics/tech.json", (route) => route.fulfill({ json: payload }));
  await page.route("**/data/images/**", async (route) => {
    // Ignore <img> requests from the auto-opened #read edition so only the
    // packer's own fetch() traffic is measured.
    if (route.request().resourceType() === "image") {
      await route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES });
      return;
    }

    requests += 1;
    inFlight += 1;
    peak = Math.max(peak, inFlight);

    try {
      const path = new URL(route.request().url()).pathname;

      if (options.stalls && [...options.stalls].some((name) => path.endsWith(name))) {
        // Never answer: only the packer's own deadline can end this request.
        await new Promise((resolve) => setTimeout(resolve, 30_000));
        await route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES });
        return;
      }

      await new Promise((resolve) => setTimeout(resolve, options.delayMs));
      await route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES });
    } catch {
      // The packer abandoned the request (deadline) or the page closed.
    } finally {
      inFlight -= 1;
    }
  });

  return { peakInFlight: () => peak, requests: () => requests };
}

async function packFromBoardingCard(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Download to read offline" }).click();
  // A finished user download lands on #read; return to Preflight so the spec
  // can read the ready/partial handoff. The deadline case spends two 20 s
  // attempts on one stalled photo, so allow for it here.
  await expect(page.getByTestId("cover-story")).toBeVisible({ timeout: 60_000 });
  await primaryNav(page).getByRole("button", { name: "Preflight" }).click();
  await expect(page.getByTestId("flight-ready")).toBeVisible({ timeout: 60_000 });
}

test.describe("parallel packing", () => {
  test("the pool never exceeds six in flight and keeps array order", async () => {
    const items = Array.from({ length: 20 }, (_, index) => index);
    const order: number[] = [];
    let inFlight = 0;
    let peak = 0;

    await runWithConcurrency(items, IMAGE_CONCURRENCY, async (item) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      order.push(item);
      await new Promise((resolve) => setTimeout(resolve, 2));
      inFlight -= 1;
    });

    // Exactly six: twenty items keep every worker busy from the first tick.
    expect(peak).toBe(IMAGE_CONCURRENCY);
    expect(peak).toBeLessThanOrEqual(IMAGE_CONCURRENCY);
    // Dispatch order is the queue order, which is what keeps story heroes ahead
    // of the gallery photos that are appended after them.
    expect(order).toEqual(items);
  });

  test("quick photos open more lanes, a slow one closes them, and nothing is lost", async () => {
    let lanes = IMAGE_CONCURRENCY;
    let inFlight = 0;
    let peak = 0;
    const seen: number[] = [];
    const items = Array.from({ length: 120 }, (_, index) => index);
    await runWithConcurrency(
      items,
      lanes,
      async (item) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        // The same delay for all, so whole groups finish in one tick.
        await new Promise((resolve) => setTimeout(resolve, 2));
        inFlight -= 1;
        seen.push(item);
        lanes = nextLaneCount(lanes, item % 40 === 39 ? 9_000 : 200);
      },
      undefined,
      () => lanes
    );
    expect(peak).toBe(FAST_IMAGE_CONCURRENCY);
    expect(seen.sort((a, b) => a - b)).toEqual(items);

    expect(nextLaneCount(9, 3_000)).toBe(9);
    expect(nextLaneCount(12, 5_000)).toBe(IMAGE_CONCURRENCY);
    expect(nextLaneCount(6, 20_000)).toBe(IMAGE_CONCURRENCY);
  });

  test("a failing worker rejects the whole run", async () => {
    await expect(
      runWithConcurrency([1, 2, 3], 2, async (item) => {
        if (item === 2) throw new Error("boom");
      })
    ).rejects.toThrow("boom");
  });

  test("the time left follows the work still to do", () => {
    expect(estimateSecondsLeft(100, 5_000, 9_000)).toBeNull();
    expect(estimateSecondsLeft(1_000, 5_000, 1_000)).toBeNull();
    expect(estimateSecondsLeft(1_000, 5_000, 10_000)).toBe(40);
    expect(estimateSecondsLeft(5_000, 5_000, 10_000)).toBeNull();
  });

  test("a short list and an empty list stay inside the pool", async () => {
    let inFlight = 0;
    let peak = 0;

    await runWithConcurrency([1, 2], IMAGE_CONCURRENCY, async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      inFlight -= 1;
    });

    expect(peak).toBe(2);

    let ran = 0;
    await runWithConcurrency([], IMAGE_CONCURRENCY, async () => {
      ran += 1;
    });
    expect(ran).toBe(0);
  });

  test("the byte ceiling holds when reservations land together", async () => {
    const budget = createImageBudget(100);
    const written: number[] = [];
    const sizes = [20, 20, 20, 20, 20, 20, 20];

    const results = await Promise.all(
      sizes.map((size) =>
        budget.commit(size, async () => {
          // A real cache write, so the meter is reserving around real work.
          await new Promise((resolve) => setTimeout(resolve, 1));
          written.push(size);
        })
      )
    );

    // 100 / 20 = five photos; the remaining two are refused, not truncated.
    expect(results.filter(Boolean)).toHaveLength(5);
    expect(written).toHaveLength(5);
    expect(budget.used).toBe(100);
    expect(budget.used).toBeLessThanOrEqual(100);
    expect(budget.used).toBe(written.reduce((sum, size) => sum + size, 0));
  });

  test("an oversized or failed reservation writes and counts nothing", async () => {
    const budget = createImageBudget(50);
    let wrote = false;

    expect(
      await budget.commit(51, async () => {
        wrote = true;
      })
    ).toBe(false);
    expect(wrote).toBe(false);
    expect(budget.used).toBe(0);

    expect(
      await budget.commit(10, async () => {
        throw new Error("cache refused the write");
      })
    ).toBe(false);
    expect(budget.used).toBe(0);
  });

  test("a real pack verifies images in parallel, a few at a time", async ({ page }) => {
    const errors = watchForErrors(page);
    const payload = batchTopic((index) => [`./data/images/batch-${index}.webp`]);
    const tracker = await mockSlowImages(page, payload, { delayMs: 120 });

    await gotoApp(page);
    await packFromBoardingCard(page);

    const peak = tracker.peakInFlight();
    expect(peak).toBeGreaterThan(1); // really parallel, not a renamed sequence
    expect(peak).toBeLessThanOrEqual(FAST_IMAGE_CONCURRENCY);
    expect(tracker.requests()).toBe(8);

    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline");
    await expect(page.getByTestId("flight-ready")).not.toContainText("missing");

    const completed = await waitForAnalyticsEvent(page, "pack_completed");
    expect(completed.props).toMatchObject({
      status: "ready",
      articleCount: 8,
      verifiedImageCount: 8,
      totalImages: 8,
    });

    const editions =
      await readTable<{ status: string; verifiedImageCount: number; totalBytes: number }>(
        page,
        "editions"
      );
    expect(editions?.[0]).toMatchObject({ status: "ready", verifiedImageCount: 8 });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("a transient image failure is retried and the photo still lands", async ({ page }) => {
    const errors = watchForErrors(page);
    const payload = batchTopic((index) => [`./data/images/retry-${index}.webp`]);
    const attempts = new Map<string, number>();

    await page.route("**/data/index.json", (route) =>
      route.fulfill({ json: batchIndex(payload.articles.length) })
    );
    await page.route("**/data/topics/tech.json", (route) => route.fulfill({ json: payload }));
    await page.route("**/data/images/**", (route) => {
      // Ignore <img> requests from the auto-opened #read edition so only the
      // packer's own fetch() attempts are counted.
      if (route.request().resourceType() === "image") {
        return route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES });
      }

      const path = new URL(route.request().url()).pathname;
      const count = (attempts.get(path) ?? 0) + 1;
      attempts.set(path, count);

      // One dropped socket: the packer's single retry must recover the photo.
      if (path.endsWith("retry-3.webp") && count === 1) {
        return route.abort("failed");
      }

      return route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES });
    });

    await gotoApp(page);
    await packFromBoardingCard(page);

    expect([...attempts.entries()].find(([path]) => path.endsWith("/retry-3.webp"))?.[1]).toBe(
      IMAGE_FETCH_ATTEMPTS
    );
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline");
    await expect(page.getByTestId("flight-ready")).not.toContainText("missing");

    const completed = await waitForAnalyticsEvent(page, "pack_completed");
    expect(completed.props).toMatchObject({
      status: "ready",
      articleCount: 8,
      verifiedImageCount: 8,
      totalImages: 8,
    });

    await expectNoHorizontalOverflow(page);
    // The dropped request is Chromium's own network noise, not an app error.
    expectNoErrors(errors, {
      allowConsole: [/net::ERR_|Failed to load resource/i],
    });
  });

  test("one stalled image is abandoned at the deadline, not waited on forever", async ({
    page,
  }) => {
    // Two 20 s attempts plus the retry backoff: the deadline test legitimately
    // outlives the default 30 s budget.
    test.setTimeout(150_000);

    const errors = watchForErrors(page);
    const payload = batchTopic((index) => [`./data/images/story-${index}.webp`]);
    const tracker = await mockSlowImages(page, payload, {
      delayMs: 0,
      stalls: new Set(["story-2.webp"]),
    });

    const startedAt = Date.now();
    await gotoApp(page);
    await packFromBoardingCard(page);
    const elapsedMs = Date.now() - startedAt;

    // The pack settles on its own: it never waits for the stalled response, but
    // the stalled photo does get its one retry before being left for later. The
    // background saving may already have asked for it once more by now.
    expect(elapsedMs).toBeLessThan(IMAGE_TIMEOUT_MS * IMAGE_FETCH_ATTEMPTS + 25_000);
    expect(tracker.requests()).toBeGreaterThanOrEqual(payload.articles.length + 1);
    expect(tracker.requests()).toBeLessThanOrEqual(payload.articles.length + 2);

    // The other seven photos still made it, and the flight is honest about the
    // one that did not (a missing story photo is `partial`, never `ready`).
    await expect(page.getByTestId("flight-ready")).toContainText("1 photo missing");

    const editions =
      await readTable<{ status: string; verifiedImageCount: number }>(page, "editions");
    expect(editions?.[0]).toMatchObject({ status: "partial", verifiedImageCount: 7 });

    const completed = await waitForAnalyticsEvent(page, "pack_completed");
    expect(completed.props).toMatchObject({
      status: "partial",
      verifiedImageCount: 7,
      totalImages: 8,
    });

    const queued = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
    expect(queued.some((row) => row.name === "pack_failed")).toBe(false);

    await expectNoHorizontalOverflow(page);
    // The aborted request is Chromium's own noise, not an app error.
    expectNoErrors(errors, {
      allowConsole: [/net::ERR_|Failed to load resource/i],
    });
  });
});


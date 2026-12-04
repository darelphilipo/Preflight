import { expect, test, type Page } from "@playwright/test";
import {
  mockCatalog,
  packAndOpenMagazine,
  waitForBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  readTable,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";
import {
  ABANDONED_MAX_PROGRESS,
  ABANDONED_MIN_ACTIVE_MS,
  MIN_VALID_WPM,
  shouldReportAbandonment,
} from "../src/lib/readingSpeed";

/**
 * T13a-b-a — the cabin reader measures *real* reading time.
 *
 * The engine (T13a-a) is pure and already proven; this spec proves the wiring:
 * a hidden tab earns nothing, a finished story calibrates the device, an
 * impossible sample writes no pace at all, and a skim is recorded honestly.
 * Both viewports (mobile 390x844 and desktop 1280x800) run every case.
 *
 * Time is driven with `page.clock`, because `MIN_SAMPLE_ACTIVE_MS` is 20 real
 * seconds — a fake clock keeps the suite honest *and* fast.
 */

test.use({ serviceWorkers: "block" });

type PreferenceRow = { key: string; value: unknown };

/** The shared fixture's cover story: 3,000 words, priced at 14 minutes. */
const STORY_WORDS = 3_000;

async function openCoverStory(page: Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
  await page.getByTestId("open-cover-story").click();
  await expect(page.getByTestId("article-reader")).toBeVisible();
}

/** Advance the fake clock in readable chunks, touching the page each chunk. */
async function simulateReading(page: Page, totalMs: number, stepMs = 20_000): Promise<void> {
  let elapsed = 0;

  while (elapsed < totalMs) {
    const step = Math.min(stepMs, totalMs - elapsed);
    await page.clock.fastForward(step);
    // A real interaction, so the idle window never expires mid-read.
    await page.keyboard.press("Shift");
    elapsed += step;
  }
}

/**
 * Bring the reader's bar back before tapping Back.
 *
 * Scrolling down auto-hides it (`inert` + translated off-screen), so a spec that
 * finishes a story and then closes it must scroll home first.
 */
async function revealReaderBar(page: Page): Promise<void> {
  await page.getByTestId("reader-scroll").evaluate((element) => {
    element.scrollTop = 0;
    element.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  await expect(page.getByTestId("reader-bar")).toHaveAttribute("data-hidden", "false");
}

async function preference(page: Page, key: string): Promise<unknown> {
  const rows = await readTable<PreferenceRow>(page, "preferences");
  return rows?.find((row) => row.key === key)?.value;
}

test.describe("reading pace in the cabin reader", () => {
  test("a finished story calibrates the pace, and only counts leave the device", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await page.clock.install();

    await openCoverStory(page);

    // An uncalibrated device has written no pace yet.
    expect(await preference(page, "personalWpm")).toBeUndefined();

    // ~400 active seconds for a 3,000-word story is 450 wpm: brisk, plausible.
    await simulateReading(page, 400_000);

    await page.getByTestId("reader-scroll").evaluate((element) => {
      element.scrollTop = element.scrollHeight - element.clientHeight;
    });
    await expect(page.getByTestId("reader-finished")).toBeVisible();

    const completed = await waitForAnalyticsEvent(page, "article_completed");
    expect(completed.props).toMatchObject({
      topicId: "tech",
      sourceId: "ars-technica",
      readMinutes: 14,
    });
    expect(completed.props.activeSeconds as number).toBeGreaterThan(0);
    expect(completed.props.wpmBucket).toBe("brisk");

    // The receipt is counts, a bucket and a feed slug: no words, no title, no URL.
    const serialised = JSON.stringify(completed.props);
    expect(serialised).not.toContain("tech story 1");
    expect(serialised).not.toContain(String(STORY_WORDS));
    expect(serialised).not.toMatch(/https?:/);

    // The device now has a stored pace — the median of the samples it kept.
    await expect
      .poll(async () => preference(page, "personalWpm"), {
        message: "a trusted sample should calibrate the device",
      })
      .toBeGreaterThanOrEqual(MIN_VALID_WPM);

    const samples = (await preference(page, "personalWpmSamples")) as number[];
    expect(Array.isArray(samples)).toBe(true);
    expect(samples).toHaveLength(1);
    // ~3,000 words in ~400 s of active reading: a plausible brisk pace.
    expect(samples[0]).toBeGreaterThanOrEqual(300);
    expect(samples[0]).toBeLessThanOrEqual(600);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("an impossible sample writes no pace and leaves the masthead alone", async ({ page }) => {
    const errors = watchForErrors(page);
    await page.clock.install();

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // Uncalibrated: the cover still promises the packed 56 minutes.
    await packAndOpenMagazine(page);
    await expect(page.getByTestId("edition-time-left")).toContainText("56m");

    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();

    // Scrolling to the end immediately is a skim, not a measurement.
    await page.getByTestId("reader-scroll").evaluate((element) => {
      element.scrollTop = element.scrollHeight - element.clientHeight;
    });
    await expect(page.getByTestId("reader-finished")).toBeVisible();

    const completed = await waitForAnalyticsEvent(page, "article_completed");
    expect(completed.props).toMatchObject({ topicId: "tech", readMinutes: 14 });
    expect(completed.props.activeSeconds).toBe(0);
    expect(completed.props).not.toHaveProperty("wpmBucket");

    // Nothing was trusted, so nothing was stored.
    expect(await preference(page, "personalWpm")).toBeUndefined();
    expect(await preference(page, "personalWpmSamples")).toBeUndefined();

    // Back on the cover, the uncalibrated numbers are exactly today's.
    await revealReaderBar(page);
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("edition-time-left")).toContainText("42m");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("a hidden tab earns no active time, and a skim is recorded honestly", async ({ page }) => {
    const errors = watchForErrors(page);
    await page.clock.install();

    await openCoverStory(page);

    // The traveller pockets the phone: the page is open, but not being read.
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await simulateReading(page, 60_000);

    // Back on the story, reading for a real 15 seconds.
    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "visible",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await simulateReading(page, 15_000, 5_000);

    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    const abandoned = await waitForAnalyticsEvent(page, "article_abandoned");
    expect(abandoned.props).toMatchObject({
      topicId: "tech",
      sourceId: "ars-technica",
      scrollPercent: 0,
    });

    // 75 simulated seconds, but only the visible 15 are credited — the hidden
    // hour never becomes reading time.
    const activeSeconds = abandoned.props.activeSeconds as number;
    expect(activeSeconds).toBeGreaterThanOrEqual(10);
    expect(activeSeconds).toBeLessThan(25);

    // No pace came out of a skim.
    expect(await preference(page, "personalWpm")).toBeUndefined();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

test.describe("abandonment rule", () => {
  test("only a real, early departure counts as abandoned", () => {
    expect(
      shouldReportAbandonment({
        activeMs: ABANDONED_MIN_ACTIVE_MS,
        progress: 0.1,
        completed: false,
      })
    ).toBe(true);

    // A glance is not a verdict on the feed.
    expect(
      shouldReportAbandonment({ activeMs: ABANDONED_MIN_ACTIVE_MS - 1, progress: 0, completed: false })
    ).toBe(false);

    // At a quarter read (and beyond) the traveller did not abandon it.
    expect(
      shouldReportAbandonment({
        activeMs: 60_000,
        progress: ABANDONED_MAX_PROGRESS,
        completed: false,
      })
    ).toBe(false);

    // A finished story, or one that was already read, is never "abandoned".
    expect(
      shouldReportAbandonment({ activeMs: 60_000, progress: 0, completed: true })
    ).toBe(false);
    expect(
      shouldReportAbandonment({
        activeMs: 60_000,
        progress: 0,
        completed: false,
        alreadyRead: true,
      })
    ).toBe(false);

    // Junk in, nothing out.
    expect(
      shouldReportAbandonment({ activeMs: Number.NaN, progress: 0, completed: false })
    ).toBe(false);
    expect(
      shouldReportAbandonment({ activeMs: 60_000, progress: Number.NaN, completed: false })
    ).toBe(false);
  });
});

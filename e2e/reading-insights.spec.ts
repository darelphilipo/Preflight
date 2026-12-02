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
  primaryNav,
  readTable,
  seedTable,
  waitForAnalyticsEvent,
  watchForErrors,
  type AnalyticsEventRow,
} from "./support/harness";

/**
 * T13b-a — the on-device Reading Insights card.
 *
 * The Saved tab's "Reading moments" card must answer four questions without a
 * network: how fast this traveller reads, which chapter they finish most, how
 * many stories they finished, and how much of it happened with the radios off.
 *
 * Both viewports (mobile 390x844 and desktop 1280x800) run every case, because
 * six tiles in a two-column grid are exactly where a phone layout overflows.
 *
 * Test 1 drives the real path (a story read to the end with a fake clock, as in
 * `reading-pace.spec.ts`). Test 2 seeds a week of receipts, because the UI
 * cannot produce twenty minutes of reading quickly — and because the join from
 * `topicId` to a chapter name is the part worth proving.
 */

test.use({ serviceWorkers: "block" });

type PreferenceRow = { key: string; value: unknown };

async function openPackedEdition(page: Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
}

async function openSavedTab(page: Page): Promise<void> {
  await primaryNav(page).getByRole("button", { name: "Saved" }).click();
  await expect(page.getByTestId("reading-stats")).toBeVisible();
}

/** Advance the fake clock in readable chunks, touching the page each chunk. */
async function simulateReading(page: Page, totalMs: number, stepMs = 20_000): Promise<void> {
  let elapsed = 0;

  while (elapsed < totalMs) {
    const step = Math.min(stepMs, totalMs - elapsed);
    await page.clock.fastForward(step);
    await page.keyboard.press("Shift");
    elapsed += step;
  }
}

/** The reader's bar auto-hides on scroll; bring it home before tapping Back. */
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

/** One receipt in the exact shape `trackEvent()` writes. */
function receipt(
  name: string,
  props: Record<string, string | number | boolean>,
  options: { offline?: boolean; createdAt: number }
): Omit<AnalyticsEventRow, "id"> {
  return {
    name,
    viewport: "mobile",
    isOffline: options.offline ?? false,
    props,
    createdAt: options.createdAt,
    synced: 0,
  };
}

test.describe("reading insights", () => {
  test("a finished story becomes the traveller's pace on the card", async ({ page }) => {
    const errors = watchForErrors(page);
    await page.clock.install();

    await openPackedEdition(page);

    // ~400 active seconds for the fixture's 3,000-word story: a plausible pace.
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await simulateReading(page, 400_000);

    await page.getByTestId("reader-scroll").evaluate((element) => {
      element.scrollTop = element.scrollHeight - element.clientHeight;
    });
    await expect(page.getByTestId("reader-finished")).toBeVisible();
    await waitForAnalyticsEvent(page, "article_completed");

    await revealReaderBar(page);
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    await openSavedTab(page);

    await expect(page.getByTestId("stats-stories")).toHaveText("1");
    await expect(page.getByTestId("stats-finished")).toHaveText("1");

    // The pace is the one the reader measured, shown in words per minute.
    await expect.poll(async () => preference(page, "personalWpm")).toBeGreaterThan(0);
    const storedWpm = (await preference(page, "personalWpm")) as number;
    await expect(page.getByTestId("stats-pace")).toHaveText(`${storedWpm} wpm`);
    await expect(page.getByTestId("stats-pace-hint")).toContainText(
      "measured from the stories you finish"
    );

    // 400 active seconds is ~7 minutes of real reading, all of it on Wi-Fi.
    const minutes = Number(await page.getByTestId("stats-minutes").textContent());
    expect(minutes).toBeGreaterThanOrEqual(6);
    expect(minutes).toBeLessThanOrEqual(7);
    await expect(page.getByTestId("stats-offline-minutes")).toHaveText("0");

    // The favourite chapter is named from the packed edition, not from an event.
    await expect(page.getByTestId("stats-topic")).toHaveText("Tech & Engineering");

    // The receipt describes the card's shape only: counts, minutes, a flag.
    const viewed = await waitForAnalyticsEvent(page, "reading_insights_viewed");
    expect(viewed.props).toMatchObject({
      storiesOpened: 1,
      storiesFinished: 1,
      offlineMinutes: 0,
      calibrated: true,
    });
    expect(typeof viewed.props.readingMinutes).toBe("number");

    const serialised = JSON.stringify(viewed.props);
    expect(serialised).not.toContain("Tech & Engineering");
    expect(serialised).not.toContain("tech story 1");
    expect(serialised).not.toContain(String(storedWpm));
    expect(serialised).not.toMatch(/https?:/);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("seeded history fills every tile, including the offline minutes", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    const now = Date.now();
    await seedTable(page, "analyticsQueue", [
      receipt("article_completed", { topicId: "tech", activeSeconds: 300 }, {
        offline: true,
        createdAt: now - 6_000,
      }),
      receipt("article_completed", { topicId: "tech", activeSeconds: 420 }, {
        offline: true,
        createdAt: now - 5_000,
      }),
      receipt("article_completed", { topicId: "science", activeSeconds: 180 }, {
        createdAt: now - 4_000,
      }),
      receipt("article_abandoned", { topicId: "tech", activeSeconds: 60 }, {
        offline: true,
        createdAt: now - 3_000,
      }),
      // Junk that must never inflate the card: no time, a bogus number, no topic.
      receipt("article_completed", { topicId: "tech", activeSeconds: -900 }, {
        createdAt: now - 2_000,
      }),
      receipt("article_opened", { topicId: "tech" }, { createdAt: now - 1_000 }),
    ]);
    await seedTable(page, "preferences", [
      { key: "personalWpm", value: 240, updatedAt: now },
    ]);

    await openSavedTab(page);

    // 300 + 420 + 180 + 60 seconds = 16 minutes; 780 s of it with the radios off.
    await expect(page.getByTestId("stats-finished")).toHaveText("4");
    await expect(page.getByTestId("stats-minutes")).toHaveText("16");
    await expect(page.getByTestId("stats-offline-minutes")).toHaveText("13");
    await expect(page.getByTestId("stats-pace")).toHaveText("240 wpm");
    await expect(page.getByTestId("stats-topic")).toHaveText("Tech & Engineering");
    await expect(page.getByTestId("stats-stories")).toHaveText("1");
    await expect(page.getByTestId("stats-pace-hint")).toContainText("measured from the stories");

    const viewed = await waitForAnalyticsEvent(page, "reading_insights_viewed");
    expect(viewed.props).toMatchObject({
      storiesOpened: 1,
      storiesFinished: 4,
      readingMinutes: 16,
      offlineMinutes: 13,
      calibrated: true,
    });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

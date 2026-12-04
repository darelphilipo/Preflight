import { expect, test, type Page } from "@playwright/test";
import {
  mockCatalog,
  mockInterludeCatalog,
  packAndOpenMagazine,
  waitForBoardingCard,
  waitForInterludeBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  seedTable,
  waitForAnalyticsEvent,
  watchForErrors,
  type AnalyticsEventRow,
} from "./support/harness";

/**
 * Issue #27 — the five live regressions in one focused gate.
 *
 *  1. Browser Back closes Settings, Wind Down, the lightbox and the Photos
 *     chapter one level at a time, never exiting the app, and the active
 *     chapter pill follows the URL immediately.
 *  2. BBC boilerplate (bylines, `Figure caption,`, empty bullets and the
 *     trailing "More on this story" module) is removed by the feed cleaner —
 *     covered as a pure unit in `live-bugs.spec.ts`.
 *  3. Visual interludes never reserve an empty tan slot.
 *  4. Saved says `1 MINUTE READ` and the uncalibrated pace hint no longer
 *     contradicts a finished story.
 *  5. Settings honestly reads the storage meter and flips `Simulate offline`
 *     on and off, with the clarified analytics copy.
 *
 * Both `mobile` (390x844) and `desktop` (1280x800) run every case.
 */

test.use({ serviceWorkers: "block" });

function tab(page: Page, name: "Pre-Flight" | "Edition" | "Saved") {
  return primaryNav(page).getByRole("button", { name });
}

async function openSettings(page: Page) {
  await page.getByTestId("open-settings").click();
  const dialog = page.getByTestId("settings-modal");
  await expect(dialog).toBeVisible();
  return dialog;
}

function receipt(
  name: string,
  props: Record<string, string | number | boolean>,
  createdAt: number
): Omit<AnalyticsEventRow, "id"> {
  return {
    name,
    viewport: "mobile",
    isOffline: false,
    props,
    createdAt,
    synced: 0,
  };
}

test.describe("issue #27 regressions", () => {
  test("Back steps out of Photos, Settings, the lightbox and Wind Down", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockInterludeCatalog(page);
    await gotoApp(page);
    await waitForInterludeBoardingCard(page);
    await packAndOpenMagazine(page);

    // Enter the Photos chapter through the interlude's `All N photos →` — the
    // second reported entry point, not just the chapter pill.
    const interlude = page.getByTestId("story-interlude").first();
    await interlude.scrollIntoViewIfNeeded();
    await interlude.getByTestId("interlude-show-all").click();
    await expect(page.getByTestId("photos-chapter")).toBeVisible();
    await expect(page).toHaveURL(/#edition\/photos$/);
    await expect(page.getByTestId("chapter-photos")).toHaveAttribute("aria-pressed", "true");

    // Settings opened *on top of* the Photos chapter: Back closes only the sheet
    // and leaves the Photos entry (and its lit pill) exactly where it was.
    const settings = await openSettings(page);
    await expect(page).toHaveURL(/#edition\/photos~preflightSettings$/);
    await page.goBack();
    await expect(settings).toHaveCount(0);
    await expect(page).toHaveURL(/#edition\/photos$/);
    await expect(page.getByTestId("photos-chapter")).toBeVisible();
    await expect(page.getByTestId("chapter-photos")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("chapter-all")).toHaveAttribute("aria-pressed", "false");
    await expect(tab(page, "Edition")).toHaveAttribute("aria-current", "page");
    await expect(primaryNav(page).locator('[aria-current="page"]')).toHaveCount(1);

    // A lightbox on the Photos entry is one more level: Back closes the viewer
    // and stays on the packed wall.
    const firstPhoto = page.getByTestId(/^gallery-photo-/).first();
    await firstPhoto.scrollIntoViewIfNeeded();
    await firstPhoto.click();
    await expect(page.getByTestId("gallery-viewer")).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId("gallery-viewer")).toHaveCount(0);
    await expect(page).toHaveURL(/#edition\/photos$/);
    await expect(page.getByTestId("chapter-photos")).toHaveAttribute("aria-pressed", "true");

    // Back once more leaves the Photos chapter for All stories, and the pill
    // styling moves with it in the same tick.
    await page.goBack();
    await expect(page).toHaveURL(/#edition$/);
    await expect(page.getByTestId("photos-chapter")).toHaveCount(0);
    await expect(page.getByTestId("story-list")).toBeVisible();
    await expect(page.getByTestId("chapter-all")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("chapter-photos")).toHaveAttribute("aria-pressed", "false");
    await expect(tab(page, "Edition")).toHaveAttribute("aria-current", "page");

    // Wind Down owns its own entry too: Back closes the overlay, not the app.
    const windDown = page.getByTestId("open-winddown");
    await windDown.scrollIntoViewIfNeeded();
    await windDown.click();
    await expect(page.getByTestId("winddown-overlay")).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId("winddown-overlay")).toHaveCount(0);
    await expect(page).toHaveURL(/#edition$/);
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(tab(page, "Edition")).toHaveAttribute("aria-current", "page");
    await expect(primaryNav(page).locator('[aria-current="page"]')).toHaveCount(1);

    // And nothing was left behind: one more Back reaches Pre-Flight normally.
    await page.goBack();
    await expect(page).toHaveURL(/#preflight$/);
    await expect(page.getByTestId("boarding-pass-header")).toBeVisible();
    await expect(tab(page, "Pre-Flight")).toHaveAttribute("aria-current", "page");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("interludes only show real pictures, never an empty tan slot", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockInterludeCatalog(page);
    await gotoApp(page);
    await waitForInterludeBoardingCard(page);
    await packAndOpenMagazine(page);

    const interludes = page.getByTestId("photo-interlude");
    await expect(interludes).toHaveCount(2);

    for (const interlude of await interludes.all()) {
      const thumbs = interlude.locator('[data-testid^="interlude-thumb-"]');
      await expect(thumbs).toHaveCount(2);
      for (const thumb of await thumbs.all()) {
        const src = await thumb.getAttribute("src");
        expect(src).toBeTruthy();
        expect(src).not.toBe("");
      }
    }

    // The wall above the fold also starts with a real image, not a placeholder.
    const firstWallThumb = page.getByTestId(/^gallery-thumb-/).first();
    await firstWallThumb.scrollIntoViewIfNeeded();
    await expect(firstWallThumb).toHaveAttribute("src", /data\/images\//);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("Saved says 1 MINUTE READ and explains an uncalibrated pace honestly", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    // One completed story, exactly one active minute, and no measured pace yet:
    // the combination that used to print "1 MINUTES READ" beside "1 FINISHED".
    await seedTable(page, "analyticsQueue", [
      receipt("article_completed", { topicId: "tech", activeSeconds: 60 }, Date.now()),
    ]);

    await tab(page, "Saved").click();
    await expect(page.getByTestId("reading-stats")).toBeVisible();

    await expect(page.getByTestId("stats-finished")).toHaveText("1");
    await expect(page.getByTestId("stats-minutes")).toHaveText("1");

    const minuteTile = page.getByTestId("stats-minutes").locator("..");
    await expect(minuteTile.getByText("Minute read", { exact: true })).toBeVisible();
    await expect(minuteTile.getByText("Minutes read", { exact: true })).toHaveCount(0);
    await expect(page.getByTestId("stats-pace-hint")).toContainText(
      "Read one full story in the reader to calibrate your pace."
    );

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("Settings reads the real storage and flips Simulate offline reliably", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    const dialog = await openSettings(page);

    // After packing, the meter must never briefly claim `0 B`; it waits for the
    // real edition row before rendering a number.
    const meter = dialog.getByTestId("storage-meter-value");
    await expect(meter).toHaveAttribute("data-loading", "false");
    await expect(meter).toContainText("of 45 MB");
    expect(await meter.textContent()).not.toMatch(/^0 B\b/);

    await expect(
      dialog.getByText("Opt out anytime, counted on this device, and never tied to you.", {
        exact: true,
      })
    ).toBeVisible();

    const toggle = dialog.getByTestId("simulate-offline");
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");

    const simulated = await waitForAnalyticsEvent(page, "offline_simulated");
    expect(simulated.props).toEqual({ enabled: true });

    await page.getByTestId("settings-close").click();
    await expect(page.getByTestId("settings-modal")).toHaveCount(0);
    await expect(page.getByTestId("offline-banner")).toContainText("Airplane mode");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

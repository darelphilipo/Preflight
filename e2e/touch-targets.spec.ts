import { expect, test, type Locator } from "@playwright/test";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  watchForErrors,
} from "./support/harness";
import {
  closeSettingsSheet,
  downloadForFlight,
  expandMoreOptions,
  mockCatalog,
  mockGalleryCatalog,
  openReadyPreflight,
  openSettingsSheet,
  packAndOpenMagazine,
  waitForBoardingCard,
} from "./support/catalogFixture";

/**
 * T5c-b — the 44px touch-target floor.
 *
 * A phone is a thumb, not a mouse. Every primary control (theme, tabs, chapters,
 * length, Mark read, Hide read, search, the four reader controls, and the Saved
 * tab's destructive/delivery actions) must be at least 44x44 CSS pixels, or the
 * traveller misses it while the plane is boarding.
 *
 * These assertions only run on the `mobile` project (390x844). The desktop
 * project still runs every test for the no-horizontal-overflow gate, but a
 * desktop pointer is allowed a slightly smaller control.
 */

test.use({ serviceWorkers: "block" });

const MIN_TOUCH_PX = 44;
/** Sub-pixel rounding is not a miss. */
const TOLERANCE = 0.5;

function onMobile(): boolean {
  return test.info().project.name === "mobile";
}

async function expectTouchTarget(locator: Locator, label: string): Promise<{ width: number; height: number }> {
  await expect(locator, `${label} is rendered`).toBeVisible();
  const box = await locator.boundingBox();
  expect(box, `${label} has a layout box`).not.toBeNull();

  const { width, height } = box as { width: number; height: number };
  expect(width, `${label} is ${width}px wide (needs ${MIN_TOUCH_PX}px)`).toBeGreaterThanOrEqual(
    MIN_TOUCH_PX - TOLERANCE
  );
  expect(height, `${label} is ${height}px tall (needs ${MIN_TOUCH_PX}px)`).toBeGreaterThanOrEqual(
    MIN_TOUCH_PX - TOLERANCE
  );
  return { width, height };
}

test.describe("touch targets", () => {
  test("the header theme cycler and the bottom tab bar are thumb-sized", async ({ page }) => {
    const errors = watchForErrors(page);
    await gotoApp(page);

    // T18b: one cycler instead of a three-button strip. It must clear 44px and
    // keep clear air from the ⚙ beside it, or a thumb hits the wrong control.
    const cycler = page.getByTestId("theme-cycle");
    if (onMobile()) {
      const box = await expectTouchTarget(cycler, "theme cycler");
      const gear = await page.getByTestId("open-settings").boundingBox();
      const origin = await cycler.boundingBox();
      const gap = (gear as { x: number }).x - ((origin as { x: number }).x + box.width);
      expect(gap, "gap between the theme cycler and ⚙").toBeGreaterThanOrEqual(4 - TOLERANCE);
    }

    // One tap walks the whole cycle and wraps back to Light.
    await expect(cycler).toHaveAttribute("data-theme-state", "light");
    await cycler.click();
    await expect(cycler).toHaveAttribute("data-theme-state", "sepia");
    await cycler.click();
    await expect(cycler).toHaveAttribute("data-theme-state", "oled");
    await cycler.click();
    await expect(cycler).toHaveAttribute("data-theme-state", "light");

    const tabs = primaryNav(page).getByRole("button");
    await expect(tabs).toHaveCount(3);
    if (onMobile()) {
      for (let index = 0; index < 3; index += 1) {
        await expectTouchTarget(tabs.nth(index), `bottom tab ${index + 1}`);
      }
    }

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the Edition filter, search and story controls meet the floor", async ({ page }) => {
    const errors = watchForErrors(page);
    await mockCatalog(page);
    await gotoApp(page);
    await packAndOpenMagazine(page);

    const mobile = onMobile();

    if (mobile) {
      await expectTouchTarget(page.getByTestId("hide-read"), "Hide read");
      await expectTouchTarget(page.getByTestId("chapter-all"), "All stories chapter pill");
      await expectTouchTarget(page.getByTestId("chapter-tech"), "Tech chapter pill");
      await expectTouchTarget(page.getByTestId("length-all"), "All length pill");
      await expectTouchTarget(page.getByTestId("length-quick"), "Quick length pill");
      await expectTouchTarget(page.getByTestId("length-deep"), "Deep length pill");
      // The cover story's own action, and a list card's action.
      await expectTouchTarget(page.getByTestId("mark-read-tech-1"), "cover Mark read");
      await expectTouchTarget(page.getByTestId("mark-read-tech-2"), "card Mark read");
      await expectTouchTarget(page.getByTestId("search-toggle"), "search toggle");
    }

    await page.getByTestId("search-toggle").click();
    await expect(page.getByTestId("search-input")).toBeVisible();
    if (mobile) {
      await expectTouchTarget(page.getByRole("button", { name: "Close search" }), "close search");
    }
    await page.getByRole("button", { name: "Close search" }).click();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the reader's five controls and its text-size buttons are thumb-sized", async ({ page }) => {
    const errors = watchForErrors(page);
    await mockCatalog(page);
    await gotoApp(page);
    await packAndOpenMagazine(page);

    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();

    if (onMobile()) {
      await expectTouchTarget(page.getByTestId("reader-back"), "reader Back");
      await expectTouchTarget(page.getByTestId("reader-theme"), "reader theme");
      // T16a+c-b: the live `~Xm left` / `% read` pill is a control now.
      await expectTouchTarget(
        page.getByTestId("reader-progress-pill"),
        "reader progress pill"
      );
      await expectTouchTarget(page.getByTestId("reader-typography"), "reader Text settings");
      await expectTouchTarget(page.getByTestId("reader-bookmark"), "reader Save");

      // T16a+c-a: the size controls moved into the `Aa` popover — they still
      // meet the floor there, along with every typeface/spacing choice.
      await page.getByTestId("reader-typography").click();
      await expect(page.getByTestId("reader-typography-popover")).toBeVisible();
      await expectTouchTarget(page.getByTestId("reader-font-down"), "reader smaller text");
      await expectTouchTarget(page.getByTestId("reader-font-up"), "reader larger text");
      await expectTouchTarget(page.getByTestId("reader-typeface-serif"), "reader serif");
      await expectTouchTarget(page.getByTestId("reader-spacing-airy"), "reader airy spacing");
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("reader-typography-popover")).toHaveCount(0);
    }

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the Saved tab's destructive and delivery controls meet the floor", async ({ page }) => {
    const errors = watchForErrors(page);
    await mockCatalog(page);
    await gotoApp(page);
    await packAndOpenMagazine(page);

    // Keep one story, so the Saved tab renders a real remove control and the
    // export buttons are enabled rather than sitting in their disabled state.
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await page.getByTestId("reader-bookmark").click();
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await expect(page.getByTestId("saved-bookmarks")).toBeVisible();

    if (onMobile()) {
      await expectTouchTarget(page.getByTestId("unbookmark-tech-1"), "unbookmark");
      await expectTouchTarget(page.getByTestId("export-markdown"), "Download file");
      await expectTouchTarget(page.getByTestId("copy-markdown"), "Copy");

      // T18b-b / T18c-b: the analytics switch and both destructive storage
      // actions now live in the ⚙ sheet.
      await page.getByTestId("open-settings").click();
      await expect(page.getByTestId("settings-modal")).toBeVisible();
      await expectTouchTarget(page.getByTestId("analytics-optout"), "analytics switch");
      await expectTouchTarget(page.getByTestId("reset-all"), "Erase everything");
    }

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the Preflight Repack link and both toggle rows are thumb-sized", async ({ page }) => {
    const errors = watchForErrors(page);
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // The two quiet switches are compact tracks, but the row around them is the
    // real thumb target — a 24px track on its own is a miss in a boarding queue.
    // T15a-b: Image-lite lives behind the disclosure; T18b-c moved the offline
    // simulator into the ⚙ sheet, so each row is measured where it now lives.
    if (onMobile()) {
      await expectTouchTarget(page.getByTestId("more-options-toggle"), "More options toggle");
    }
    await expandMoreOptions(page);

    if (onMobile()) {
      await expectTouchTarget(page.getByTestId("image-lite-row"), "Text only row");
    }

    await openSettingsSheet(page);
    if (onMobile()) {
      await expectTouchTarget(page.getByTestId("simulate-offline-row"), "Preview offline mode row");
    }

    // Tapping the row itself must flip the switch, not just the 24px track.
    const offlineSwitch = page.getByRole("switch", { name: "Preview offline mode" });
    await expect(offlineSwitch).toHaveAttribute("aria-checked", "false");
    await page.getByTestId("simulate-offline-row").click();
    await expect(offlineSwitch).toHaveAttribute("aria-checked", "true");
    await page.getByTestId("simulate-offline-row").click();
    await expect(offlineSwitch).toHaveAttribute("aria-checked", "false");
    await closeSettingsSheet(page);

    // Pack, then return to the card so the quiet Pack a new edition link
    // appears beside the retained handoff.
    await downloadForFlight(page);
    await openReadyPreflight(page);
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline");

    if (onMobile()) {
      await expectTouchTarget(page.getByTestId("repack"), "Pack a new edition link");
    }

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the boarding card's clear controls and the gallery viewer arrows meet the floor", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await mockGalleryCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    if (onMobile()) {
      // The quiet storage escape hatch, and the confirm/cancel pair it arms,
      // now live in the ⚙ sheet (T18c-b).
      await openSettingsSheet(page);
      await expectTouchTarget(page.getByTestId("clear-edition"), "Remove downloaded stories");
      await page.getByTestId("clear-edition").click();
      await expect(page.getByTestId("clear-edition-cancel")).toBeVisible();
      await expectTouchTarget(page.getByTestId("clear-edition"), "Confirm clear?");
      await expectTouchTarget(page.getByTestId("clear-edition-cancel"), "clear Cancel");
      await page.getByTestId("clear-edition-cancel").click();
      await expect(page.getByTestId("clear-edition-cancel")).toHaveCount(0);
      await closeSettingsSheet(page);
    }

    await packAndOpenMagazine(page);

    // The full-screen viewer's own navigation, which a thumb has to find in
    // the dark with the cabin lights off.
    const gallery = page.getByTestId("photo-gallery");
    await gallery.scrollIntoViewIfNeeded();
    await page.getByTestId("gallery-photo-commons-sunset-over-the-baltic-sea").click();
    await expect(page.getByTestId("gallery-viewer")).toBeVisible();

    if (onMobile()) {
      await expectTouchTarget(page.getByTestId("gallery-close"), "close photo gallery");
      await expectTouchTarget(page.getByTestId("gallery-prev"), "previous photo");
      await expectTouchTarget(page.getByTestId("gallery-next"), "next photo");
      await expectTouchTarget(page.getByTestId("gallery-source-link"), "photo source link");
    }

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

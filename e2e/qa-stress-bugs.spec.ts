import { expect, test } from "@playwright/test";
import {
  closeSettingsSheet,
  mockCatalog,
  openSettingsSheet,
  packAndOpenMagazine,
  waitForBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  seedPreference,
  watchForErrors,
} from "./support/harness";

/**
 * QA stress-test fixes.
 *
 * Five defects were reported from a hands-on pass:
 *  1. turning **Preview offline mode** back off left the banner and the disabled
 *     download button behind until a reload;
 *  2. a bookmark read `2 min` on READ but `4 min` in SAVED once a pace was
 *     calibrated (Saved read the packed estimate, not the measured one);
 *  3. the reader toolbar said `DIM` while Settings said `Dark`;
 *  4. Wind Down needed three taps on Play before the first sound started;
 *  5. Ars Technica/NPR repeated a caption or credit verbatim (covered by the
 *     pure cases in `e2e/live-bugs.spec.ts`).
 *
 * Runs on both the `mobile` (390x844) and `desktop` (1280x800) projects.
 */

test.use({ serviceWorkers: "block" });

test.describe("QA stress-test fixes", () => {
  test("Preview offline mode OFF clears the banner and re-enables downloads at once", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    const banner = page.getByTestId("offline-banner");
    const packButton = page.getByRole("button", { name: "Download to read offline" });

    // Toggle ON, then OFF while the sheet is still open: every subscriber must
    // follow the store immediately, not on the next visit or reload.
    await openSettingsSheet(page);
    await page.getByTestId("simulate-offline").click();
    await expect(banner).toBeVisible();
    await expect(packButton).toBeDisabled();

    await page.getByTestId("simulate-offline").click();
    await expect(page.getByTestId("simulate-offline")).toHaveAttribute(
      "aria-checked",
      "false"
    );
    await expect(banner).toHaveCount(0);
    await expect(packButton).toBeEnabled();
    await closeSettingsSheet(page);

    // The same handoff on READ: on → close, off → close, banner gone and the
    // boarding card's download button usable again after going back.
    await packAndOpenMagazine(page);
    await openSettingsSheet(page);
    await page.getByTestId("simulate-offline").click();
    await closeSettingsSheet(page);
    await expect(banner).toBeVisible();

    await openSettingsSheet(page);
    await page.getByTestId("simulate-offline").click();
    await closeSettingsSheet(page);
    await expect(banner).toHaveCount(0);

    await primaryNav(page).getByRole("button", { name: "Preflight" }).click();
    await expect(page.getByTestId("flight-ready")).toBeVisible();
    // Back on the boarding card, a fresh download works again straight away.
    await page.getByTestId("repack").click();
    await expect(
      page.getByRole("button", { name: "Download a fresh copy" })
    ).toBeEnabled();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("READ and SAVED price a bookmark at the same measured pace", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    // Keep the cover story, then calibrate the device at double the default pace:
    // 14 packed minutes become 7 at 440 wpm.
    await page.getByTestId("open-cover-story").click();
    await page.getByTestId("reader-bookmark").click();
    await expect(page.getByTestId("reader-bookmark")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await page.getByTestId("reader-back").click();

    await seedPreference(page, "personalWpm", 440);
    await page.reload({ waitUntil: "domcontentloaded" });
    await primaryNav(page).getByRole("button", { name: "Read" }).click();

    // READ: card and reader header.
    await expect(page.getByTestId("cover-story")).toContainText("Read story, 7 min");
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toContainText("7 min read");
    await page.getByTestId("reader-back").click();

    // SAVED: the row and the reader opened from it must say the same number.
    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    const saved = page.getByTestId("saved-story-tech-1");
    await expect(saved).toContainText("7 min read");

    await page.getByTestId("open-saved-tech-1").click();
    await expect(page.getByTestId("article-reader")).toContainText("7 min read");
    await expect(page.getByTestId("article-reader")).not.toContainText("14 min read");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the reader's third theme says DARK, like Settings", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);
    await page.getByTestId("open-cover-story").click();

    const html = page.locator("html");
    const theme = page.getByTestId("reader-theme");
    for (let step = 0; step < 3; step += 1) {
      if ((await html.getAttribute("data-theme")) === "oled") break;
      await theme.click();
    }

    await expect(html).toHaveAttribute("data-theme", "oled");
    await expect(theme).toHaveAttribute("aria-label", "Dark");
    // `DARK` is the on-screen word; `Dim` must be gone for good.
    expect((await theme.textContent())?.trim()).toBe("Dark");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the very first Play tap starts Wind Down", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    await page.getByTestId("open-winddown").click();
    const audio = page.getByTestId("winddown-audio");

    // The source is ready before the first tap: the old element was empty, so
    // Play had to load and start in the same gesture.
    await expect(audio).toHaveAttribute("src", /cabin-rain\.m4a$/);

    const play = page.getByTestId("winddown-play");
    await play.click();
    await expect(play).toHaveAttribute("data-playing", "true");
    await expect(play).toContainText("Pause");
    expect(
      await audio.evaluate((element) => !(element as HTMLAudioElement).paused)
    ).toBe(true);

    // A second tap is a real pause, not a silent "Paused." on a stopped track.
    await play.click();
    await expect(play).toHaveAttribute("data-playing", "false");
    await expect(page.getByTestId("winddown-status")).toContainText("Paused.");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

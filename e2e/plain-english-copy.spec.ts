import { expect, test } from "@playwright/test";
import {
  closeSettingsSheet,
  downloadForFlight,
  expandMoreOptions,
  mockCatalog,
  openReadyPreflight,
  openSettingsSheet,
  waitForBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  watchForErrors,
} from "./support/harness";

/**
 * Plain-English copy pass.
 *
 * A reader who only uses their phone to read should never have to decode
 * "Image-lite", "45 MB flight-safe cap", `Quick ≤ 5m`, "Kept passages" or a
 * coffee-cup icon with no name. This spec pins the traveller-facing wording of
 * every renamed label, the one-word theme captions in Settings, and the fact
 * that none of it pushes a 375x667 phone sideways.
 *
 * The `mobile` (390x844) and `desktop` (1280x800) projects both run the first
 * two cases; the 375x667 fold check is phone-only.
 */

const IPHONE_SE = { width: 375, height: 667 };

test.use({ serviceWorkers: "block" });

test.describe("plain-English copy", () => {
  test("the settings sheet names every control in words", async ({ page }) => {
    const errors = watchForErrors(page);
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    await openSettingsSheet(page);
    const dialog = page.getByTestId("settings-modal");
    await expect(dialog).toBeVisible();

    // Appearance: one plain word under each icon, so a coffee cup is not a
    // riddle and the darkest theme is simply "Dark".
    const themeGroup = dialog.getByRole("group", { name: "Reading theme" });
    for (const label of ["Light", "Sepia", "Dark"]) {
      const button = themeGroup.getByRole("button", { name: `${label} theme` });
      await expect(button).toBeVisible();
      await expect(button).toContainText(label);
    }

    // Storage speaks in actions, not cache internals.
    await expect(dialog.getByRole("heading", { name: "Storage" })).toBeVisible();
    await expect(dialog.getByTestId("clear-edition")).toHaveText("Remove downloaded stories");
    await expect(dialog.getByText("Keeps your bookmarks and highlights.")).toBeVisible();
    await expect(dialog.getByTestId("reset-all")).toHaveText("Erase everything");

    // The simulator is a preview of airplane mode, not a diagnostic.
    await expect(dialog.getByRole("heading", { name: "Test offline mode" })).toBeVisible();
    await expect(dialog.getByRole("switch", { name: "Preview offline mode" })).toBeVisible();
    await expect(dialog.getByTestId("settings-diagnostics")).toContainText(
      "Try airplane mode inside this app without turning off your Wi-Fi."
    );

    // About states what the app does, with no radios or backend jargon.
    await expect(dialog.getByTestId("settings-about-copy")).toContainText("works without internet");
    await expect(dialog.getByTestId("settings-about-copy")).not.toContainText("radios");

    // Android / browser Back still leaves the sheet on the screen behind it.
    await page.goBack();
    await expect(page.getByTestId("settings-modal")).toHaveCount(0);
    await expect(primaryNav(page)).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("names downloads, reading and the READ tab in first-time words", async ({ page }) => {
    const errors = watchForErrors(page);
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // The promise names what actually lands on the phone: articles, essays and
    // short stories — not "pack" or "edition".
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "Calm, ad-free reading — online or off."
    );
    await expect(page.getByTestId("hero-proof")).toHaveText(
      "From The Guardian, NASA, Ars Technica, BBC & more."
    );
    await expect(page.getByTestId("download-trust")).toHaveText(
      "No signup · No ads · Delete anytime"
    );
    await expect(
      page.getByText(
        /Pick your topics and download on Wi-Fi\. Read articles, essays, and short stories in airplane mode\./
      )
    ).toBeVisible();

    // Every share card repeats the same two sentences.
    for (const selector of [
      'meta[name="description"]',
      'meta[property="og:description"]',
      'meta[name="twitter:description"]',
    ]) {
      await expect(page.locator(selector)).toHaveAttribute(
        "content",
        "Pick your topics and download on Wi-Fi. Read articles, essays, and short stories in airplane mode. Free, ad-free, no login, zero tracking."
      );
    }

    // One plain download action, and no insider verbs anywhere on the card.
    await expect(page.getByRole("button", { name: "Download to read offline" })).toBeVisible();
    await expect(page.getByRole("button", { name: /Pack|Edition/ })).toHaveCount(0);

    // The middle tab reads READ while the route keeps its long-standing
    // `#read` hash, so saved links and history never break.
    await expect(primaryNav(page).getByTestId("nav-label-edition")).toHaveText("Read");
    await expect(primaryNav(page).getByRole("button", { name: "Edition" })).toHaveCount(0);

    // A finished download lands straight on Read with a plain confirmation.
    await downloadForFlight(page);
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(page.getByTestId("ready-toast")).toContainText("Ready offline · 4 stories");
    expect(new URL(page.url()).hash).toBe("#read");
    await expect(primaryNav(page).getByRole("button", { name: "Read" })).toHaveAttribute(
      "aria-current",
      "page"
    );

    // Browser / Android Back hands the READ tab back to PRE-FLIGHT with the
    // ready handoff still intact.
    await page.goBack();
    await expect(page.getByTestId("boarding-pass-header")).toBeVisible();
    await expect(primaryNav(page).getByRole("button", { name: "Preflight" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    await expect(page.getByTestId("packed-summary")).toContainText("Ready offline");
    await expect(page.getByTestId("open-edition")).toHaveText(/Start reading/);
    await expect(page.getByTestId("repack")).toHaveText("Download a fresh copy");

    await page.getByTestId("open-edition").click();
    await expect(page.getByTestId("cover-story")).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the boarding card, edition and saved tabs read in plain English", async ({ page }) => {
    const errors = watchForErrors(page);
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // The finished download opens Read straight away.
    await downloadForFlight(page);
    await expect(page.getByTestId("cover-story")).toBeVisible();

    // Returning to Preflight keeps the ready receipt: stories, not megabytes
    // or verified images — and the technical disclosure stays behind words.
    await openReadyPreflight(page);
    const summary = page.getByTestId("packed-summary");
    await expect(summary).toContainText("Ready offline");
    await expect(summary).toContainText("stories");
    await expect(summary).not.toContainText("MB");
    await expect(summary).not.toContainText("verified");
    await expect(summary).not.toContainText("Flight ready");

    await expandMoreOptions(page);
    const textOnly = page.getByTestId("image-lite-row");
    await expect(textOnly).toContainText("Text only");
    await expect(textOnly).toContainText("Skip photos when airport Wi-Fi is slow.");
    await expect(page.getByText("Light on phone storage")).toBeVisible();
    await expect(page.getByText("Stays small so it never clogs up your phone.")).toBeVisible();
    await expect(page.getByText("45 MB flight-safe cap")).toHaveCount(0);

    await page.getByTestId("open-edition").click();
    await expect(page.getByTestId("cover-story")).toBeVisible();

    // No fake step numbers, and no duplicate eyebrow: the reading list names itself.
    await expect(page.getByRole("heading", { name: "Your reading list" })).toBeVisible();
    await expect(page.getByText("Your edition", { exact: true })).toHaveCount(0);
    await expect(page.getByText(/Step 0\d/)).toHaveCount(0);

    // Length buckets are words, not maths.
    await expect(page.getByTestId("length-quick")).toHaveText("Short (under 5m)");
    await expect(page.getByTestId("length-deep")).toHaveText("Long (10m+)");

    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await expect(page.getByText("Saved", { exact: true }).first()).toBeVisible();
    await expect(page.getByRole("heading", { name: "Highlights" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Links for later" })).toBeVisible();
    await expect(page.getByText("Save a copy to your phone")).toBeVisible();
    await expect(
      page.getByText("Downloads your saved stories and highlights as a simple text file.")
    ).toBeVisible();
    await expect(page.getByTestId("reading-stats")).toContainText(
      "All reading stats stay private on your phone. Nothing is ever sent out."
    );
    await expect(page.getByText(/receipts from the air/)).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("leftover jargon reads in plain English from header to cabin", async ({ page }) => {
    const errors = watchForErrors(page);
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // The masthead names what the app holds, not a publishing term.
    await expect(page.getByTestId("header-subtitle")).toHaveText("Offline reading");

    // Pre-flight: the flight-length line speaks in hours, and the Text-only
    // explanation exists once — on the switch that actually toggles it.
    await expandMoreOptions(page);
    await expect(
      page.getByText("Pick 1, 3, or 6+ hours of reading to match your flight.")
    ).toBeVisible();
    await expect(page.getByText(/13,200 words per hour/)).toHaveCount(0);
    await expect(page.getByText("Skip photos when airport Wi-Fi is slow.")).toHaveCount(1);

    // Read screen: a reading list with topics, a search that says what it
    // searches, and a Wind Down line made of weather and music — not "pads".
    await downloadForFlight(page);
    await expect(page.getByRole("heading", { name: "Your reading list" })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Search downloaded stories — works offline" })
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "Topics" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Chapters" })).toHaveCount(0);
    await expect(
      page.getByText(/soft ambient music, already saved on this device/)
    ).toBeVisible();

    // The reader calls the Aa choice a font, not a typeface.
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await page.getByTestId("reader-typography").click();
    const popover = page.getByTestId("reader-typography-popover");
    await expect(popover.getByText("Font", { exact: true })).toBeVisible();
    await expect(popover.getByText("Typeface")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.getByTestId("reader-back").click();

    // Wind Down: two calming sounds saved on the device, soft ambient music.
    await page.getByTestId("open-winddown").click();
    const overlay = page.getByTestId("winddown-overlay");
    await expect(overlay).toContainText("Two calming sounds, already saved on this device.");
    await expect(overlay).toContainText("Soft, slow ambient music for night flights.");
    await expect(overlay).not.toContainText("pads");
    await overlay.getByTestId("winddown-close").click();

    // Settings: plain counts for privacy, stories in storage, stories saved.
    await openSettingsSheet(page);
    const dialog = page.getByTestId("settings-modal");
    await expect(dialog.getByTestId("analytics-sent")).toContainText("Topics downloaded");
    await expect(dialog.getByTestId("analytics-sent")).toContainText("just basic counts");
    await expect(dialog.getByText(/Removes the downloaded stories/)).toBeVisible();
    await expect(dialog.getByTestId("settings-about-copy")).toContainText(
      "Preflight saves stories to your browser on Wi-Fi"
    );
    await expect(dialog).not.toContainText("downloaded edition");
    await closeSettingsSheet(page);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the new labels fit a 375x667 phone without sideways scroll", async ({
    page,
  }, testInfo) => {
    test.skip(
      testInfo.project.name === "desktop",
      "375x667 is a phone viewport; the desktop project runs the 1280x800 pass"
    );

    const errors = watchForErrors(page);
    await page.setViewportSize(IPHONE_SE);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    await expandMoreOptions(page);
    await expect(page.getByTestId("image-lite-row")).toContainText("Text only");
    await expectNoHorizontalOverflow(page);

    await openSettingsSheet(page);
    const dialog = page.getByTestId("settings-modal");
    const themeGroup = dialog.getByRole("group", { name: "Reading theme" });

    // Three labelled themes stay inside the sheet, even at the narrowest phone.
    const groupBox = await themeGroup.boundingBox();
    const sheetBox = await dialog.boundingBox();
    expect(groupBox).not.toBeNull();
    expect(sheetBox).not.toBeNull();
    expect(groupBox!.x).toBeGreaterThanOrEqual(sheetBox!.x - 1);
    expect(groupBox!.x + groupBox!.width).toBeLessThanOrEqual(sheetBox!.x + sheetBox!.width + 1);
    for (const label of ["Light", "Sepia", "Dark"]) {
      await expect(themeGroup.getByRole("button", { name: `${label} theme` })).toBeVisible();
    }

    await closeSettingsSheet(page);
    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

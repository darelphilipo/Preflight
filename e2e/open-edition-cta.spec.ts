import { expect, test } from "@playwright/test";
import {
  downloadForFlight,
  mockCatalog,
  openReadyPreflight,
  waitForBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";

/**
 * T5e — the primary action flips in place after packing.
 *
 * The old handoff sat at the bottom of the verified result panel, below the
 * storage meter, so on a phone the traveller packed and then saw nothing
 * change above the fold. Now the same button they pressed becomes
 * "Open Edition →" with a one-line verified summary, and only reverts to
 * "Download to read offline" when a choice actually changes (or Repack is tapped).
 *
 * The service worker is blocked so `page.route` can serve the catalog itself.
 */

test.use({ serviceWorkers: "block" });

test.describe("open edition CTA", () => {
  test("flips the primary button in place and opens the edition", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // Before packing the primary action is still the pack button.
    await expect(page.getByTestId("open-edition")).toHaveCount(0);
    const packButton = page.getByRole("button", { name: "Download to read offline" });
    await expect(packButton).toBeVisible();

    await packButton.click();

    // A finished user-initiated download lands straight on #read with a short
    // confirmation toast, instead of stopping at a second confirmation tap.
    await expect(page.getByTestId("cover-story")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("ready-toast")).toContainText("Ready offline · 4 stories");
    await expect(page.getByTestId("packed-summary")).toHaveCount(0);
    expect(new URL(page.url()).hash).toBe("#read");
    await expect(primaryNav(page).getByRole("button", { name: "Read" })).toHaveAttribute(
      "aria-current",
      "page"
    );

    const autoOpened = await waitForAnalyticsEvent(page, "magazine_opened");
    expect(autoOpened.props).toMatchObject({
      articleCount: 4,
      flightMinutes: 60,
      source: "auto",
    });

    // Coming back to Preflight keeps the handoff: the edition is still there.
    await openReadyPreflight(page);

    // The same slot holds the handoff, with a compact verified summary.
    const openEdition = page.getByTestId("open-edition");
    await expect(openEdition).toBeVisible();
    await expect(openEdition).toContainText("Start reading");
    await expect(page.getByTestId("packed-summary")).toContainText("Ready offline");
    await expect(page.getByTestId("packed-summary")).toContainText("4 stories");
    await expect(page.getByTestId("packed-summary")).toContainText("offline");
    await expect(page.getByTestId("repack")).toBeVisible();
    await expect(page.getByTestId("repack")).toContainText("Download a fresh copy");
    await expect(page.getByRole("button", { name: "Download to read offline" })).toHaveCount(0);

    // Above the fold on both viewports — no scrolling needed to find the way in.
    await expect(openEdition).toBeInViewport();

    await openEdition.click();
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(primaryNav(page).getByRole("button", { name: "Read" })).toHaveAttribute(
      "aria-current",
      "page"
    );

    const opened = await waitForAnalyticsEvent(page, "magazine_opened");
    expect(opened.props).toMatchObject({
      articleCount: 4,
      flightMinutes: 60,
      source: "cta",
    });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("offers Download a fresh copy when a packed choice changes or a fresh copy is requested", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    await downloadForFlight(page);
    await openReadyPreflight(page);
    await expect(page.getByTestId("open-edition")).toBeVisible();

    // A topic change makes the packed edition no longer match the card, and the
    // CTA says plainly that packing again replaces it.
    await page.getByTestId("topic-pill-science").click();
    await expect(page.getByTestId("open-edition")).toHaveCount(0);
    await expect(page.getByTestId("packed-summary")).toHaveCount(0);
    const replace = page.getByRole("button", { name: "Download a fresh copy" });
    await expect(replace).toBeVisible();
    await expect(page.getByTestId("replace-reassurance")).toHaveText(
      "Replaces downloaded stories · keeps your bookmarks & highlights."
    );
    await expect(page.getByRole("button", { name: "Download to read offline" })).toHaveCount(0);

    // Repacking the changed choices auto-opens #read and restores the handoff.
    await replace.click();
    await expect(page.getByTestId("cover-story")).toBeVisible({ timeout: 20_000 });
    await openReadyPreflight(page);
    await expect(page.getByTestId("open-edition")).toBeVisible();
    await expect(page.getByTestId("replace-reassurance")).toHaveCount(0);

    // A flight-length change also retires the handoff...
    await page.getByTestId("flight-length-360").click();
    await expect(page.getByTestId("open-edition")).toHaveCount(0);
    await expect(replace).toBeVisible();

    // ...and the quiet Pack a new edition control does the same after a fresh pack.
    await replace.click();
    await expect(page.getByTestId("cover-story")).toBeVisible({ timeout: 20_000 });
    await openReadyPreflight(page);
    await expect(page.getByTestId("open-edition")).toBeVisible();
    await page.getByTestId("repack").click();
    await expect(page.getByTestId("open-edition")).toHaveCount(0);
    await expect(replace).toBeVisible();
    await expect(page.getByTestId("replace-reassurance")).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("a returning traveller gets the handoff without repacking", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    await downloadForFlight(page);
    await openReadyPreflight(page);

    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForBoardingCard(page);

    // The edition on the device is unchanged, so the primary action is "open".
    const openEdition = page.getByTestId("open-edition");
    await expect(openEdition).toBeVisible();
    await expect(page.getByTestId("packed-summary")).toContainText("4 stories");
    await expect(page.getByTestId("packed-summary")).toContainText("Ready offline");

    await openEdition.click();
    await expect(page.getByTestId("cover-story")).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

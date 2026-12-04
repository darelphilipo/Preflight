import { expect, test } from "@playwright/test";
import { mockCatalog, waitForBoardingCard } from "./support/catalogFixture";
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
 * "Pack for flight" when a choice actually changes (or Repack is tapped).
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
    const packButton = page.getByRole("button", { name: "Pack for flight" });
    await expect(packButton).toBeVisible();

    await packButton.click();
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline", {
      timeout: 20_000,
    });

    // The same slot now holds the handoff, with a compact verified summary.
    const openEdition = page.getByTestId("open-edition");
    await expect(openEdition).toBeVisible();
    await expect(openEdition).toContainText("Open Edition");
    await expect(page.getByTestId("packed-summary")).toContainText("Ready offline");
    await expect(page.getByTestId("packed-summary")).toContainText("4 stories");
    await expect(page.getByTestId("packed-summary")).toContainText("offline");
    await expect(page.getByTestId("repack")).toBeVisible();
    await expect(page.getByRole("button", { name: "Pack for flight" })).toHaveCount(0);

    // Above the fold on both viewports — no scrolling needed to find the way in.
    await expect(openEdition).toBeInViewport();

    await openEdition.click();
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(primaryNav(page).getByRole("button", { name: "Edition" })).toHaveAttribute(
      "aria-current",
      "page"
    );

    const opened = await waitForAnalyticsEvent(page, "magazine_opened");
    expect(opened.props).toMatchObject({ articleCount: 4, flightMinutes: 60 });

    // Coming back to Pre-Flight keeps the handoff: the edition is still there.
    await primaryNav(page).getByRole("button", { name: "Pre-Flight" }).click();
    await expect(page.getByTestId("open-edition")).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("reverts to Pack for flight when a choice changes or Repack is tapped", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    await page.getByRole("button", { name: "Pack for flight" }).click();
    await expect(page.getByTestId("open-edition")).toBeVisible({ timeout: 20_000 });

    // A topic change makes the packed edition no longer match the card.
    await page.getByTestId("topic-pill-science").click();
    await expect(page.getByTestId("open-edition")).toHaveCount(0);
    await expect(page.getByTestId("packed-summary")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Pack for flight" })).toBeVisible();

    // Repacking the changed choices restores the handoff.
    await page.getByRole("button", { name: "Pack for flight" }).click();
    await expect(page.getByTestId("open-edition")).toBeVisible({ timeout: 20_000 });

    // A flight-length change also retires the handoff...
    await page.getByTestId("flight-length-360").click();
    await expect(page.getByTestId("open-edition")).toHaveCount(0);

    // ...and the quiet Repack control does the same after a fresh pack.
    await page.getByRole("button", { name: "Pack for flight" }).click();
    await expect(page.getByTestId("open-edition")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("repack").click();
    await expect(page.getByTestId("open-edition")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Pack for flight" })).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("a returning traveller gets the handoff without repacking", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    await page.getByRole("button", { name: "Pack for flight" }).click();
    await expect(page.getByTestId("open-edition")).toBeVisible({ timeout: 20_000 });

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

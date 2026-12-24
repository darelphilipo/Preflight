import { expect, test } from "@playwright/test";
import {
  downloadForFlight,
  mockCatalog,
  mockLandingCatalog,
  openReadyPreflight,
  waitForBoardingCard,
  waitForLandingBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  watchForErrors,
} from "./support/harness";

/**
 * Issue — the first screen should show the magazine side of the catalog, and
 * "pack again" must never read like it appends to the edition already on the
 * device.
 *
 * Both viewports (mobile 390x844, desktop 1280x800) run these assertions; the
 * 390x720 fold is owned by `landing-fold.spec.ts`.
 */

test.use({ serviceWorkers: "block" });

test.describe("pre-flight clarity", () => {
  test("opens on the curated six and names the chapters behind the toggle", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockLandingCatalog(page);
    await gotoApp(page);
    await waitForLandingBoardingCard(page);

    // A first visit starts on the four mainstream chapters: News,
    // Entertainment, Light & Fun and Longreads.
    for (const id of ["world", "entertainment", "light", "longreads"]) {
      await expect(page.getByTestId(`topic-pill-${id}`)).toHaveAttribute(
        "aria-pressed",
        "true"
      );
    }
    // The remaining compact chapters are visible but not selected; Health is
    // no longer a default, so it waits behind the toggle.
    for (const id of ["tech", "science"]) {
      await expect(page.getByTestId(`topic-pill-${id}`)).toHaveAttribute(
        "aria-pressed",
        "false"
      );
    }
    await expect(page.getByTestId("topic-pill-health")).toHaveCount(0);

    const toggle = page.getByTestId("topics-toggle");
    await expect(toggle).toContainText("+ Health, Food & 3 more");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");

    await toggle.click();
    await expect(toggle).toContainText("Fewer topics");
    await expect(page.getByTestId("topic-pill-health")).toBeVisible();
    await expect(page.getByTestId("topic-pill-food")).toBeVisible();
    await expect(page.getByTestId("topic-pill-sports")).toBeVisible();
    await expect(page.getByTestId("topic-pill-life")).toBeVisible();
    await expect(page.getByTestId("topic-pill-business")).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("says Download a fresh copy when downloading would replace what is on the device", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    await downloadForFlight(page);
    await openReadyPreflight(page);

    // The ready-state secondary action now says what it does.
    const newEdition = page.getByTestId("repack");
    await expect(newEdition).toHaveText("Download a fresh copy");

    await newEdition.click();
    const replace = page.getByRole("button", { name: "Download a fresh copy" });
    await expect(replace).toBeVisible();
    await expect(page.getByTestId("replace-reassurance")).toHaveText(
      "Replaces downloaded stories · keeps your bookmarks & highlights."
    );
    await expect(page.getByRole("button", { name: "Download to read offline" })).toHaveCount(0);

    // Packing the replacement restores the normal handoff, and the reassurance
    // disappears with it.
    await replace.click();
    await expect(page.getByTestId("cover-story")).toBeVisible({ timeout: 20_000 });
    await openReadyPreflight(page);
    await expect(page.getByTestId("open-edition")).toBeVisible();
    await expect(page.getByTestId("replace-reassurance")).toHaveCount(0);

    // A flight-length change is a replacement too, not a second pack.
    await page.getByTestId("flight-length-360").click();
    await expect(replace).toBeVisible();
    await expect(page.getByTestId("replace-reassurance")).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

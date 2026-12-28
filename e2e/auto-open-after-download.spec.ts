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
  watchForErrors,
} from "./support/harness";

/**
 * Issue — auto-open `#read` after a user-initiated download.
 *
 * The pack used to stop at a second "Start reading" tap, losing half of the
 * finished flights. A successful download now lands straight on the magazine
 * with a short confirmation toast; returning to Preflight keeps the ready
 * handoff intact, and a cold boot never hijacks the landing screen.
 *
 * Both `mobile` (390x844) and `desktop` (1280x800) run every case.
 */

test.use({ serviceWorkers: "block" });

test.describe("auto-open read after download", () => {
  test("lands on #read with a transient toast and keeps Preflight ready", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await expect(page.getByTestId("home-cover")).toHaveAttribute("data-newcomer", "true");

    await downloadForFlight(page);

    await expect(page.getByTestId("cover-story")).toBeVisible();
    const toast = page.getByTestId("ready-toast");
    await expect(toast).toContainText("4 stories ready offline");
    await expect(toast).toHaveAttribute("role", "status");
    expect(new URL(page.url()).hash).toBe("#read");
    await expect(primaryNav(page).getByRole("button", { name: "Read" })).toHaveAttribute(
      "aria-current",
      "page"
    );

    // The confirmation is transient and leaves the magazine uncluttered.
    await expect(toast).toHaveCount(0, { timeout: 8_000 });

    // Browser Back lands on the retained ready handoff, never off the site.
    await page.goBack();
    await expect(page.getByTestId("flight-ready")).toContainText("4 stories ready offline");
    await expect(page.getByTestId("packed-summary")).toContainText("ready offline");
    // The line saying what the app does is only for people new to it.
    await expect(page.getByTestId("home-cover")).toHaveAttribute("data-newcomer", "false");
    await page.reload();
    await expect(page.getByTestId("flight-ready")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveClass("sr-only");
    await expect(page.getByTestId("open-edition")).toContainText("Start reading");
    await expect(page.getByTestId("repack")).toContainText("Download a fresh copy");
    await expect(primaryNav(page).getByRole("button", { name: "Preflight" })).toHaveAttribute(
      "aria-current",
      "page"
    );

    // The explicit handoff still works from the retained card.
    await page.getByTestId("open-edition").click();
    await expect(page.getByTestId("cover-story")).toBeVisible();
    expect(new URL(page.url()).hash).toBe("#read");
    await expect(page.getByTestId("ready-toast")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("a cold reload keeps its route and never replays the toast", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    await downloadForFlight(page);
    await openReadyPreflight(page);

    // Reload on Preflight: the stored edition shows the handoff, but hydration
    // must never navigate to #read on its own.
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForBoardingCard(page);
    await expect(page.getByTestId("cover-story")).toHaveCount(0);
    await expect(page.getByTestId("open-edition")).toBeVisible();
    await expect(page.getByTestId("ready-toast")).toHaveCount(0);
    expect(new URL(page.url()).hash).toBe("#preflight");

    // Reload directly on #read: stays read, still no toast from the old pack.
    await page.getByTestId("open-edition").click();
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(page.getByTestId("ready-toast")).toHaveCount(0);
    expect(new URL(page.url()).hash).toBe("#read");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

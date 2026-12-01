import { expect, test } from "@playwright/test";
import { expandMoreOptions, mockCatalog, waitForBoardingCard } from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  readTable,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";

/**
 * T3b — Simulate offline & Open Magazine handoff.
 *
 * The whole point of the boarding card is confidence before takeoff, so the
 * traveller can flip a switch, watch the app behave as if the radios were off,
 * and then step straight into the packed edition. These tests prove that:
 *  - the banner appears WITHOUT any real network loss (`navigator.onLine` stays
 *    true, so nothing here is faked by `context.setOffline`);
 *  - packing is blocked with honest wording while simulated offline;
 *  - the simulation is in memory only and never survives a reload;
 *  - Open Magazine lands on the Edition tab, even with the switch still on.
 *
 * The service worker is blocked so `page.route` can serve the catalog itself —
 * a worker would bypass Playwright routing.
 */

test.use({ serviceWorkers: "block" });

type TestEdition = { id: string; articleCount: number; status: string };

test.describe("offline simulation", () => {
  test("shows the airplane banner without dropping the real network", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    const banner = page.getByTestId("offline-banner");
    const toggle = page.getByRole("switch", { name: "Simulate offline" });

    // T15a-b: the simulator lives behind the one technical disclosure.
    await expandMoreOptions(page);
    await expect(banner).toHaveCount(0);
    await expect(toggle).toHaveAttribute("aria-checked", "false");

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("Airplane mode");

    // The radios never actually went off — this is a UI simulation only.
    expect(await page.evaluate(() => navigator.onLine)).toBe(true);

    // Analytics shares the override: the event itself is marked offline.
    const simulated = await waitForAnalyticsEvent(page, "offline_simulated");
    expect(simulated.props).toMatchObject({ enabled: true });
    expect(simulated.isOffline).toBe(true);

    // In-memory only: a reload must never trap the traveller in airplane mode.
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForBoardingCard(page);
    await expandMoreOptions(page);
    await expect(page.getByTestId("offline-banner")).toHaveCount(0);
    await expect(page.getByRole("switch", { name: "Simulate offline" })).toHaveAttribute(
      "aria-checked",
      "false"
    );

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("blocks packing while simulated offline, then packs once reconnected", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    const packButton = page.getByRole("button", { name: "Pack for flight" });
    const toggle = page.getByRole("switch", { name: "Simulate offline" });

    await expect(packButton).toBeEnabled();

    await expandMoreOptions(page);
    await toggle.click();
    await expect(packButton).toBeDisabled();
    await expect(page.getByTestId("offline-pack-hint")).toContainText(
      "Simulated airplane mode is on"
    );
    expect((await readTable<TestEdition>(page, "editions")) ?? []).toHaveLength(0);

    // Back online: the hint disappears and a real pack still completes.
    await toggle.click();
    await expect(packButton).toBeEnabled();
    await expect(page.getByTestId("offline-pack-hint")).toHaveCount(0);

    await packButton.click();
    await expect(page.getByTestId("flight-ready")).toContainText("Flight ready", {
      timeout: 20_000,
    });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("Open Magazine hands the packed edition to the Edition tab", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    await page.getByRole("button", { name: "Pack for flight" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("Flight ready", {
      timeout: 20_000,
    });

    // The handoff must work with the radios "off" — that is the whole promise.
    await expandMoreOptions(page);
    await page.getByRole("switch", { name: "Simulate offline" }).click();
    await expect(page.getByTestId("offline-banner")).toBeVisible();

    await page.getByTestId("open-edition").click();

    await expect(primaryNav(page).getByRole("button", { name: "Edition" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    // T4: the handoff lands on the real magazine cover, not a placeholder.
    await expect(page.getByTestId("cover-story")).toContainText("tech story 1");
    await expect(page.getByTestId("edition-time-left")).toContainText("42m");
    // The simulation follows the shell, not just the boarding card.
    await expect(page.getByTestId("offline-banner")).toBeVisible();

    const opened = await waitForAnalyticsEvent(page, "magazine_opened");
    expect(opened.props).toMatchObject({ articleCount: 3, flightMinutes: 60 });
    expect(opened.isOffline).toBe(true);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

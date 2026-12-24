import { expect, test } from "@playwright/test";
import { mockCatalog, waitForBoardingCard } from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";

/**
 * The quiet guide links at the bottom of the home page.
 *
 * Runs on BOTH viewports: `mobile` (390x844) and `desktop` (1280x800).
 */

const SLUGS = [
  "offline-reading-flights",
  "offline-commute-reading",
  "offline-reading-without-wifi",
  "distraction-free-reading",
  "pocket-alternative",
  "omnivore-instapaper-alternative",
];

test.describe("home page guide links", () => {
  test.use({ serviceWorkers: "block" });

  test("sit quietly at the bottom, open a guide, and Back returns", async ({ page }) => {
    const errors = watchForErrors(page);
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    const links = page.getByTestId("guide-links").getByRole("link");
    const hrefs = await links.evaluateAll((nodes) =>
      nodes.map((node) => new URL((node as HTMLAnchorElement).href).pathname)
    );
    expect(hrefs.map((href) => href.split("/").at(-2))).toEqual(SLUGS);

    // Small print, but still readable and thumb-sized.
    for (const link of await links.all()) {
      expect((await link.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(43.5);
      expect(
        await link.evaluate((node) => Number.parseFloat(getComputedStyle(node).fontSize))
      ).toBeGreaterThanOrEqual(12);
    }
    await expectNoHorizontalOverflow(page);

    await page.getByRole("link", { name: "No Wi-Fi" }).click();
    await expect(page).toHaveURL(/\/offline-reading-without-wifi\/$/);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Read articles without");

    await page.goBack();
    await waitForBoardingCard(page);
    await expect(page.getByTestId("guide-links")).toBeVisible();
    await waitForAnalyticsEvent(page, "guide_opened");
    expectNoErrors(errors);
  });

  test("step aside while a download is running", async ({ page }) => {
    await mockCatalog(page);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/data/topics/*.json*", async (route) => {
      await gate;
      await route.fallback().catch(() => {});
    });
    await gotoApp(page);
    await waitForBoardingCard(page);

    await page.getByRole("button", { name: "Download to read offline" }).click();
    await expect(page.getByTestId("pack-cancel")).toBeVisible();
    await expect(page.getByTestId("guide-links")).toHaveCount(0);

    await page.getByTestId("pack-cancel").click();
    await expect(page.getByTestId("guide-links")).toBeVisible();
    release();
  });
});

test("a guide opens from the home page with no connection", async ({ page, context }) => {
  await gotoApp(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
    .toBe(true);

  await context.setOffline(true);
  await page.getByRole("link", { name: "Distraction-free" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Read something good, then stop."
  );
});

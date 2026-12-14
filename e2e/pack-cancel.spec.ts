import { expect, test, type Page } from "@playwright/test";
import {
  CATALOG_INDEX,
  CATALOG_TOPICS,
  IMAGE_BYTES,
  expandMoreOptions,
  openSettingsSheet,
  waitForBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  readCachePaths,
  primaryNav,
  readTable,
  waitForAnalyticsEvent,
  watchForErrors,
  type AnalyticsEventRow,
} from "./support/harness";

/**
 * Issue — mid-pack cancel.
 *
 * A pack on airport Wi-Fi can outstay its welcome, so the boarding card (and its
 * floating dock) carry a quiet Cancel. These cases prove the traveller-visible
 * contract on BOTH viewports: the card returns cleanly, nothing half-written is
 * left in IndexedDB or Cache Storage, the previous edition survives a cancelled
 * repack, and a cancel is never recorded as a failed download.
 *
 * The service worker stays blocked so `page.route` can hold a request open long
 * enough to press Cancel; the mocked catalog otherwise answers instantly.
 */

test.use({ serviceWorkers: "block" });

type SlowPackOptions = {
  /** Hold the topic payloads open, so a cancel lands during the topics phase. */
  topicDelayMs?: number;
  /** One image path that answers late, so other photos really land first. */
  slowImagePath?: string;
  slowImageDelayMs?: number;
  /** Hold every photo open, so a repack stays in its packing state to observe. */
  imageDelayMs?: number;
};

async function mockSlowPack(page: Page, options: SlowPackOptions = {}): Promise<void> {
  await page.route("**/data/index.json", (route) => route.fulfill({ json: CATALOG_INDEX }));
  await page.route("**/data/topics/*.json", async (route) => {
    if (options.topicDelayMs) {
      await new Promise((resolve) => setTimeout(resolve, options.topicDelayMs));
    }
    const id = route.request().url().endsWith("/science.json") ? "science" : "tech";
    await route.fulfill({ json: CATALOG_TOPICS[id] }).catch(() => {});
  });
  await page.route("**/data/images/**", async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (options.imageDelayMs) {
      await new Promise((resolve) => setTimeout(resolve, options.imageDelayMs));
    }
    if (options.slowImagePath && pathname.endsWith(`/${options.slowImagePath}`)) {
      await new Promise((resolve) =>
        setTimeout(resolve, options.slowImageDelayMs ?? 3_000)
      );
    }
    await route
      .fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES })
      .catch(() => {});
  });
}

async function queue(page: Page): Promise<AnalyticsEventRow[]> {
  return (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
}

test.describe("mid-pack cancel", () => {
  test("cancels from the in-card button before anything is written", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockSlowPack(page, { topicDelayMs: 4_000 });
    await gotoApp(page);
    await waitForBoardingCard(page);

    await page.getByRole("button", { name: "Download for flight" }).click();

    const cancel = page.getByTestId("pack-cancel");
    await expect(cancel).toBeVisible();
    // A real thumb target, not a tiny underlined word.
    expect((await cancel.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);

    await cancel.click();

    // Quiet confirmation, never an error banner.
    const notice = page.getByTestId("pack-cancelled");
    await expect(notice).toBeVisible();
    await expect(notice).toHaveText("Download cancelled.");
    await expect(page.getByTestId("pack-status")).toHaveCount(0);

    // The card hands the ordinary CTA back, and no floating progress lingers.
    await expect(page.getByRole("button", { name: "Download for flight" })).toBeEnabled();
    await expect(page.getByTestId("sticky-pack-dock")).toHaveCount(0);
    await expect(page.getByTestId("pack-progress")).toHaveCount(0);

    // Nothing half-written reached the device.
    expect((await readTable<{ id: string }>(page, "editions")) ?? []).toHaveLength(0);
    expect((await readTable<{ id: string }>(page, "articles")) ?? []).toHaveLength(0);
    expect((await readCachePaths(page)).images).toHaveLength(0);

    // `pack_started` fired, but a cancel is never a `pack_failed`.
    await waitForAnalyticsEvent(page, "pack_started");
    expect((await queue(page)).filter((row) => row.name === "pack_failed")).toHaveLength(0);

    // `isPackInFlight()` reset in `finally`: storage controls are live again.
    await openSettingsSheet(page);
    await expect(page.getByTestId("clear-edition")).toBeEnabled();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("cancels a repack mid-image, cleans the new photos and keeps the edition", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    // `tech-1.webp` answers late; the other three land quickly, so this cancel
    // really exercises the "delete only what this run added" cleanup.
    await mockSlowPack(page, { slowImagePath: "tech-1.webp", slowImageDelayMs: 4_000 });
    await gotoApp(page);
    await waitForBoardingCard(page);

    // First edition: Text only, so the device starts with stories and no photos.
    await expandMoreOptions(page);
    const textOnly = page.getByRole("switch", { name: "Text only" });
    await textOnly.click();
    await expect(textOnly).toHaveAttribute("aria-checked", "true");

    await page.getByRole("button", { name: "Download for flight" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline", {
      timeout: 20_000,
    });

    const firstEditions = (await readTable<{ id: string }>(page, "editions")) ?? [];
    expect(firstEditions).toHaveLength(1);
    expect((await readCachePaths(page)).images).toHaveLength(0);

    // Ask for a fresh full-photo copy: changing the choice flips the CTA.
    await expandMoreOptions(page);
    await textOnly.click();
    await expect(textOnly).toHaveAttribute("aria-checked", "false");

    const repack = page.getByRole("button", { name: "Download a fresh copy" });
    await expect(repack).toBeVisible();
    await repack.click();

    await expect(page.getByTestId("pack-cancel")).toBeVisible();
    // Wait until some of the fast photos really reached Cache Storage.
    await expect
      .poll(async () => (await readCachePaths(page)).images.length, { timeout: 15_000 })
      .toBeGreaterThan(0);
    expect((await readCachePaths(page)).images.length).toBeLessThan(4);

    await page.getByTestId("pack-cancel").click();
    await expect(page.getByTestId("pack-cancelled")).toHaveText("Download cancelled.");

    // The edition you were reading is untouched: same receipt, same four rows.
    const editions = (await readTable<{ id: string }>(page, "editions")) ?? [];
    expect(editions).toHaveLength(1);
    expect(editions[0].id).toBe(firstEditions[0].id);
    expect((await readTable<{ id: string }>(page, "articles")) ?? []).toHaveLength(4);

    // Only this run's new downloads are gone (the edition had none to begin with).
    await expect.poll(async () => (await readCachePaths(page)).images.length).toBe(0);

    // Still a repack, not a failure: the CTA is back and no receipt was written.
    await expect(page.getByRole("button", { name: "Download a fresh copy" })).toBeEnabled();
    await expect(page.getByTestId("pack-status")).toHaveCount(0);
    expect((await queue(page)).filter((row) => row.name === "pack_failed")).toHaveLength(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("cancels from the floating dock while the card is scrolled away", async ({ page }) => {
    const errors = watchForErrors(page);

    // A short handset guarantees the card's action stub leaves the viewport, so
    // the dock is the only control on screen.
    await page.setViewportSize({ width: 375, height: 480 });
    await mockSlowPack(page, { topicDelayMs: 4_000 });
    await gotoApp(page);
    await waitForBoardingCard(page);
    await expandMoreOptions(page);

    await page.getByRole("button", { name: "Download for flight" }).click();
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));

    const dock = page.getByTestId("sticky-pack-dock");
    await expect(dock).toBeVisible();
    await expect(dock).toHaveAttribute("data-dock-state", "packing");

    const dockCancel = page.getByTestId("dock-pack-cancel");
    await expect(dockCancel).toBeVisible();
    expect((await dockCancel.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);

    await dockCancel.click();

    // The dock retires with the download it was reporting.
    await expect(dock).toHaveCount(0);
    await expect(page.getByTestId("pack-cancelled")).toHaveText("Download cancelled.");
    await expect(page.getByRole("button", { name: "Download for flight" })).toBeEnabled();
    await expect(page.getByTestId("pack-progress")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  /**
   * Issue — keep download progress in view while packing.
   *
   * On a phone, a repack used to stack the reassurance line plus a second-line
   * Cancel under the disabled `Downloading…` CTA, pushing the live progress bar
   * behind the bottom tab bar. The reassurance is now hidden while packing and
   * Cancel shares the CTA's row, so the bar stays on screen without scrolling.
   */
  test("keeps the progress bar on screen during a repack, with Cancel inline", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await mockSlowPack(page, { imageDelayMs: 4_000 });
    await gotoApp(page);
    await waitForBoardingCard(page);

    // First edition: Text only, so it lands instantly with no photos.
    await expandMoreOptions(page);
    const textOnly = page.getByRole("switch", { name: "Text only" });
    await textOnly.click();
    await expect(textOnly).toHaveAttribute("aria-checked", "true");

    await page.getByRole("button", { name: "Download for flight" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline", {
      timeout: 20_000,
    });

    // Ask for a full-photo copy, then fold the disclosure again so the card is
    // the ordinary phone-height surface when the repack starts.
    await expandMoreOptions(page);
    await textOnly.click();
    await expect(textOnly).toHaveAttribute("aria-checked", "false");
    await page.getByTestId("more-options-toggle").click();
    await expect(page.getByTestId("more-options-region")).toHaveCount(0);

    // `replacing` is honest before the tap: the reassurance line is on screen.
    await expect(page.getByTestId("replace-reassurance")).toBeVisible();

    await page.evaluate(() => window.scrollTo(0, 0));
    const repack = page.getByRole("button", { name: "Download a fresh copy" });
    await expect(repack).toBeInViewport();
    await repack.click();

    const downloading = page.getByRole("button", { name: "Downloading…" });
    await expect(downloading).toBeVisible();
    await expect(downloading).toBeDisabled();

    // 1. The reassurance is hidden while packing, exactly like the estimate.
    await expect(page.getByTestId("replace-reassurance")).toHaveCount(0);
    await expect(page.getByTestId("pack-estimate")).toHaveCount(0);

    // 2. Cancel shares ONE row with the disabled CTA — never a stacked line.
    const cancel = page.getByTestId("pack-cancel");
    await expect(cancel).toBeVisible();
    const ctaBox = await downloading.boundingBox();
    const cancelBox = await cancel.boundingBox();
    expect(ctaBox).not.toBeNull();
    expect(cancelBox).not.toBeNull();
    expect(cancelBox!.height).toBeGreaterThanOrEqual(44);
    // Side by side: Cancel starts at/after the CTA's right edge…
    expect(cancelBox!.x).toBeGreaterThanOrEqual(ctaBox!.x + ctaBox!.width - 1);
    // …and the two really share a row (their vertical centres overlap).
    const ctaCentre = ctaBox!.y + ctaBox!.height / 2;
    expect(ctaCentre).toBeGreaterThanOrEqual(cancelBox!.y);
    expect(ctaCentre).toBeLessThanOrEqual(cancelBox!.y + cancelBox!.height);

    // 3. The live progress bar stays on screen, above the bottom tab bar.
    const progress = page.getByTestId("pack-progress");
    await expect(progress).toBeVisible();
    const progressBox = await progress.boundingBox();
    const navBox = await primaryNav(page).boundingBox();
    expect(progressBox).not.toBeNull();
    expect(navBox).not.toBeNull();
    expect(progressBox!.y).toBeGreaterThanOrEqual(0);
    expect(progressBox!.y + progressBox!.height).toBeLessThanOrEqual(navBox!.y + 1);

    // A quiet stop still works from the new inline row.
    await cancel.click();
    await expect(page.getByTestId("pack-cancelled")).toHaveText("Download cancelled.");
    await expect(page.getByTestId("pack-progress")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

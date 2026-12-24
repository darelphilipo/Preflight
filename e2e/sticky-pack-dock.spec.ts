import { expect, test, type Page } from "@playwright/test";
import {
  CATALOG_INDEX,
  CATALOG_TOPICS,
  IMAGE_BYTES,
  closeSettingsSheet,
  downloadForFlight,
  downloadFreshCopy,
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
 * T15b — the sticky pack dock.
 *
 * A pack can take a minute on airport Wi-Fi, and the boarding card is tall
 * enough that a finished edition can land well out of view. The dock floats
 * just above the bottom tab bar for the whole pack: live stage progress while
 * downloading, then the "Open Edition →" handoff in the same slot, at any
 * scroll position.
 *
 * Both viewports run these tests (`mobile` 390x844, `desktop` 1280x800). The
 * service worker stays blocked so `page.route` can serve the catalog.
 */

test.use({ serviceWorkers: "block" });

/**
 * The shared fixture answers topic payloads instantly, which would make the
 * packing state impossible to observe. This variant is the same catalog with a
 * deliberate pause on the topic payloads, so the dock's live stage line has a
 * real window on screen.
 */
async function mockSlowCatalog(page: Page, delayMs = 1_500): Promise<void> {
  await page.route("**/data/index.json", (route) => route.fulfill({ json: CATALOG_INDEX }));
  await page.route("**/data/topics/*.json", async (route) => {
    const id = route.request().url().endsWith("/science.json") ? "science" : "tech";
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    await route.fulfill({ json: CATALOG_TOPICS[id] });
  });
  await page.route("**/data/images/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES })
  );
}

/**
 * Scroll to the bottom and prove the page really moved — otherwise "the dock
 * stays in the viewport while scrolled" would pass for the wrong reason.
 */
async function scrollToBottom(page: Page): Promise<number> {
  return page.evaluate(() => {
    window.scrollTo(0, document.body.scrollHeight);
    return window.scrollY;
  });
}

test.describe("sticky pack dock", () => {
  test("keeps one progress indicator while the card action stub is on screen", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockSlowCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // Expand the technical disclosure so the card can really scroll.
    await expandMoreOptions(page);

    const dock = page.getByTestId("sticky-pack-dock");
    const progress = page.getByTestId("pack-progress");

    // Nothing floats over the card before a pack starts.
    await expect(dock).toHaveCount(0);

    await page.getByRole("button", { name: "Download to read offline" }).click();

    // T20: while the card's own action stub (CTA + progress track) is on
    // screen, the card owns the only progress bar — the dock stays away.
    await expect(progress).toBeVisible();
    await expect(dock).toHaveCount(0);

    // Scrolling as far as the page allows now travels through the sample-preview
    // cards below the card. Depending on how much of the card still fits, the
    // dock may take over — but the two must never paint a progress bar at once.
    await scrollToBottom(page);
    const progressInView = () =>
      progress.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return rect.bottom > 0 && rect.top < window.innerHeight;
      });

    await expect
      .poll(async () => {
        const dockShown = (await dock.count()) > 0;
        const cardShown = await progressInView();
        if (dockShown && cardShown) return "duplicate";
        if (!dockShown && !cardShown) return "missing";
        return dockShown ? "dock" : "card";
      })
      .toMatch(/^(dock|card)$/);

    // When the edition lands, the automatic Read handoff replaces the card
    // (and its dock). Returning keeps the ready handoff one tap away.
    await expect(page.getByTestId("cover-story")).toBeVisible({ timeout: 20_000 });
    await expect(dock).toHaveCount(0);
    await openReadyPreflight(page);
    const cardCta = page.getByTestId("open-edition");
    await expect(cardCta).toBeVisible();
    await cardCta.click();
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(primaryNav(page).getByRole("button", { name: "Read" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    // The dock belongs to the boarding card, which is gone now.
    await expect(dock).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the ready dock takes over once the card handoff scrolls away (375x480)", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    // A 375x480 handset (small screen plus browser chrome) is short enough for
    // the card action stub to leave the screen; the 390x844 / 1280x800 passes
    // above prove the no-duplicate case.
    await page.setViewportSize({ width: 375, height: 480 });
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await expandMoreOptions(page);

    const dock = page.getByTestId("sticky-pack-dock");
    const nav = page.getByRole("navigation", { name: "Primary" });
    const cardCta = page.getByTestId("open-edition");

    await downloadForFlight(page);
    await openReadyPreflight(page);
    // The card remounts after the automatic Read handoff, so reopen the
    // session disclosure that gives a 480px screen something to scroll.
    await expandMoreOptions(page);
    await expect(cardCta).toBeVisible();
    await expect(cardCta).toBeInViewport();

    // The card already shows the handoff, so no duplicate floats over it.
    await expect(dock).toHaveCount(0);

    // Scrolling the card CTA away hands the job to the dock.
    expect(await scrollToBottom(page), "the card must be tall enough to scroll").toBeGreaterThan(
      0
    );
    await expect(dock).toBeVisible();
    await expect(dock).toHaveAttribute("data-dock-state", "ready");
    await expect(cardCta).not.toBeInViewport();

    const ready = page.getByTestId("dock-ready");
    await expect(ready).toBeVisible();
    await expect(ready).toContainText("4 stories offline");
    await expect(ready).toHaveAttribute("aria-live", "polite");

    const dockCta = page.getByTestId("dock-open-edition");
    await expect(dockCta).toContainText("Start reading");
    await expect(dockCta).toBeInViewport();

    // The handoff is a real thumb target, and it still sits above the nav.
    const ctaBox = await dockCta.boundingBox();
    const navBox = await nav.boundingBox();
    expect(ctaBox).not.toBeNull();
    expect(navBox).not.toBeNull();
    expect(ctaBox!.height).toBeGreaterThanOrEqual(44);
    expect(ctaBox!.y + ctaBox!.height).toBeLessThanOrEqual(navBox!.y + 1);

    // Coming back to the card retires the floating copy again.
    await cardCta.scrollIntoViewIfNeeded();
    await expect(cardCta).toBeInViewport();
    await expect(dock).toHaveCount(0);

    // Scrolled away once more, the dock's handoff opens the edition.
    expect(await scrollToBottom(page)).toBeGreaterThan(0);
    await expect(dockCta).toBeVisible();
    await dockCta.click();
    await expect(page.getByTestId("cover-story")).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("retires itself when a choice changes, on Download a fresh copy, and when the edition is cleared", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    // A short phone viewport is where the ready dock can legitimately appear;
    // at 375x667 the one-line ready card now fits, so no dock is owed.
    await page.setViewportSize({ width: 375, height: 480 });
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await expandMoreOptions(page);

    const dock = page.getByTestId("sticky-pack-dock");

    await downloadForFlight(page);
    await openReadyPreflight(page);
    await expandMoreOptions(page);
    await expect(page.getByTestId("open-edition")).toBeVisible();

    // Scroll the card's handoff out of view: the dock is the one on screen.
    expect(await scrollToBottom(page)).toBeGreaterThan(0);
    await expect(page.getByTestId("dock-ready")).toBeVisible();

    // A new topic choice invalidates the pack, so the handoff must not linger.
    await page.getByTestId("topic-pill-science").scrollIntoViewIfNeeded();
    await page.getByTestId("topic-pill-science").click();
    await expect(page.getByTestId("topic-pill-science")).toHaveAttribute("aria-pressed", "false");
    await expect(dock).toHaveCount(0);

    // Packing again re-arms it, and Pack a new edition retires it once more.
    await downloadFreshCopy(page);
    await openReadyPreflight(page);
    await expandMoreOptions(page);
    await expect(page.getByTestId("open-edition")).toBeVisible();
    expect(await scrollToBottom(page)).toBeGreaterThan(0);
    await expect(page.getByTestId("dock-ready")).toBeVisible();
    await page.getByTestId("repack").scrollIntoViewIfNeeded();
    await page.getByTestId("repack").click();
    await expect(dock).toHaveCount(0);
    await expect(page.getByTestId("open-edition")).toHaveCount(0);

    // Clearing the cached edition leaves nothing to open, so the dock stays away.
    await downloadFreshCopy(page);
    await openReadyPreflight(page);
    await expandMoreOptions(page);
    await expect(page.getByTestId("open-edition")).toBeVisible();
    expect(await scrollToBottom(page)).toBeGreaterThan(0);
    await expect(page.getByTestId("dock-ready")).toBeVisible();
    // T18c-b: the clear control lives in the ⚙ sheet's Storage section.
    await openSettingsSheet(page);
    await page.getByTestId("clear-edition").click();
    await expect(page.getByTestId("clear-edition")).toHaveText("Confirm clear?");
    await page.getByTestId("clear-edition").click();
    await expect(page.getByTestId("clear-edition-status")).toContainText("Freed");
    await closeSettingsSheet(page);
    await expect(dock).toHaveCount(0);
    await expect(page.getByTestId("open-edition")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

import { expect, test, type Page } from "@playwright/test";
import {
  CATALOG_INDEX,
  CATALOG_TOPICS,
  IMAGE_BYTES,
  expandMoreOptions,
  mockCatalog,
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
  test("reports the pack in a fixed dock, flips to the handoff and opens the edition", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await mockSlowCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // Expand the technical disclosure: it makes the card tall enough that the
    // primary action can leave the viewport, which is the case the dock exists
    // for.
    await expandMoreOptions(page);

    const dock = page.getByTestId("sticky-pack-dock");
    const nav = page.getByRole("navigation", { name: "Primary" });

    // Nothing floats over the card before a pack starts.
    await expect(dock).toHaveCount(0);

    await page.getByRole("button", { name: "Pack for flight" }).click();

    // The traveller scrolls away while the download runs.
    expect(await scrollToBottom(page), "the card must be tall enough to scroll").toBeGreaterThan(
      0
    );

    await expect(dock).toBeVisible();
    await expect(dock).toHaveAttribute("data-dock-state", "packing");
    await expect(page.getByTestId("dock-packing-label")).toHaveText(
      /Packing…|Verifying images|Saving your edition/
    );

    // Fixed above the tab bar: inside the viewport, never under the nav.
    const packingBox = await dock.boundingBox();
    const navBox = await nav.boundingBox();
    const viewport = page.viewportSize();
    expect(packingBox, "the dock must have a box").not.toBeNull();
    expect(navBox, "the tab bar must have a box").not.toBeNull();
    expect(viewport).not.toBeNull();

    expect(packingBox!.y).toBeGreaterThanOrEqual(0);
    expect(packingBox!.y + packingBox!.height).toBeLessThanOrEqual(viewport!.height);
    expect(
      packingBox!.y + packingBox!.height,
      "the dock must clear the bottom tab bar"
    ).toBeLessThanOrEqual(navBox!.y + 1);

    // It flips in place once the edition is verified offline.
    await expect(dock).toHaveAttribute("data-dock-state", "ready", { timeout: 20_000 });
    const ready = page.getByTestId("dock-ready");
    await expect(ready).toBeVisible();
    await expect(ready).toContainText("3 stories offline");

    const dockCta = page.getByTestId("dock-open-edition");
    await expect(dockCta).toContainText("Open Edition");
    await expect(dockCta).toBeInViewport();

    // The handoff is a real thumb target, and it still sits above the nav.
    const ctaBox = await dockCta.boundingBox();
    expect(ctaBox).not.toBeNull();
    expect(ctaBox!.height).toBeGreaterThanOrEqual(44);
    expect(ctaBox!.y + ctaBox!.height).toBeLessThanOrEqual(navBox!.y + 1);

    // The ready dock is a polite live region (the packing line is deliberately
    // out of the accessibility tree — the card's own status narrates it).
    await expect(ready).toHaveAttribute("aria-live", "polite");

    // Tapping it opens the magazine from wherever the traveller had scrolled.
    await dockCta.click();
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(primaryNav(page).getByRole("button", { name: "Edition" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    // The dock belongs to the boarding card, which is gone now.
    await expect(dock).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("retires itself when a choice changes, on Repack, and when the edition is cleared", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    const dock = page.getByTestId("sticky-pack-dock");

    await page.getByRole("button", { name: "Pack for flight" }).click();
    await expect(page.getByTestId("dock-ready")).toBeVisible({ timeout: 20_000 });

    // A new topic choice invalidates the pack, so the handoff must not linger.
    await page.getByTestId("topic-pill-science").click();
    await expect(page.getByTestId("topic-pill-science")).toHaveAttribute("aria-pressed", "false");
    await expect(dock).toHaveCount(0);

    // Packing again re-arms it, and Repack retires it once more.
    await page.getByRole("button", { name: "Pack for flight" }).click();
    await expect(page.getByTestId("dock-ready")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("repack").click();
    await expect(dock).toHaveCount(0);
    await expect(page.getByTestId("open-edition")).toHaveCount(0);

    // Clearing the cached edition leaves nothing to open, so the dock stays away.
    await page.getByRole("button", { name: "Pack for flight" }).click();
    await expect(page.getByTestId("dock-ready")).toBeVisible({ timeout: 20_000 });
    await expandMoreOptions(page);
    // Centre the destructive control so the floating dock's own button cannot
    // sit between the pointer and the tap it is aiming at.
    await page
      .getByTestId("clear-edition")
      .evaluate((element) => element.scrollIntoView({ block: "center" }));
    await page.getByTestId("clear-edition").click();
    await expect(page.getByTestId("clear-edition")).toHaveText("Confirm clear?");
    await page.getByTestId("clear-edition").click();
    await expect(page.getByTestId("clear-edition-status")).toContainText("Freed");
    await expect(dock).toHaveCount(0);
    await expect(page.getByTestId("open-edition")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

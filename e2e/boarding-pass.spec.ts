import { expect, test, type Page } from "@playwright/test";
import {
  CATALOG_INDEX,
  CATALOG_TOPICS,
  IMAGE_BYTES,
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
 * T20a — the boarding-pass silhouette.
 *
 * The calm card now reads as a paper ticket: one slim `BOARDING PASS` header
 * strip, a dashed tear-off with two canvas-coloured notches, and one action
 * stub. The filler "Ready when you are." line is gone, and the sticky dock may
 * only join once the card's own action stub has left the viewport — so a phone
 * never shows two progress bars (or two identical CTAs) at once.
 *
 * Both viewports run these tests (`mobile` 390x844, `desktop` 1280x800); the
 * 390x720 case is mobile-only because it models real browser chrome.
 */

test.use({ serviceWorkers: "block" });

const onMobile = () => test.info().project.name === "mobile";

/** The shared fixture answers instantly; this one lets the packing state be seen. */
async function mockSlowCatalog(page: Page, delayMs = 3_000): Promise<void> {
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

async function scrollToBottom(page: Page): Promise<number> {
  return page.evaluate(() => {
    window.scrollTo(0, document.body.scrollHeight);
    return window.scrollY;
  });
}

test.describe("boarding pass silhouette", () => {
  test("prints one ticket header, a dashed tear-off and no filler status", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // T20: the idle card says nothing — no "Ready when you are." paragraph and
    // no empty status region reserving space.
    await expect(page.getByText("Ready when you are.")).toHaveCount(0);
    await expect(page.getByTestId("pack-status")).toHaveCount(0);

    // The slim ticket strip: document type left, honest flight size right.
    const header = page.getByTestId("boarding-pass-header");
    await expect(header).toBeVisible();
    await expect(header).toContainText(/boarding pass/i);
    await expect(header.getByTestId("catalog-summary")).toContainText("4 stories");

    // The perforation is a real dashed line with two canvas notches, not a
    // picture: computed styles are the contract.
    const tear = await page.getByTestId("boarding-tear").evaluate((node) => {
      const style = getComputedStyle(node);
      const before = getComputedStyle(node, "::before");
      const after = getComputedStyle(node, "::after");
      const probe = document.createElement("div");
      probe.style.background = "var(--pf-canvas)";
      document.body.appendChild(probe);
      const canvas = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return {
        borderStyle: style.borderTopStyle,
        borderWidth: style.borderTopWidth,
        borderColor: style.borderTopColor,
        before: {
          width: before.width,
          background: before.backgroundColor,
          radius: before.borderRadius,
        },
        after: { width: after.width, background: after.backgroundColor },
        canvas,
      };
    });

    expect(tear.borderStyle).toBe("dashed");
    expect(parseFloat(tear.borderWidth)).toBeGreaterThan(0);
    expect(tear.borderColor).not.toBe("rgba(0, 0, 0, 0)");
    expect(tear.before.width).toBe("16px");
    expect(tear.after.width).toBe("16px");
    expect(tear.before.radius).toContain("9999px");
    // The notches are cut with the page colour, so they read in every theme.
    expect(tear.before.background).toBe(tear.canvas);
    expect(tear.after.background).toBe(tear.canvas);

    // The action stub still holds the one CTA.
    await expect(page.getByTestId("boarding-action-stub")).toBeVisible();
    await expect(page.getByRole("button", { name: "Pack for flight" })).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("keeps the tear-off clean in Light, Sepia and Cabin Dim", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    for (const theme of ["light", "sepia", "oled"] as const) {
      for (let i = 0; i < 3; i += 1) {
        if ((await page.locator("html").getAttribute("data-theme")) === theme) break;
        await page.getByTestId("theme-cycle").click();
      }
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);

      // Let the 220ms body transition settle before sampling the notch colour.
      await page.evaluate(async () => {
        await Promise.all(
          document.getAnimations().map((animation) => animation.finished.catch(() => undefined))
        );
      });

      const notchMatchesCanvas = await page.getByTestId("boarding-tear").evaluate((node) => {
        const before = getComputedStyle(node, "::before");
        const probe = document.createElement("div");
        probe.style.background = "var(--pf-canvas)";
        document.body.appendChild(probe);
        const canvas = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return before.backgroundColor === canvas;
      });
      expect(notchMatchesCanvas, `${theme}: the notch must match the page colour`).toBe(true);

      await expectNoHorizontalOverflow(page);
    }

    expectNoErrors(errors);
  });

  test("keeps Pack for flight above the tab bar at 390x720", async ({ page }) => {
    test.skip(!onMobile(), "390x720 models mobile browser chrome; desktop has room to spare");

    const errors = watchForErrors(page);
    await page.setViewportSize({ width: 390, height: 720 });

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    expect(await page.evaluate(() => window.scrollY)).toBe(0);

    const navTop = (await primaryNav(page).boundingBox())!.y;
    const cta = page.getByRole("button", { name: "Pack for flight" });
    const ctaBox = await cta.boundingBox();
    expect(ctaBox).not.toBeNull();
    expect(ctaBox!.y + ctaBox!.height).toBeLessThanOrEqual(navTop + 0.5);

    // The new ticket header and tear-off did not push the promise or the chips
    // below the fold either.
    const hero = await page.getByRole("heading", { level: 1 }).boundingBox();
    const chips = await page.getByTestId("topic-pills").boundingBox();
    expect(hero!.y + hero!.height).toBeLessThanOrEqual(navTop + 0.5);
    expect(chips!.y + chips!.height).toBeLessThanOrEqual(navTop + 0.5);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("shows one progress indicator: in-card first, dock only after it scrolls away", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    // A short phone is where the action stub can genuinely leave the viewport.
    await page.setViewportSize({ width: 375, height: 667 });
    await mockSlowCatalog(page, 1_500);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await page.getByTestId("more-options-toggle").click();

    const progress = page.getByTestId("pack-progress");
    const dock = page.getByTestId("sticky-pack-dock");

    await page.getByRole("button", { name: "Pack for flight" }).click();

    // With the action stub on screen, the card owns the only progress bar.
    await expect(progress).toBeVisible();
    await expect(dock).toHaveCount(0);

    // Scrolling the stub away hands the same job to the one floating dock.
    await scrollToBottom(page);
    await expect(progress).not.toBeInViewport();
    await expect(dock).toBeVisible();
    await expect(dock).toHaveAttribute("data-dock-state", /packing|ready/);

    // Coming back to the card retires the floating copy, and once the pack has
    // landed the in-card progress track is gone too — never two at once.
    const cardCta = page.getByTestId("open-edition");
    await expect(cardCta).toBeVisible({ timeout: 30_000 });
    await cardCta.scrollIntoViewIfNeeded();
    await expect(dock).toHaveCount(0);
    await expect(progress).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

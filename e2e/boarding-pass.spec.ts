import { expect, test, type Page } from "@playwright/test";
import {
  CATALOG_INDEX,
  CATALOG_TOPICS,
  IMAGE_BYTES,
  downloadForFlight,
  mockCatalog,
  openReadyPreflight,
  mockLandingCatalog,
  waitForBoardingCard,
  waitForLandingBoardingCard,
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

/**
 * The packed action stub must end above the fixed tab bar. 4px of slack absorbs
 * sub-pixel layout rounding without excusing a link hidden under the nav.
 */
async function expectReadyStubClearsNav(page: Page): Promise<void> {
  const navTop = (await primaryNav(page).boundingBox())!.y;
  for (const testId of ["packed-summary", "open-edition", "repack"] as const) {
    const box = await page.getByTestId(testId).boundingBox();
    expect(box, `${testId} has a layout box`).not.toBeNull();
    expect(
      box!.y + box!.height,
      `${testId} must end above the tab bar (bottom ${(box!.y + box!.height).toFixed(
        1
      )} > nav top ${navTop.toFixed(1)})`
    ).toBeLessThanOrEqual(navTop - 4);
  }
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

    // The slim ticket strip: document type left. Issue fix — once the catalog
    // is known the strip prints no total (`302 stories` read like an already
    // downloaded edition), so only the loading/failure line can appear.
    const header = page.getByTestId("boarding-pass-header");
    await expect(header).toBeVisible();
    await expect(header).toContainText(/boarding pass/i);
    await expect(header).toHaveAttribute("data-catalog-state", "ready");
    await expect(header.getByTestId("catalog-summary")).toHaveCount(0);
    await expect(header).not.toContainText(/\d+ stories?/);

    // Topic pills are a name, not a count: the chapter's story total stays in
    // the accessible label only.
    await expect(page.getByTestId("topic-pill-tech")).toHaveText("Tech");
    await expect(page.getByTestId("topic-pill-tech")).toHaveAttribute(
      "aria-label",
      "Tech & Engineering — 2 stories"
    );

    // The pre-pack estimate is just stories and megabytes — the old
    // `· extra reading` suffix is gone.
    const estimate = page.getByTestId("pack-estimate");
    await expect(estimate).toContainText("≈ 4 stories");
    await expect(estimate).not.toContainText("extra reading");

    // The perforation is a real dashed line with two clipped, edged notches —
    // not a picture: computed styles are the contract. Issue fix: the old 16px
    // borderless notches vanished on phones, so the card clips them, the notch
    // is 20px with a 1px edge, and the perforation is a heavier dashed tear.
    const tear = await page.getByTestId("boarding-tear").evaluate((node) => {
      const style = getComputedStyle(node);
      const before = getComputedStyle(node, "::before");
      const after = getComputedStyle(node, "::after");
      const probe = document.createElement("div");
      probe.style.background = "var(--pf-canvas)";
      document.body.appendChild(probe);
      const canvas = getComputedStyle(probe).backgroundColor;
      probe.remove();
      const lineProbe = document.createElement("div");
      lineProbe.style.background = "var(--pf-line)";
      document.body.appendChild(lineProbe);
      const line = getComputedStyle(lineProbe).backgroundColor;
      lineProbe.remove();
      const card = node.parentElement;
      return {
        borderStyle: style.borderTopStyle,
        borderWidth: style.borderTopWidth,
        borderColor: style.borderTopColor,
        cardOverflow: card ? getComputedStyle(card).overflow : "",
        before: {
          width: before.width,
          height: before.height,
          background: before.backgroundColor,
          radius: before.borderRadius,
          borderStyle: before.borderTopStyle,
          borderWidth: before.borderTopWidth,
          borderColor: before.borderTopColor,
        },
        after: {
          width: after.width,
          background: after.backgroundColor,
          borderColor: after.borderTopColor,
          right: after.right,
        },
        canvas,
        line,
      };
    });

    expect(tear.borderStyle).toBe("dashed");
    // 2px, not the 1.5px the fix first asked for: Chromium floors fractional
    // border widths, so 1.5px paints exactly like the old 1px hairline. The
    // contrast assertion below is the other half of the visibility fix.
    expect(parseFloat(tear.borderWidth)).toBeGreaterThanOrEqual(2);
    expect(tear.borderColor).not.toBe("rgba(0, 0, 0, 0)");
    // The card clips the notches to a half-circle, which is what turns two
    // circles into a ticket stub edge.
    expect(tear.cardOverflow).toBe("hidden");
    expect(tear.before.width).toBe("20px");
    expect(tear.before.height).toBe("20px");
    expect(tear.after.width).toBe("20px");
    expect(tear.before.radius).toContain("9999px");
    // The notches are cut with the page colour, so they read in every theme.
    expect(tear.before.background).toBe(tear.canvas);
    expect(tear.after.background).toBe(tear.canvas);
    // ...and both the cut edge and the perforation are stronger than the card's
    // quiet hairline divider, which is what made them invisible before.
    expect(tear.before.borderStyle).toBe("solid");
    expect(parseFloat(tear.before.borderWidth)).toBe(1);
    expect(tear.before.borderColor).not.toBe("rgba(0, 0, 0, 0)");
    expect(tear.before.borderColor).not.toBe(tear.line);
    expect(tear.after.borderColor).toBe(tear.before.borderColor);
    expect(tear.borderColor).not.toBe(tear.line);
    // The notch straddles the card edge rather than floating inside it.
    expect(parseFloat(tear.after.right)).toBeLessThan(0);

    // The action stub still holds the one CTA.
    await expect(page.getByTestId("boarding-action-stub")).toBeVisible();
    await expect(page.getByRole("button", { name: "Download to read offline" })).toBeVisible();

    // Vertical clearance: the 20px notches protrude 10px above and below the
    // dashed line, so neither the flight-length row nor the stub content may touch them.
    const clearance = await page.getByTestId("boarding-tear").evaluate((node) => {
      const tearRect = node.getBoundingClientRect();
      const prevRect = node.previousElementSibling?.getBoundingClientRect();
      const nextChild = node.nextElementSibling?.firstElementChild?.getBoundingClientRect();
      return {
        above: prevRect ? tearRect.top - prevRect.bottom : 0,
        below: nextChild ? nextChild.top - tearRect.bottom : 0,
      };
    });
    expect(clearance.above).toBeGreaterThanOrEqual(12);
    expect(clearance.below).toBeGreaterThanOrEqual(12);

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

  test("keeps Download to read offline above the tab bar at 390x720", async ({ page }) => {
    test.skip(!onMobile(), "390x720 models mobile browser chrome; desktop has room to spare");

    const errors = watchForErrors(page);
    await page.setViewportSize({ width: 390, height: 720 });

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    expect(await page.evaluate(() => window.scrollY)).toBe(0);

    const navTop = (await primaryNav(page).boundingBox())!.y;
    const cta = page.getByRole("button", { name: "Download to read offline" });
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

  /**
   * Issue fix — the quiet "Download a fresh copy" link used to sit half-clipped
   * under the fixed tab bar once `Ready offline` replaced the idle CTA, because
   * the ready stub is taller and the production card folds chapters. The stub now
   * clears the nav on a phone: 390x844 fits without moving, while 390x720 and
   * 375x667 (real browser chrome) scroll only as far as they must.
   */
  test("keeps the ready handoff and Download a fresh copy clear of the tab bar", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockLandingCatalog(page);
    await gotoApp(page);
    await waitForLandingBoardingCard(page);

    await downloadForFlight(page);
    await openReadyPreflight(page);

    // The whole ready stub — summary, Open Edition and the quiet new-edition
    // link — ends above the tab bar, so nothing is half-hidden behind it.
    await expect(() => expectReadyStubClearsNav(page)).toPass();
    await expect(page.getByTestId("repack")).toBeVisible();
    await expect(page.getByTestId("open-edition")).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  for (const viewport of [
    { width: 390, height: 720, label: "390x720" },
    { width: 375, height: 667, label: "375x667" },
  ]) {
    test(`scrolls the ready stub just clear of the tab bar at ${viewport.label}`, async ({
      page,
    }) => {
      test.skip(!onMobile(), "short browser-chrome viewports are a phone case");

      const errors = watchForErrors(page);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });

      await mockLandingCatalog(page);
      await gotoApp(page);
      await waitForLandingBoardingCard(page);

      await downloadForFlight(page);
      await openReadyPreflight(page);

      await expect(() => expectReadyStubClearsNav(page)).toPass();

      // The nudge is a correction, not a jump: the card stays on screen and the
      // page never scrolls deep into the disclosure below it.
      const scrollY = await page.evaluate(() => window.scrollY);
      expect(scrollY).toBeGreaterThanOrEqual(0);
      expect(scrollY).toBeLessThan(160);
      await expect(page.getByTestId("topic-pills")).toBeInViewport();

      // Pack a new edition still performs its one job from this position.
      await page.getByTestId("repack").click();
      await expect(page.getByTestId("open-edition")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Download a fresh copy" })).toBeVisible();

      await expectNoHorizontalOverflow(page);
      expectNoErrors(errors);
    });
  }

  test("shows one progress indicator: in-card first, dock only after it scrolls away", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    // A 375x480 handset (small screen plus browser chrome) is short enough that
    // the action stub genuinely leaves the viewport; on a 667-tall phone the
    // one-line ready card now fits, so the dock would rightly stay away.
    await page.setViewportSize({ width: 375, height: 480 });
    await mockSlowCatalog(page, 1_500);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await page.getByTestId("more-options-toggle").click();

    const progress = page.getByTestId("pack-progress");
    const dock = page.getByTestId("sticky-pack-dock");

    await page.getByRole("button", { name: "Download to read offline" }).click();

    // With the action stub on screen, the card owns the only progress bar.
    await expect(progress).toBeVisible();
    await expect(dock).toHaveCount(0);

    // Scrolling the stub away hands the same job to the one floating dock.
    await scrollToBottom(page);
    await expect(progress).not.toBeInViewport();
    await expect(dock).toBeVisible();
    await expect(dock).toHaveAttribute("data-dock-state", /packing|ready/);

    // Once the pack lands, the automatic #read handoff retires the card and
    // with it the floating progress indicator — never left over another screen.
    await expect(page.getByTestId("cover-story")).toBeVisible({ timeout: 30_000 });
    await expect(dock).toHaveCount(0);
    await expect(progress).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

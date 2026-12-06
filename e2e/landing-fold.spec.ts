import { expect, test, type Locator } from "@playwright/test";
import {
  LANDING_PRIMARY_TOPICS,
  LANDING_TOPICS,
  mockLandingCatalog,
  mockVibeCatalog,
  waitForLandingBoardingCard,
  waitForSixTopicBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";

/**
 * T17 — the single-screen pre-flight landing.
 *
 * A first-time traveller on a 390x844 phone should understand the app and reach
 * **Pack for flight** without scrolling: one literal promise, six primary
 * topics, the `1h | 3h | 6h+` bar, and the CTA, all above the bottom tab bar.
 * Everything after the first six topics waits behind `+ N more`, but a chapter
 * the traveller actually selected is never folded away.
 */

test.use({ serviceWorkers: "block" });

const onMobile = () => test.info().project.name === "mobile";

/** The bottom edge of a locator, for honest "above the fold" geometry. */
async function bottomOf(locator: Locator): Promise<number> {
  const box = await locator.boundingBox();
  expect(box, "the element has a layout box").not.toBeNull();
  return (box as { y: number; height: number }).y + (box as { height: number }).height;
}

test.describe("pre-flight landing", () => {
  test("states the promise and fits one phone screen above the tab bar", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockVibeCatalog(page);
    await gotoApp(page);
    await waitForSixTopicBoardingCard(page);

    // The 2-second value prop is literal, and the decorative stat tiles are gone.
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "Offline reading for your flight."
    );
    await expect(page.getByText("max reading")).toHaveCount(0);
    await expect(page.getByText("storage cap")).toHaveCount(0);
    await expect(page.getByText("accounts")).toHaveCount(0);

    if (onMobile()) {
      // The page has not been scrolled: this is the first, untouched view.
      expect(await page.evaluate(() => window.scrollY)).toBe(0);

      const navTop = (await primaryNav(page).boundingBox())!.y;
      const cta = page.getByRole("button", { name: "Download for flight" });

      for (const [label, locator] of [
        ["hero", page.getByRole("heading", { level: 1 })],
        ["topic chips", page.getByTestId("topic-pills")],
        ["flight length", page.getByTestId("flight-length-60")],
        ["Download for flight", cta],
      ] as const) {
        expect(
          await bottomOf(locator),
          `${label} must sit above the bottom tab bar on a 390x844 phone`
        ).toBeLessThanOrEqual(navTop + 0.5);
      }

      // The CTA is also fully inside the viewport, not merely above the nav.
      const ctaBox = await cta.boundingBox();
      expect((ctaBox as { y: number; height: number }).y).toBeGreaterThanOrEqual(0);
      expect((ctaBox as { y: number }).y + (ctaBox as { height: number }).height).toBeLessThanOrEqual(
        (await page.evaluate(() => window.innerHeight)) + 0.5
      );
    }

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  /**
   * T17b — the honest mobile-browser case.
   *
   * `390x844` is the Pixel 7 *device* height; a real phone browser loses
   * roughly a sixth of that to its address bar. At `390x720` the promise, the
   * compact chapter chips, the length bar and **Pack for flight** still have to
   * fit above the tab bar without scrolling — that is the fold a traveller
   * actually stands in.
   */
  test("keeps the whole first screen above the tab bar at 390x720", async ({ page }) => {
    test.skip(!onMobile(), "390x720 models mobile browser chrome; desktop has room to spare");

    const errors = watchForErrors(page);
    await page.setViewportSize({ width: 390, height: 720 });

    // The ten-chapter catalog is the production shape: six curated chips, the
    // selected `Health` chapter pinned beside them, and a toggle that names what
    // is tucked behind it.
    await mockLandingCatalog(page);
    await gotoApp(page);
    await waitForLandingBoardingCard(page);

    expect(await page.evaluate(() => window.scrollY)).toBe(0);

    // Short chip labels keep six chapters (and the toggle) inside three rows.
    // Issue — each pill is the chapter name alone; the old count badge (`World
    // 45`) read like downloaded stories, so the total stays in the aria-label.
    await expect(page.getByTestId("topic-pill-world")).toHaveText("World");
    await expect(page.getByTestId("topic-pill-breaks")).toHaveText("Travel");
    await expect(page.getByTestId("boarding-pass-header")).not.toContainText(/\d+ stories?/);
    await expect(page.getByTestId("topics-toggle")).toContainText(
      "+ Culture, Visuals & 1 more"
    );

    const chipTops = await page
      .getByTestId("topic-pills")
      .locator("button")
      .evaluateAll((buttons) =>
        buttons.map((button) => Math.round(button.getBoundingClientRect().top))
      );
    const rows = new Set(chipTops).size;
    expect(rows, `topic chips must wrap into at most 3 rows (measured ${rows})`).toBeLessThanOrEqual(
      3
    );

    // Every chip is still a 44px thumb target, however tight the label is.
    for (const box of await page.getByTestId("topic-pills").locator("button").evaluateAll(
      (buttons) => buttons.map((button) => button.getBoundingClientRect().height)
    )) {
      expect(box).toBeGreaterThanOrEqual(43.5);
    }

    const navTop = (await primaryNav(page).boundingBox())!.y;
    const cta = page.getByRole("button", { name: "Download for flight" });

    for (const [label, locator] of [
      ["hero", page.getByRole("heading", { level: 1 })],
      ["topic chips", page.getByTestId("topic-pills")],
      ["flight length", page.getByTestId("flight-length-60")],
      ["Download for flight", cta],
    ] as const) {
      const bottom = await bottomOf(locator);
      expect(
        bottom,
        `${label} must sit above the bottom tab bar at 390x720 (bottom ${bottom.toFixed(
          1
        )} > nav top ${navTop.toFixed(1)})`
      ).toBeLessThanOrEqual(navTop + 0.5);
    }

    await expect(page.getByTestId("flight-length-badge")).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  /**
   * Issue fix — packing from the production-shaped landing card must not leave
   * the ready handoff (or the quiet Repack link) under the tab bar at 390x720.
   */
  test("packs without hiding the handoff under the tab bar at 390x720", async ({ page }) => {
    test.skip(!onMobile(), "390x720 models mobile browser chrome; desktop has room to spare");

    const errors = watchForErrors(page);
    await page.setViewportSize({ width: 390, height: 720 });

    await mockLandingCatalog(page);
    await gotoApp(page);
    await waitForLandingBoardingCard(page);

    await page.getByRole("button", { name: "Download for flight" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline", {
      timeout: 20_000,
    });

    const navTop = (await primaryNav(page).boundingBox())!.y;
    for (const testId of ["open-edition", "repack"] as const) {
      const box = await page.getByTestId(testId).boundingBox();
      expect(box, `${testId} has a layout box`).not.toBeNull();
      expect(
        box!.y + box!.height,
        `${testId} must clear the tab bar at 390x720`
      ).toBeLessThanOrEqual(navTop - 4);
    }

    // The handoff still says what landed, in one line, and the chapter rail is
    // still on screen — the correction did not scroll past the card.
    await expect(page.getByTestId("packed-summary")).toContainText("stories");
    await expect(page.getByTestId("topic-pills")).toBeInViewport();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("hints at folded topics and never hides a chosen chapter", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockLandingCatalog(page);
    await gotoApp(page);
    await waitForLandingBoardingCard(page);

    const toggle = page.getByTestId("topics-toggle");
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toContainText("+ Culture, Visuals & 1 more");

    // First visit: the four default chapters are lit and the rest are not.
    for (const id of ["world", "longreads", "science", "health"]) {
      await expect(page.getByTestId(`topic-pill-${id}`)).toHaveAttribute(
        "aria-pressed",
        "true"
      );
    }
    for (const id of ["tech", "breaks", "curiosity"]) {
      await expect(page.getByTestId(`topic-pill-${id}`)).toHaveAttribute(
        "aria-pressed",
        "false"
      );
    }
    // The compact six still lead the rail, the rest are folded.
    for (const topic of LANDING_PRIMARY_TOPICS) {
      await expect(page.getByTestId(`topic-pill-${topic.id}`)).toBeVisible();
    }
    for (const id of ["culture", "visuals", "sports"]) {
      await expect(page.getByTestId(`topic-pill-${id}`)).toHaveCount(0);
    }

    // The toggle itself is a thumb-sized control.
    const toggleBox = await toggle.boundingBox();
    expect((toggleBox as { height: number }).height).toBeGreaterThanOrEqual(43.5);

    // Expanding reveals every chapter inline.
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(toggle).toContainText("Fewer topics");
    for (const topic of LANDING_TOPICS) {
      await expect(page.getByTestId(`topic-pill-${topic.id}`)).toBeVisible();
    }

    // A chapter picked from the expanded list is pinned when it folds again —
    // an active choice is never hidden behind the toggle.
    const sports = page.getByTestId("topic-pill-sports");
    await expect(sports).toHaveAttribute("aria-pressed", "false");
    await sports.click();
    await expect(sports).toHaveAttribute("aria-pressed", "true");

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByTestId("topic-pill-sports")).toBeVisible();
    await expect(page.getByTestId("topic-pill-sports")).toHaveAttribute("aria-pressed", "true");
    await expect(toggle).toContainText("+ 2 more");
    // The two chapters that are neither primary nor chosen stay folded.
    await expect(page.getByTestId("topic-pill-culture")).toHaveCount(0);
    await expect(page.getByTestId("topic-pill-visuals")).toHaveCount(0);
    await expect(page.getByTestId("topic-pill-curiosity")).toBeVisible();

    // Anonymous receipt: booleans and a count only — never topic names.
    const event = await waitForAnalyticsEvent(page, "topic_list_toggled");
    expect(event.props).toMatchObject({ total: 10 });
    expect(Object.keys(event.props).sort()).toEqual(["expanded", "total"]);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

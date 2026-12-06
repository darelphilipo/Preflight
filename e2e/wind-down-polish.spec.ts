import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { mockCatalog, packAndOpenMagazine } from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  watchForErrors,
} from "./support/harness";

/**
 * Issue #85 — Wind Down opens instantly and speaks Cabin Night; the Edition ends
 * on its own footer, not on a blank screen.
 *
 * Four regressions are pinned on both the `mobile` (390x844) and `desktop`
 * (1280x800) projects:
 *  1. no blocking "Preparing the cabin…" splash: the full surface and a visible ×
 *     Close are there the moment the traveller taps Wind Down;
 *  2. exactly one soundscape card is selected on reopen, and a focused (not
 *     selected) card shows a neutral ring rather than a second blue card;
 *  3. the palette is Cabin Night sky-blue on obsidian, with the Off timer pill
 *     sharing the same active treatment as 15 / 30 / 60;
 *  4. Browser Back dismisses Wind Down even while Dim screen is on, and the
 *     Edition keeps no excessive blank space below its support footer.
 */

const ROOT = path.resolve(process.cwd());
const CABIN_SURFACE = "rgb(11, 14, 20)";
const CABIN_ACCENT = "rgb(106, 168, 255)";
const ACTIVE_BORDER = "rgba(106, 168, 255, 0.7)";
const ACTIVE_WASH = "rgba(106, 168, 255, 0.15)";

function readSource(relative: string): string {
  return readFileSync(path.join(ROOT, relative), "utf8");
}

async function openWindDown(page: Page): Promise<void> {
  await page.getByTestId("open-winddown").click();
  await expect(page.getByTestId("winddown-overlay")).toBeVisible();
}

/**
 * The controls animate their colours for 150ms. Reading `getComputedStyle`
 * mid-transition returns in-between values, so a style assertion freezes
 * transitions first (layout, focus and state are untouched).
 */
async function freezeTransitions(page: Page): Promise<void> {
  await page.addStyleTag({
    content: "*, *::before, *::after { transition: none !important; }",
  });
}

test.use({ serviceWorkers: "block" });

test.describe("wind down polish", () => {
  test.beforeEach(async ({ page }) => {
    await mockCatalog(page);
  });

  test("paints the full controls and a Close button immediately, with no splash", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await gotoApp(page);
    await packAndOpenMagazine(page);

    // A stall in the old lazy chunk is what left the traveller on a black
    // "Preparing the cabin…" screen. The fallback is now gone from the source
    // and the surface ships in the edition bundle.
    const editionSource = readSource("src/components/EditionHome.tsx");
    expect(editionSource).not.toMatch(/Preparing the cabin/);
    expect(editionSource).toMatch(/import WindDownMode from "\.\/WindDownMode"/);
    expect(editionSource).not.toMatch(/lazy\(\(\) => import\("\.\/WindDownMode"\)\)/);

    await openWindDown(page);

    // The Close control is visible and already focused: there is no state in
    // which the traveller can be looking at a black screen they cannot leave.
    const close = page.getByTestId("winddown-close");
    await expect(close).toBeVisible();
    await expect(close).toBeFocused();
    await expect(page.getByTestId("winddown-play")).toBeVisible();
    await expect(page.getByTestId("winddown-soundscape-cabin-rain")).toBeVisible();
    await expect(page.getByTestId("winddown-soundscape-deep-sleep")).toBeVisible();
    await expect(page.getByTestId("winddown-timer-off")).toBeVisible();
    await expect(page.getByText("Preparing the cabin…")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("reopening selects exactly one soundscape, and focus never looks selected", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await gotoApp(page);
    await packAndOpenMagazine(page);

    await openWindDown(page);
    await freezeTransitions(page);
    await page.getByTestId("winddown-soundscape-deep-sleep").click();
    await expect(page.getByTestId("winddown-soundscape-deep-sleep")).toHaveAttribute(
      "data-active",
      "true"
    );
    await page.getByTestId("winddown-close").click();
    await expect(page.getByTestId("winddown-overlay")).toHaveCount(0);

    // A second night starts on Deep Sleep and Cabin Rain is unselected: the
    // remembered preference must never leave two cards wearing the active style.
    await openWindDown(page);
    await expect(page.getByTestId("winddown-soundscape-deep-sleep")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect(page.getByTestId("winddown-soundscape-deep-sleep")).toHaveAttribute(
      "data-active",
      "true"
    );
    await expect(page.getByTestId("winddown-soundscape-cabin-rain")).toHaveAttribute(
      "aria-pressed",
      "false"
    );
    await expect(page.getByTestId("winddown-soundscape-cabin-rain")).toHaveAttribute(
      "data-active",
      "false"
    );
    await expect(
      page.locator('[data-testid^="winddown-soundscape-"][data-active="true"]')
    ).toHaveCount(1);

    const idleStyles = await page.evaluate((testId) => {
      const element = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
      if (!element) return null;
      const style = getComputedStyle(element);
      return {
        background: style.backgroundColor,
        color: style.color,
        active: element.getAttribute("data-active"),
      };
    }, "winddown-soundscape-cabin-rain");
    expect(idleStyles).toEqual({
      background: "rgba(0, 0, 0, 0)",
      color: "rgb(236, 238, 241)",
      active: "false",
    });

    // Tab moves the focus ring to Cabin Rain. It is still unselected, so the
    // ring is neutral warm white — not the blue border/bg of the active card.
    await page.keyboard.press("Tab");
    await expect(page.getByTestId("winddown-soundscape-cabin-rain")).toBeFocused();
    const focused = await page.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      if (!element) return null;
      const style = getComputedStyle(element);
      return {
        testId: element.dataset.testid,
        active: element.getAttribute("data-active"),
        outlineStyle: style.outlineStyle,
        outlineColor: style.outlineColor,
        outlineWidth: style.outlineWidth,
      };
    });
    expect(focused).toEqual({
      testId: "winddown-soundscape-cabin-rain",
      active: "false",
      outlineStyle: "solid",
      outlineColor: "rgb(236, 238, 241)",
      outlineWidth: "2px",
    });
    await expect(
      page.locator('[data-testid^="winddown-soundscape-"][data-active="true"]')
    ).toHaveCount(1);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("uses the Cabin Night sky-blue palette, with Off matching the timer pills", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await gotoApp(page);
    await packAndOpenMagazine(page);
    await openWindDown(page);
    await freezeTransitions(page);

    const night = await page.evaluate(() => {
      const overlay = document.querySelector<HTMLElement>('[data-testid="winddown-overlay"]');
      const cabin = document.querySelector<HTMLElement>(
        '[data-testid="winddown-soundscape-cabin-rain"]'
      );
      const off = document.querySelector<HTMLElement>('[data-testid="winddown-timer-off"]');
      const play = document.querySelector<HTMLElement>('[data-testid="winddown-play"]');
      if (!overlay || !cabin || !off || !play) return null;
      const cabinStyle = getComputedStyle(cabin);
      const offStyle = getComputedStyle(off);
      const playStyle = getComputedStyle(play);
      return {
        overlay: getComputedStyle(overlay).backgroundColor,
        cabin: {
          border: cabinStyle.borderTopColor,
          background: cabinStyle.backgroundColor,
          color: cabinStyle.color,
        },
        off: {
          border: offStyle.borderTopColor,
          background: offStyle.backgroundColor,
          color: offStyle.color,
        },
        play: {
          background: playStyle.backgroundColor,
          color: playStyle.color,
        },
      };
    });

    expect(night).not.toBeNull();
    expect(night!.overlay).toBe(CABIN_SURFACE);
    expect(night!.cabin).toEqual({
      border: ACTIVE_BORDER,
      background: ACTIVE_WASH,
      color: CABIN_ACCENT,
    });
    // Off is the honest default and now reads as clearly active as 15 / 30 / 60.
    expect(night!.off).toEqual(night!.cabin);
    expect(night!.play).toEqual({ background: CABIN_ACCENT, color: CABIN_SURFACE });

    await page.getByTestId("winddown-timer-15").click();
    await expect(page.getByTestId("winddown-timer-15")).toHaveAttribute("data-active", "true");
    await expect(page.getByTestId("winddown-timer-off")).toHaveAttribute("data-active", "false");
    const afterMinutes = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('[data-testid="winddown-timer-15"]');
      const off = document.querySelector<HTMLElement>('[data-testid="winddown-timer-off"]');
      if (!el || !off) return null;
      return {
        active: {
          border: getComputedStyle(el).borderTopColor,
          background: getComputedStyle(el).backgroundColor,
        },
        off: {
          border: getComputedStyle(off).borderTopColor,
          background: getComputedStyle(off).backgroundColor,
        },
      };
    });
    expect(afterMinutes!.active).toEqual({
      border: ACTIVE_BORDER,
      background: ACTIVE_WASH,
    });
    expect(afterMinutes!.off.background).toBe("rgba(0, 0, 0, 0)");

    await page.getByTestId("winddown-timer-off").click();
    await expect(page.getByTestId("winddown-timer-off")).toHaveAttribute("data-active", "true");
    await expect(page.getByTestId("winddown-timer-15")).toHaveAttribute("data-active", "false");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("Browser Back leaves Wind Down even while Dim screen is active", async ({ page }) => {
    const errors = watchForErrors(page);
    await gotoApp(page);
    await packAndOpenMagazine(page);

    await openWindDown(page);
    await page.getByTestId("winddown-dim").click();
    await expect(page.getByTestId("winddown-overlay")).toHaveAttribute("data-dim", "true");
    await expect(page.getByTestId("winddown-undim")).toBeVisible();
    await expect(page.getByTestId("winddown-undim")).toBeFocused();

    // A dimmed screen still owns a real history entry, so Back is never eaten by
    // the full-screen "Tap to brighten" control.
    await page.goBack();

    await expect(page.getByTestId("winddown-overlay")).toHaveCount(0);
    await expect(page).toHaveURL(/#edition$/);
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(primaryNav(page).getByRole("button", { name: "Edition" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    // The root lock was released with the overlay.
    await expect
      .poll(() =>
        page.evaluate(() => ({
          rootOverflow: getComputedStyle(document.documentElement).overflow,
          scrollable: document.documentElement.scrollHeight >= document.documentElement.clientHeight,
        }))
      )
      .toMatchObject({ scrollable: true });
    const restored = await page.evaluate(() => getComputedStyle(document.documentElement).overflow);
    expect(restored).not.toBe("hidden");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the Edition ends at its support footer, without a screen of blank space", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    // The public build bakes `VITE_SUPPORT_URL`; point this page at a fixture so
    // the "Enjoyed your flight? Buy me a coffee" footer is really rendered.
    await page.addInitScript(() => {
      (window as unknown as { __PREFLIGHT_SUPPORT_URL__?: string }).__PREFLIGHT_SUPPORT_URL__ =
        "https://example.com/preflight-support";
    });

    await gotoApp(page);
    await packAndOpenMagazine(page);

    const footer = page.getByTestId("edition-support");
    await footer.scrollIntoViewIfNeeded();
    await expect(footer).toContainText("Enjoyed your flight?");
    await expect(page.getByTestId("edition-support-link")).toBeVisible();

    const metrics = await page.evaluate(() => {
      const main = document.querySelector("#main");
      const section = main?.querySelector(":scope > section");
      const last = section?.lastElementChild as HTMLElement | null;
      const rect = last?.getBoundingClientRect();
      return {
        scrollHeight: document.documentElement.scrollHeight,
        innerHeight: window.innerHeight,
        lastTag: last?.tagName ?? null,
        lastBottom: rect ? rect.bottom + window.scrollY : null,
      };
    });

    expect(metrics.lastTag).toBe("FOOTER");
    const trailing = metrics.scrollHeight - (metrics.lastBottom ?? metrics.scrollHeight);
    // 160px of padded void used to sit under the footer; the page now stops just
    // clear of the fixed tab bar.
    expect(trailing).toBeLessThanOrEqual(100);
    expect(trailing).toBeLessThan(metrics.innerHeight * 0.2);

    // At the very bottom the footer is still visible, above the fixed tab bar —
    // so the fix removed padding without hiding the last line of the magazine.
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const clearance = await page.evaluate(() => {
      const footerBox = document.querySelector('[data-testid="edition-support"]')?.getBoundingClientRect();
      const nav = document.querySelector('nav[aria-label="Primary"]')?.getBoundingClientRect();
      return {
        footerBottom: footerBox?.bottom ?? null,
        navTop: nav?.top ?? null,
      };
    });
    expect(clearance.footerBottom).not.toBeNull();
    expect(clearance.navTop).not.toBeNull();
    expect(clearance.footerBottom!).toBeLessThanOrEqual(clearance.navTop!);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

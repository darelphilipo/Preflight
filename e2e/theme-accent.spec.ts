import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { WCAG_AA_NORMAL, contrastRatio, formatContrastRatio, meetsWcagAA, parseColor } from "../src/lib/contrast";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  watchForErrors,
} from "./support/harness";
import {
  downloadForFlight,
  mockCatalog,
  openReadyPreflight,
  waitForBoardingCard,
} from "./support/catalogFixture";

/**
 * T14b-a — one selected-state accent token.
 *
 * Cabin Dim used to speak three dialects of "selected": an accent-filled theme
 * pill, an ink-filled flight-length segment, an accent CTA and a bare accent
 * text tab. They now share `--pf-accent-solid` / `--pf-accent-solid-ink`, so a
 * traveller after dark sees one coherent selected language.
 *
 * The two halves are deliberate, as in `theme-contrast.spec.ts`: the token test
 * proves the pair is coherent and AA-legible in the stylesheet, and the painted
 * test proves every control actually resolves to it in Chromium.
 */

const STYLESHEET = path.resolve(process.cwd(), "src", "index.css");

type Tokens = Record<string, string>;

const THEME_SELECTORS = {
  light: ":root",
  sepia: '[data-theme="sepia"]',
  oled: '[data-theme="oled"]',
} as const;

function readTokens(css: string, selector: string): Tokens {
  const start = css.indexOf(`${selector} {`);
  if (start === -1) throw new Error(`missing ${selector} block in src/index.css`);

  const end = css.indexOf("}", start);
  const tokens: Tokens = {};
  for (const match of css.slice(start, end).matchAll(/--pf-([a-z0-9-]+):\s*(#[0-9a-fA-F]{3,8})/g)) {
    tokens[match[1]] = match[2];
  }
  return tokens;
}

test.use({ serviceWorkers: "block" });

test.describe("selected-state accent tokens", () => {
  test("every theme exposes one accent-solid pair that clears WCAG AA", () => {
    const css = fs.readFileSync(STYLESHEET, "utf-8");

    for (const [theme, selector] of Object.entries(THEME_SELECTORS)) {
      const tokens = readTokens(css, selector);

      expect(tokens["accent-solid"], `${theme} is missing --pf-accent-solid`).toBeTruthy();
      expect(tokens["accent-solid-ink"], `${theme} is missing --pf-accent-solid-ink`).toBeTruthy();
      expect(parseColor(tokens["accent-solid"]), `${theme} --pf-accent-solid must be hex`).not.toBeNull();
      expect(
        parseColor(tokens["accent-solid-ink"]),
        `${theme} --pf-accent-solid-ink must be hex`
      ).not.toBeNull();

      // One accent, not a second gold invented beside the first: a filled
      // selection and an accent-texted link must read as the same brand.
      expect(tokens["accent-solid"], `${theme} should paint selections with its own accent`).toBe(
        tokens.accent
      );

      const ratio = contrastRatio(tokens["accent-solid-ink"], tokens["accent-solid"]);
      expect(ratio, `${theme}: accent-solid pair has an unparseable colour`).not.toBeNull();
      expect(
        meetsWcagAA(tokens["accent-solid-ink"], tokens["accent-solid"]),
        `${theme}: accent-solid-ink on accent-solid reads ${formatContrastRatio(ratio!)}`
      ).toBe(true);
      expect(ratio!).toBeGreaterThanOrEqual(WCAG_AA_NORMAL);
    }
  });

  test("Cabin Dim paints every selected control with that one accent", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // T18b: the header cycles Light -> Sepia -> Cabin dim in one control.
    const cycler = page.getByTestId("theme-cycle");
    await cycler.click();
    await cycler.click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "oled");

    // Six hours is the segment the issue named, and it is still selectable
    // before a pack (the CTA replaces it afterwards).
    await page.getByTestId("flight-length-360").click();
    await expect(page.getByTestId("flight-length-360")).toHaveAttribute("aria-pressed", "true");

    const read = async (stage: "boarding" | "packed" | "edition") =>
      page.evaluate((where) => {
        const root = window.getComputedStyle(document.documentElement);

        // Resolve a token to the exact `rgb()` Chromium paints for it, so the
        // comparison is against the theme's value rather than a copy of it.
        const rgbOf = (value: string) => {
          const probe = document.createElement("span");
          probe.style.backgroundColor = value;
          document.body.appendChild(probe);
          const rgb = window.getComputedStyle(probe).backgroundColor;
          probe.remove();
          return rgb;
        };

        const pick = (selector: string) => {
          const element = document.querySelector(selector);
          if (!element) return null;
          const style = window.getComputedStyle(element);
          return { background: style.backgroundColor, color: style.color };
        };

        const solid = rgbOf(root.getPropertyValue("--pf-accent-solid").trim());
        const solidInk = rgbOf(root.getPropertyValue("--pf-accent-solid-ink").trim());

        if (where === "boarding") {
          return {
            solid,
            solidInk,
            themePill: pick('[data-testid="theme-cycle"]'),
            segment: pick('[data-testid="flight-length-360"][aria-pressed="true"]'),
          };
        }

        if (where === "packed") {
          return { solid, solidInk, cta: pick('[data-testid="open-edition"]') };
        }

        return {
          solid,
          solidInk,
          tab: pick('nav[aria-label="Primary"] button[aria-current="page"]'),
        };
      }, stage);

    // Over the cover photo the header controls turn plain; scrolled, they do not.
    await page.evaluate(() => window.scrollTo(0, 60));
    await expect(page.getByTestId("app-header")).toHaveAttribute("data-over-cover", "false");
    const boarding = await read("boarding");
    expect(boarding.themePill, "the active theme pill must exist").not.toBeNull();
    expect(boarding.segment, "the chosen flight length must exist").not.toBeNull();
    // `transition-colors` is still easing the fill when the click returns, so
    // poll until the painted colour settles rather than racing the animation.
    await expect
      .poll(async () => (await read("boarding")).themePill!.background, {
        message: "active theme pill fill",
      })
      .toBe(boarding.solid);
    // The chosen reading time is a raised segment, not an accent fill, but it
    // must still stand apart from the bar it sits on.
    const bar = await page
      .getByTestId("flight-length-360")
      .locator("..")
      .evaluate((element) => getComputedStyle(element).backgroundColor);
    await expect
      .poll(async () => (await read("boarding")).segment!.background, {
        message: "chosen reading-time fill",
      })
      .not.toBe(bar);
    await expect(page.getByTestId("flight-length-60")).toHaveCSS(
      "background-color",
      "rgba(0, 0, 0, 0)"
    );
    await expect
      .poll(async () => (await read("boarding")).themePill!.color, {
        message: "active theme pill ink",
      })
      .toBe(boarding.solidInk);

    await downloadForFlight(page);
    await openReadyPreflight(page);

    const packed = await read("packed");
    expect(packed.cta, "Open Edition must exist after a verified pack").not.toBeNull();
    await expect
      .poll(async () => (await read("packed")).cta!.background, { message: "Open Edition fill" })
      .toBe(packed.solid);
    await expect
      .poll(async () => (await read("packed")).cta!.color, { message: "Open Edition ink" })
      .toBe(packed.solidInk);

    await page.getByTestId("open-edition").click();
    await expect(page.getByTestId("cover-story")).toBeVisible();

    const edition = await read("edition");
    expect(edition.tab, "the bottom nav must mark one current tab").not.toBeNull();
    await expect
      .poll(async () => (await read("edition")).tab!.color, { message: "active nav tab ink" })
      .toBe(edition.solid);

    // One accent, one selected language: all four states resolved to the same
    // painted values, not four near-misses.
    expect(new Set([boarding.solid, packed.solid, edition.solid]).size, "token drifted per stage").toBe(1);
    expect(new Set([boarding.solidInk, packed.solidInk, edition.solidInk]).size).toBe(1);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  MIN_MICRO_LABEL_PX,
  WCAG_AA_NORMAL,
  contrastRatio,
  flattenBackgroundChain,
  formatContrastRatio,
  meetsWcagAA,
  parseColor,
  relativeLuminance,
} from "../src/lib/contrast";
import {
  THEMES,
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  watchForErrors,
} from "./support/harness";

/**
 * T5c-a — Theme contrast tokens + the 12px micro-label floor.
 *
 * The three cabin themes are CSS variables, so "muted text is readable" is a
 * claim about hex values, not about a component. These tests grade the tokens
 * twice: once by parsing `src/index.css` in Node, and once against the colours
 * Chromium actually paints on both viewports (390x844 mobile, 1280x800
 * desktop). Both halves matter — a token can be legible on paper and still be
 * painted over a translucent surface that is not.
 */

const ROOT = path.resolve(process.cwd());
const STYLESHEET = path.join(ROOT, "src", "index.css");

type ThemeName = "light" | "sepia" | "oled";
type Tokens = Record<string, string>;

const THEME_SELECTORS: Record<ThemeName, string> = {
  light: ":root",
  sepia: '[data-theme="sepia"]',
  oled: '[data-theme="oled"]',
};

/** Every opaque surface a label can sit on. */
const SURFACES = ["canvas", "surface", "surface-2", "chip"] as const;

/**
 * Pull the `--pf-*` tokens out of one selector block.
 *
 * A tiny hand parser is enough: the theme blocks only contain
 * `--pf-name: #rrggbb;` declarations, and parsing the real file (instead of
 * re-typing the palette here) is what keeps the audit honest — the spec fails
 * if the stylesheet changes, not if a copy of it drifts.
 */
function readTokens(css: string, selector: string): Tokens {
  const start = css.indexOf(`${selector} {`);
  if (start === -1) throw new Error(`missing ${selector} block in src/index.css`);

  const end = css.indexOf("}", start);
  const block = css.slice(start, end);
  const tokens: Tokens = {};

  for (const match of block.matchAll(/--pf-([a-z0-9-]+):\s*(#[0-9a-fA-F]{3,8})/g)) {
    tokens[match[1]] = match[2];
  }

  return tokens;
}

function readPalette(css: string): Record<ThemeName, Tokens> {
  return {
    light: readTokens(css, THEME_SELECTORS.light),
    sepia: readTokens(css, THEME_SELECTORS.sepia),
    oled: readTokens(css, THEME_SELECTORS.oled),
  };
}

function pxFromRem(value: string): number {
  const rem = Number.parseFloat(value);
  return Number.isFinite(rem) ? rem * 16 : Number.NaN;
}

test.describe("theme contrast tokens", () => {
  test("every theme clears WCAG AA for text, muted text and accent text", () => {
    const css = fs.readFileSync(STYLESHEET, "utf-8");
    const palette = readPalette(css);
    const failures: string[] = [];

    for (const [theme, tokens] of Object.entries(palette) as [ThemeName, Tokens][]) {
      for (const name of ["canvas", "surface", "surface-2", "chip", "ink", "muted", "accent", "accent-ink"]) {
        expect(tokens[name], `${theme} is missing --pf-${name}`).toBeTruthy();
        expect(parseColor(tokens[name]), `${theme} --pf-${name} must be a hex colour`).not.toBeNull();
      }

      // Body text on every surface it can land on.
      for (const surface of SURFACES) {
        const ratio = contrastRatio(tokens.ink, tokens[surface]);
        if (ratio === null || ratio < WCAG_AA_NORMAL) {
          failures.push(`${theme}: ink on ${surface} = ${ratio === null ? "unparseable" : formatContrastRatio(ratio)}`);
        }
      }

      // Muted text is the regression this task exists for: sepia used to read
      // 4.17:1 on the canvas and 3.83:1 on --pf-surface-2, and light landed at
      // 4.49:1 on the chip wash.
      for (const surface of SURFACES) {
        const ratio = contrastRatio(tokens.muted, tokens[surface]);
        if (ratio === null || !meetsWcagAA(tokens.muted, tokens[surface])) {
          failures.push(`${theme}: muted on ${surface} = ${ratio === null ? "unparseable" : formatContrastRatio(ratio)}`);
        }
      }

      // Links and active pills use the accent as text.
      for (const surface of SURFACES) {
        const ratio = contrastRatio(tokens.accent, tokens[surface]);
        if (ratio === null || !meetsWcagAA(tokens.accent, tokens[surface])) {
          failures.push(`${theme}: accent on ${surface} = ${ratio === null ? "unparseable" : formatContrastRatio(ratio)}`);
        }
      }

      // The filled pill: accent-ink on accent.
      const pillRatio = contrastRatio(tokens["accent-ink"], tokens.accent);
      if (pillRatio === null || !meetsWcagAA(tokens["accent-ink"], tokens.accent)) {
        failures.push(
          `${theme}: accent-ink on accent = ${pillRatio === null ? "unparseable" : formatContrastRatio(pillRatio)}`
        );
      }
    }

    expect(failures, "WCAG AA misses in src/index.css").toEqual([]);

    // Relative luminance is the foundation both halves are built on — pin its
    // two known anchors so a refactor cannot quietly change the scale.
    expect(relativeLuminance("#000000")).toBeCloseTo(0, 5);
    expect(relativeLuminance("#ffffff")).toBeCloseTo(1, 5);
  });

  test("the micro-label floor is at least 12px", () => {
    const css = fs.readFileSync(STYLESHEET, "utf-8");
    const eyebrow = css.slice(css.indexOf(".eyebrow {"), css.indexOf("}", css.indexOf(".eyebrow {")));
    const size = eyebrow.match(/font-size:\s*([0-9.]+rem)/);

    expect(size, ".eyebrow must declare a rem font-size").not.toBeNull();
    expect(
      pxFromRem(size![1]),
      `.eyebrow renders at ${size![1]} — micro-labels must not go below ${MIN_MICRO_LABEL_PX}px`
    ).toBeGreaterThanOrEqual(MIN_MICRO_LABEL_PX);
  });
});

test.describe("painted contrast", () => {
  test("muted labels are legible in every theme and neither viewport overflows", async ({ page }) => {
    const errors = watchForErrors(page);

    await gotoApp(page);

    // The boarding card is the densest screen of small type in the app.
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    for (const theme of THEMES) {
      await page.getByRole("button", { name: `${theme.label} theme` }).click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme.id);

      const samples = await page.evaluate(() => {
        const collectBackgrounds = (element: Element): string[] => {
          const chain: string[] = [];
          let node: Element | null = element;
          while (node) {
            chain.push(window.getComputedStyle(node).backgroundColor);
            node = node.parentElement;
          }
          return chain;
        };

        const describe = (element: Element | null) => {
          if (!element) return null;
          const style = window.getComputedStyle(element);
          return {
            text: (element.textContent ?? "").trim().slice(0, 60),
            color: style.color,
            fontSizePx: Number.parseFloat(style.fontSize),
            backgrounds: collectBackgrounds(element),
          };
        };

        return {
          eyebrows: Array.from(document.querySelectorAll(".eyebrow")).flatMap((element) => {
            if ((element.textContent ?? "").trim().length === 0) return [];
            const described = describe(element);
            return described ? [described] : [];
          }),
          storageLabel: describe(document.querySelector('[data-testid="storage-meter"] p')),
        };
      });

      expect(samples.eyebrows.length, `${theme.label}: the boarding card must render eyebrow labels`).toBeGreaterThan(0);
      expect(samples.storageLabel, `${theme.label}: the storage meter label must exist`).not.toBeNull();

      const labels = [...samples.eyebrows, samples.storageLabel!];

      for (const label of labels) {
        // Micro-labels must be readable at a glance, not 10px dust.
        expect(
          label.fontSizePx,
          `${theme.label}: "${label.text}" renders at ${label.fontSizePx}px`
        ).toBeGreaterThanOrEqual(MIN_MICRO_LABEL_PX);

        // Grade the colour that is actually painted: composite the real
        // background stack, then ask WCAG.
        const painted = flattenBackgroundChain(label.backgrounds);
        const ratio = contrastRatio(label.color, painted);
        expect(ratio, `${theme.label}: "${label.text}" has an unparseable colour`).not.toBeNull();
        expect(
          ratio!,
          `${theme.label}: "${label.text}" reads ${formatContrastRatio(ratio!)} over ${JSON.stringify(painted)}`
        ).toBeGreaterThanOrEqual(WCAG_AA_NORMAL);
      }

      await expectNoHorizontalOverflow(page);
    }

    expectNoErrors(errors);
  });
});

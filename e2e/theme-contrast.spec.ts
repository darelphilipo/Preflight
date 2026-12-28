import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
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
  primaryNav,
  watchForErrors,
} from "./support/harness";
import {
  closeSettingsSheet,
  expandMoreOptions,
  mockCatalog,
  openSettingsSheet,
  packAndOpenMagazine,
  waitForBoardingCard,
} from "./support/catalogFixture";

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

// The floor sweep below packs a mocked catalog, and `page.route` cannot
// intercept service-worker requests, so the worker stays blocked here. The
// token tests are unaffected (they only read the stylesheet and repaint).
test.use({ serviceWorkers: "block" });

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
      for (const name of ["canvas", "surface", "surface-2", "chip", "ink", "muted", "accent", "accent-ink", "accent-solid", "accent-solid-ink"]) {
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

      // T14b — every filled/selected control paints `accent-solid-ink` on
      // `accent-solid`, so that pair carries the same AA floor.
      const solidRatio = contrastRatio(tokens["accent-solid-ink"], tokens["accent-solid"]);
      if (solidRatio === null || !meetsWcagAA(tokens["accent-solid-ink"], tokens["accent-solid"])) {
        failures.push(
          `${theme}: accent-solid-ink on accent-solid = ${solidRatio === null ? "unparseable" : formatContrastRatio(solidRatio)}`
        );
      }

      // T14b — a text-only selection (the bottom nav tab) paints `accent-solid`
      // as type, so it must clear AA on every surface too.
      for (const surface of SURFACES) {
        const ratio = contrastRatio(tokens["accent-solid"], tokens[surface]);
        if (ratio === null || !meetsWcagAA(tokens["accent-solid"], tokens[surface])) {
          failures.push(
            `${theme}: accent-solid on ${surface} = ${ratio === null ? "unparseable" : formatContrastRatio(ratio)}`
          );
        }
      }
    }

    expect(failures, "WCAG AA misses in src/index.css").toEqual([]);

    // Relative luminance is the foundation both halves are built on — pin its
    // two known anchors so a refactor cannot quietly change the scale.
    expect(relativeLuminance("#000000")).toBeCloseTo(0, 5);
    expect(relativeLuminance("#ffffff")).toBeCloseTo(1, 5);
  });

  test("ships the Aviation Editorial palette on every theme", () => {
    const css = fs.readFileSync(STYLESHEET, "utf-8");
    const palette = readPalette(css);

    // Issue fix — the warm cream/terracotta palette was replaced wholesale. Pin
    // the exact values so a later "small tweak" cannot quietly drift back.
    expect(palette.light).toMatchObject({
      canvas: "#f7f8fa",
      surface: "#ffffff",
      "surface-2": "#edf0f5",
      chip: "#eaf0f8",
      ink: "#14181f",
      muted: "#525d6e",
      line: "#dce2ec",
      accent: "#1d4ed8",
      "accent-ink": "#ffffff",
      "accent-solid": "#1d4ed8",
      "accent-solid-ink": "#ffffff",
    });
    expect(palette.sepia).toMatchObject({
      canvas: "#f1e7d3",
      surface: "#faf3e3",
      "surface-2": "#e8dbc2",
      chip: "#e5d7bc",
      ink: "#382c1e",
      muted: "#5e503d",
      line: "#d6c5a7",
      accent: "#1d5466",
      "accent-ink": "#fbf7ee",
      "accent-solid": "#1d5466",
      "accent-solid-ink": "#fbf7ee",
    });
    expect(palette.oled).toMatchObject({
      canvas: "#000000",
      surface: "#0b0e14",
      "surface-2": "#141923",
      chip: "#141923",
      ink: "#eceff4",
      muted: "#9aa4b2",
      line: "#222938",
      accent: "#6aa8ff",
      "accent-ink": "#071224",
      "accent-solid": "#6aa8ff",
      "accent-solid-ink": "#071224",
    });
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

    await mockCatalog(page);
    await gotoApp(page);

    // The boarding card is the densest screen of small type in the app.
    await expect(page.getByTestId("pack-estimate")).toBeVisible();

    // T18c-b: the storage meter (and its labels) live in the ⚙ sheet, which
    // also owns the three-way theme selector — the audit reads both there.
    await openSettingsSheet(page);

    for (const theme of THEMES) {
      await page.getByRole("button", { name: `${theme.label} theme`, exact: true }).click();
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
          eyebrows: Array.from(document.querySelectorAll(
            '.eyebrow, [data-testid="pack-estimate"], [data-testid="catalog-summary"]'
          )).flatMap((element) => {
            if ((element.textContent ?? "").trim().length === 0) return [];
            const described = describe(element);
            return described ? [described] : [];
          }),
          storageLabel: describe(document.querySelector('[data-testid="storage-meter"] p')),
        };
      });

      expect(samples.eyebrows.length, `${theme.label}: the home page must render small labels`).toBeGreaterThan(0);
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

    await closeSettingsSheet(page);
    expectNoErrors(errors);
  });
});

/**
 * T5c-b-b — the rest of the type-scale rescue.
 *
 * The first painted test grades the labels it can name on the boarding card.
 * This one is deliberately blunt: it walks every painted text node in the app
 * and fails on *any* of them below the 12px floor, on the boarding card, the
 * Edition cover, the cabin reader and the Saved tab. A named-selector test
 * only protects the labels someone remembered to list; a sweep protects the
 * ones the next feature adds.
 *
 * Decorative glyphs (`aria-hidden`, e.g. the Tango `=`/`×` gutter marks) and
 * screen-reader-only text are not reading type, so they are skipped.
 */
async function collectUndersizedLabels(page: Page, floor: number) {
  return page.evaluate((minPx) => {
    const undersized: { text: string; fontSize: number; selector: string }[] = [];
    const seen = new Set<Element>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node: Node | null = walker.nextNode();

    while (node) {
      const text = (node.textContent ?? "").trim();
      const parent = node.parentElement;
      node = walker.nextNode();

      if (!text || !parent || seen.has(parent)) continue;
      seen.add(parent);

      // Decoration and screen-reader-only copy are not labels a traveller reads.
      if (parent.closest('[aria-hidden="true"], .sr-only')) continue;

      const size = Number.parseFloat(window.getComputedStyle(parent).fontSize);
      if (!Number.isFinite(size) || size >= minPx) continue;

      // Ignore anything the layout is not actually painting.
      const rect = parent.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;

      undersized.push({
        text: text.slice(0, 40),
        fontSize: size,
        selector: parent.tagName.toLowerCase(),
      });
    }

    return undersized;
  }, floor);
}

test.describe("micro-label floor", () => {
  test("no painted text renders below 12px anywhere in the app", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    const surfaces: { name: string; labels: { text: string; fontSize: number; selector: string }[] }[] =
      [];

    // Open the one technical disclosure first, so its labels are graded too.
    await expandMoreOptions(page);
    surfaces.push({ name: "boarding card", labels: await collectUndersizedLabels(page, MIN_MICRO_LABEL_PX) });

    await packAndOpenMagazine(page);
    surfaces.push({ name: "edition cover", labels: await collectUndersizedLabels(page, MIN_MICRO_LABEL_PX) });

    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    surfaces.push({ name: "cabin reader", labels: await collectUndersizedLabels(page, MIN_MICRO_LABEL_PX) });

    // Keep one story so the Saved tab renders its real rows, not just empties.
    await page.getByTestId("reader-bookmark").click();
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await expect(page.getByTestId("saved-bookmarks")).toBeVisible();
    surfaces.push({ name: "saved tab", labels: await collectUndersizedLabels(page, MIN_MICRO_LABEL_PX) });

    for (const surface of surfaces) {
      expect(
        surface.labels,
        `${surface.name} still paints text below ${MIN_MICRO_LABEL_PX}px: ${JSON.stringify(
          surface.labels
        )}`
      ).toEqual([]);
    }

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

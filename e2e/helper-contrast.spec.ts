import { expect, test, type Page } from "@playwright/test";
import {
  WCAG_AA_NORMAL,
  contrastRatio,
  flattenBackgroundChain,
  formatContrastRatio,
} from "../src/lib/contrast";
import {
  THEMES,
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  watchForErrors,
} from "./support/harness";
import {
  GALLERY_ENTRIES,
  closeSettingsSheet,
  mockCatalog,
  mockGalleryCatalog,
  openSettingsSheet,
  packAndOpenMagazine,
  waitForBoardingCard,
} from "./support/catalogFixture";

/**
 * T14b-b — Cabin Dim helper text and one gallery caption treatment.
 *
 * The token audit (`e2e/theme-contrast.spec.ts`) proves `--pf-muted` itself is
 * legible in all three cabin lights. It cannot see the second half of the
 * problem: a helper label that *is* muted, then painted at 70% opacity, or a
 * placeholder that is muted at 80%. Those composites read 4.2:1 on Cabin Dim's
 * surface and 3.6:1 on Light's canvas even though the token passes on its own.
 *
 * So this spec grades the labels a traveller actually reads — the boarding
 * card's storage/status lines, the chapter count badges, the Length caption,
 * the edition summary and the gallery credits — against the colour Chromium
 * paints, in Light, Sepia and Cabin Dim, on both viewports. It also pins the
 * gallery's caption decoration: the tile title and the lightbox title must
 * share one rule instead of one underlining on hover while the other never does.
 *
 * `page.route` cannot intercept service-worker requests, so the worker stays
 * blocked here and every pack runs against the shared mocked catalog.
 */
test.use({ serviceWorkers: "block" });

type Sample = {
  label: string;
  text: string;
  color: string;
  fontSizePx: number;
  backgrounds: string[];
};

/** Describe every painted element matching `selector`, nearest background first. */
async function sampleLabels(page: Page, selectors: string[]): Promise<Sample[]> {
  return page.evaluate((list) => {
    const collectBackgrounds = (element: Element): string[] => {
      const chain: string[] = [];
      let node: Element | null = element;
      while (node) {
        chain.push(window.getComputedStyle(node).backgroundColor);
        node = node.parentElement;
      }
      return chain;
    };

    const samples: {
      label: string;
      text: string;
      color: string;
      fontSizePx: number;
      backgrounds: string[];
    }[] = [];

    for (const selector of list) {
      for (const element of Array.from(document.querySelectorAll(selector))) {
        // Decoration and screen-reader copy are not labels a traveller reads.
        if (element.closest('[aria-hidden="true"], .sr-only')) continue;

        const text = (element.textContent ?? "").replace(/\s+/g, " ").trim();
        if (!text) continue;

        // Anything the layout is not painting (collapsed panel, closed dialog).
        const rect = element.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;

        const style = window.getComputedStyle(element);
        samples.push({
          label: selector,
          text: text.slice(0, 60),
          color: style.color,
          fontSizePx: Number.parseFloat(style.fontSize),
          backgrounds: collectBackgrounds(element),
        });
      }
    }

    return samples;
  }, selectors);
}

/** Grade every sample against the composited backdrop it is really painted on. */
function expectLegible(samples: Sample[], themeLabel: string) {
  for (const sample of samples) {
    const painted = flattenBackgroundChain(sample.backgrounds);
    const ratio = contrastRatio(sample.color, painted);

    expect(ratio, `${themeLabel}: "${sample.text}" has an unparseable colour`).not.toBeNull();
    expect(
      ratio!,
      `${themeLabel}: "${sample.text}" (${sample.label}) reads ${formatContrastRatio(ratio!)} over ${JSON.stringify(painted)}`
    ).toBeGreaterThanOrEqual(WCAG_AA_NORMAL);
  }
}

async function applyTheme(page: Page, theme: (typeof THEMES)[number]) {
  for (let i = 0; i < 3 && (await page.locator("html").getAttribute("data-theme")) !== theme.id; i++) {
      // T18c-b: when the ⚙ sheet is open it covers the header, so use its own
      // three-way selector instead of the cycler behind the backdrop.
      if (await page.getByTestId("settings-modal").count()) {
        await page.getByRole("button", { name: `${theme.label} theme`, exact: true }).click();
      } else {
        await page.locator("header").getByRole("button", { name: /theme/i }).click();
      }
    }
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme.id);

  // Every control is `transition-colors`, and `body` eases its own background
  // over 220ms. Sampling mid-flight reports an interpolated backdrop (a grey
  // halfway between two themes) instead of the colour a traveller sees, so wait
  // for the running transitions to finish before measuring anything.
  await page.evaluate(async () => {
    await Promise.all(
      document.getAnimations().map((animation) => animation.finished.catch(() => undefined))
    );
  });
}

type CaptionStyle = { decoration: string; fontFamily: string; fontWeight: string };

async function captionStyle(page: Page, testId: string): Promise<CaptionStyle> {
  return page.getByTestId(testId).evaluate((element) => {
    const style = window.getComputedStyle(element);
    return {
      decoration: style.textDecorationLine,
      fontFamily: style.fontFamily,
      fontWeight: style.fontWeight,
    };
  });
}

test.describe("T14b-b helper text contrast", () => {
  test("boarding card and edition helper labels clear WCAG AA in every cabin light", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // The densest screen of quiet type: the storage receipt, the live status
    // line, the catalog summary and every uppercase eyebrow (Topics, Flight
    // length). T18c-b: the storage receipt lives in the ⚙ sheet, which can sit
    // open over the card without changing its computed styles.
    await openSettingsSheet(page);

    const BOARDING_LABELS = [
      '[data-testid="storage-meter"] p',
      '[data-testid="boarding-pass-header"] p',
      '[data-testid="catalog-summary"]',
      ".eyebrow",
    ];

    for (const theme of THEMES) {
      await applyTheme(page, theme);

      const samples = await sampleLabels(page, BOARDING_LABELS);
      expect(
        samples.length,
        `${theme.label}: the boarding card must render helper labels`
      ).toBeGreaterThan(0);
      expectLegible(samples, `${theme.label} boarding card`);

      await expectNoHorizontalOverflow(page);
    }

    await closeSettingsSheet(page);

    // Pack once, then grade the edition's quiet rows: the summary line, the
    // chapter count badges (previously muted at 70% opacity), the Length
    // caption and the eyebrows ("left", "Back of the magazine").
    await packAndOpenMagazine(page);

    const EDITION_LABELS = [
      '[data-testid="edition-summary"]',
      '[data-testid^="chapter-"] span',
      '[data-testid="length-filter"] > span',
      ".eyebrow",
    ];

    for (const theme of THEMES) {
      await applyTheme(page, theme);

      const samples = await sampleLabels(page, EDITION_LABELS);
      expect(samples.length, `${theme.label}: the edition must render helper labels`).toBeGreaterThan(
        0
      );
      expectLegible(samples, `${theme.label} edition`);

      await expectNoHorizontalOverflow(page);
    }

    expectNoErrors(errors);
  });

  test("gallery titles share one decoration rule and their credits stay legible", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await mockGalleryCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    const entry = GALLERY_ENTRIES[0];
    const tileTitle = page.getByTestId(`gallery-title-${entry.id}`);
    await tileTitle.scrollIntoViewIfNeeded();
    await expect(tileTitle).toBeVisible();

    for (const theme of THEMES) {
      await applyTheme(page, theme);

      const tile = await captionStyle(page, `gallery-title-${entry.id}`);
      // Neither title is a link (the whole tile is the button), so neither
      // underlines — the hover affordance is the image scale.
      expect(tile.decoration, `${theme.label}: the gallery tile title must not underline`).toBe(
        "none"
      );

      const tileMeta = await sampleLabels(page, [
        `[data-testid="gallery-meta-${entry.id}"]`,
        '[data-testid="gallery-count"]',
      ]);
      expect(tileMeta.length, `${theme.label}: the spread must render its credit lines`).toBe(2);
      expectLegible(tileMeta, `${theme.label} gallery tile`);

      await page.getByTestId(`gallery-photo-${entry.id}`).click();
      await expect(page.getByTestId("gallery-viewer")).toBeVisible();

      const viewer = await captionStyle(page, "gallery-viewer-title");
      expect(
        viewer.decoration,
        `${theme.label}: tile and lightbox titles must share one decoration rule`
      ).toBe(tile.decoration);
      expect(viewer.fontFamily, `${theme.label}: gallery titles must share one typeface`).toBe(
        tile.fontFamily
      );
      expect(viewer.fontWeight, `${theme.label}: gallery titles must share one weight`).toBe(
        tile.fontWeight
      );

      const viewerText = await sampleLabels(page, [
        '[data-testid="gallery-viewer-caption"]',
        '[data-testid="gallery-viewer-credit"]',
        '[data-testid="gallery-position"]',
      ]);
      expect(
        viewerText.length,
        `${theme.label}: the viewer must render its caption, credit and position`
      ).toBe(3);
      expectLegible(viewerText, `${theme.label} gallery viewer`);

      await page.getByTestId("gallery-close").click();
      await expect(page.getByTestId("gallery-viewer")).toHaveCount(0);

      await expectNoHorizontalOverflow(page);
    }

    expectNoErrors(errors);
  });
});

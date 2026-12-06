import { expect, test } from "@playwright/test";
import {
  expandMoreOptions,
  mockCatalog,
  mockGalleryCatalog,
  mockMasonryGalleryCatalog,
  packAndOpenMagazine,
  waitForBoardingCard,
  waitForVisualBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  readTable,
  waitForAnalyticsEvent,
  watchForErrors,
  type AnalyticsEventRow,
} from "./support/harness";

/**
 * T19-p1 — the `Photos (N)` chapter.
 *
 * Long flights bury their photography under dozens of story cards, so the
 * chapter rail now carries one extra pill that opens the packed masonry wall at
 * the top of the edition instead of the bottom. This spec proves:
 *
 *  - the pill appears only when the flight really carries verified photos
 *    (hidden on a 0-photo pack and on Image-lite),
 *  - selecting it replaces the cover/list with the uncollapsed wall, on the
 *    first screen, with the whole photo set reachable,
 *  - the existing full-screen viewer still opens at the exact photo index, and
 *  - the receipt stays counts-only (no title, artist or Commons URL).
 *
 * Runs on BOTH viewports: `mobile` (390x844) and `desktop` (1280x800).
 */

// `page.route` cannot intercept service-worker requests, so packing specs run
// with the worker blocked; Cache Storage still works from the page context.
test.use({ serviceWorkers: "block" });

test.describe("Photos chapter", () => {
  test("opens the packed wall at the top of the edition", async ({ page }, testInfo) => {
    const errors = watchForErrors(page);

    // Six Wikimedia photos + three packed memes/comics = nine pictures, which is
    // more than the spread's collapsed cap on both viewports.
    await mockMasonryGalleryCatalog(page);
    await gotoApp(page);
    await waitForVisualBoardingCard(page);
    await packAndOpenMagazine(page);

    const pill = page.getByTestId("chapter-photos");
    await expect(pill).toBeVisible();
    await expect(pill).toContainText("Photos");
    await expect(pill).toContainText("9");
    await expect(pill).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId("chapter-all")).toHaveAttribute("aria-pressed", "true");

    // A real 44px touch target, like every other chapter pill.
    const pillBox = await pill.boundingBox();
    expect(pillBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(pillBox?.width ?? 0).toBeGreaterThanOrEqual(44);

    await pill.click();

    const chapter = page.getByTestId("photos-chapter");
    await expect(chapter).toBeVisible();
    await expect(page.getByTestId("photo-gallery")).toHaveAttribute("data-variant", "chapter");
    await expect(pill).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("chapter-all")).toHaveAttribute("aria-pressed", "false");

    // The cover and the story list step aside: the traveller asked for pictures.
    await expect(page.getByTestId("cover-story")).toHaveCount(0);
    await expect(page.getByTestId("story-list")).toHaveCount(0);
    await expect(page.getByTestId("chapter-rail")).toBeVisible();

    // The chapter is uncollapsed — every packed picture, no extra "Show all" tap.
    await expect(page.getByTestId("gallery-count")).toHaveText("9 photos");
    await expect(page.getByTestId("gallery-expand")).toHaveCount(0);
    await expect(page.locator('[data-testid^="gallery-photo-"]')).toHaveCount(9);

    // "At the top": the wall starts below the rail but inside the first screen,
    // so no scrolling is needed to see photography.
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    const geometry = await page.evaluate(() => {
      const rail = document.querySelector('[data-testid="chapter-rail"]') as HTMLElement;
      const gallery = document.querySelector('[data-testid="photo-gallery"]') as HTMLElement;
      const firstTile = document.querySelector(
        '[data-testid^="gallery-photo-"]'
      ) as HTMLElement;
      return {
        viewport: window.innerHeight,
        railBottom: rail.getBoundingClientRect().bottom,
        galleryTop: gallery.getBoundingClientRect().top,
        firstTileTop: firstTile.getBoundingClientRect().top,
      };
    });
    expect(geometry.galleryTop).toBeGreaterThan(geometry.railBottom);
    expect(geometry.firstTileTop).toBeLessThan(geometry.viewport);

    // Counts only: how many pictures the chapter holds, never what they show.
    const opened = await waitForAnalyticsEvent(page, "photos_chapter_opened");
    expect(opened.props).toMatchObject({ photos: 9 });
    const rows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
    for (const row of rows.filter((entry) => entry.name === "photos_chapter_opened")) {
      const serialized = JSON.stringify(row.props ?? {});
      expect(serialized).not.toContain("masonry");
      expect(serialized).not.toContain("Lighthouse");
      expect(serialized).not.toContain("lemmy");
    }

    // The existing viewer still opens at that photo's exact index.
    await page.getByTestId("gallery-photo-masonry-panorama-coast").click();
    await expect(page.getByTestId("gallery-viewer")).toBeVisible();
    await expect(page.getByTestId("gallery-position")).toHaveText("1 of 9");
    await expect(page.getByTestId("gallery-viewer-title")).toHaveText(
      "A long coastline at low tide"
    );
    await page.getByTestId("gallery-close").click();
    await expect(page.getByTestId("gallery-viewer")).toHaveCount(0);

    // All stories brings the magazine back, with the calm back-page spread.
    await page.getByTestId("chapter-all").click();
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(page.getByTestId("story-list")).toBeVisible();
    await expect(page.getByTestId("photos-chapter")).toHaveCount(0);
    await expect(page.getByTestId("photo-gallery")).toHaveAttribute("data-variant", "spread");
    const collapsedCap = testInfo.project.name === "mobile" ? 6 : 8;
    await expect(page.locator('[data-testid^="gallery-photo-"]')).toHaveCount(collapsedCap);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("hides the pill when the flight carried no pictures", async ({ page }) => {
    const errors = watchForErrors(page);

    // The shared fixture advertises no gallery and packs no visual chapter.
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    await expect(page.getByTestId("chapter-photos")).toHaveCount(0);
    await expect(page.getByTestId("photo-gallery")).toHaveCount(0);
    // The rail is still the normal one — All stories first, then topics.
    await expect(page.getByTestId("chapter-all")).toHaveAttribute("aria-pressed", "true");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("an Image-lite flight has no Photos chapter", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockGalleryCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // T15a-b: Image-lite lives behind the technical disclosure.
    await expandMoreOptions(page);
    await page.getByRole("switch", { name: "Text only" }).click();
    await page.getByRole("button", { name: "Download for flight" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline", {
      timeout: 20_000,
    });
    await page.getByTestId("open-edition").click();
    await expect(page.getByTestId("cover-story")).toBeVisible();

    // No verified photos on the device means no chapter pill promising any.
    await expect(page.getByTestId("chapter-photos")).toHaveCount(0);
    await expect(page.getByTestId("photos-chapter")).toHaveCount(0);
    await expect(page.getByTestId("photo-gallery")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

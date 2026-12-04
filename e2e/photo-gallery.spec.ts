import { expect, test } from "@playwright/test";
import {
  GALLERY_ENTRIES,
  mockCatalog,
  mockGalleryCatalog,
  mockMasonryGalleryCatalog,
  mockVisualGalleryCatalog,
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
 * T9b/T9d — the back-of-the-magazine photo spread.
 *
 * T9a proves the bytes reach the device; this spec proves the traveller can
 * actually look at them: a vertical masonry wall of verified pictures, a
 * full-screen viewer with caption/credit and (only while online) the source
 * page, the flight's memes and comics merged in beside the Wikimedia photos,
 * and no dead section at all when the flight carried nothing visual.
 *
 * T9e replaces the old horizontal carousel with that wall, so this file also
 * proves the two/three-column layout, the natural aspect ratio of every tile
 * (a panorama, a portrait, a square meme, a tall strip), the collapsed cap and
 * the **Show all N photos** toggle.
 *
 * Runs on BOTH viewports: `mobile` (390x844) and `desktop` (1280x800).
 */

// `page.route` cannot intercept service-worker requests, so packing specs run
// with the worker blocked; Cache Storage still works from the page context.
test.use({ serviceWorkers: "block" });

/** A decoded `<img>` is proof the WebP really reached the page, not a frame. */
async function decoded(page: Parameters<typeof gotoApp>[0], testId: string): Promise<boolean> {
  return page.getByTestId(testId).evaluate((element) => {
    const image = element as HTMLImageElement;
    return image.complete && image.naturalWidth > 0;
  });
}

/** Scroll a lazy tile into view and wait until its own bytes have decoded. */
async function waitForDecodedImage(
  page: Parameters<typeof gotoApp>[0],
  testId: string
): Promise<void> {
  await page.getByTestId(testId).scrollIntoViewIfNeeded();
  await expect
    .poll(() => decoded(page, testId), {
      message: `${testId} should decode its own bytes`,
      timeout: 10_000,
    })
    .toBe(true);
}

test.describe("photo gallery spread", () => {
  test("opens the packed photos in a full-screen viewer", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockGalleryCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    const gallery = page.getByTestId("photo-gallery");
    await gallery.scrollIntoViewIfNeeded();
    await expect(gallery).toBeVisible();
    await expect(page.getByTestId("gallery-count")).toHaveText("2 photos");
    await expect(page.getByTestId("gallery-empty")).toHaveCount(0);

    // The first photo is a decoded thumbnail beside its date + title.
    await expect(page.getByTestId("gallery-thumb-commons-sunset-over-the-baltic-sea")).toBeVisible();
    expect(await decoded(page, "gallery-thumb-commons-sunset-over-the-baltic-sea")).toBe(true);
    await expect(
      page.getByTestId("gallery-photo-commons-sunset-over-the-baltic-sea")
    ).toContainText("Sunset over the Baltic Sea");
    // T19b-c — the tile names the source, never the day it was featured.
    await expect(
      page.getByTestId("gallery-meta-commons-sunset-over-the-baltic-sea")
    ).toHaveText("Wikimedia Commons");
    await expect(
      page.getByTestId("gallery-meta-commons-sunset-over-the-baltic-sea")
    ).not.toContainText("30 Nov 2026");

    await page.getByTestId("gallery-photo-commons-sunset-over-the-baltic-sea").click();

    const viewer = page.getByTestId("gallery-viewer");
    await expect(viewer).toBeVisible();
    await expect(viewer).toHaveAttribute("aria-modal", "true");
    // Issue fix — the black lightbox owns the whole viewport: the root's
    // reserved scrollbar gutter is released, so no light strip paints beside it.
    expect(
      await page.evaluate(() => ({
        gutter: document.documentElement.style.scrollbarGutter,
        overflow: document.documentElement.style.overflow,
      }))
    ).toEqual({ gutter: "auto", overflow: "hidden" });
    await expect(page.getByTestId("gallery-position")).toHaveText("1 of 2");
    await expect(page.getByTestId("gallery-viewer-title")).toHaveText(
      "Sunset over the Baltic Sea"
    );
    await expect(page.getByTestId("gallery-viewer-caption")).toContainText(
      "The Baltic at dusk"
    );
    await expect(page.getByTestId("gallery-viewer-credit")).toContainText("Jane Doe");
    await expect(page.getByTestId("gallery-viewer-credit")).toContainText("CC BY-SA 4.0");
    await expect(page.getByTestId("gallery-viewer-credit")).toContainText("30 Nov 2026");
    await expect(page.getByTestId("gallery-viewer-image")).toHaveAttribute(
      "alt",
      "Sunset over the Baltic Sea"
    );
    await expect(page.getByTestId("gallery-source-link")).toHaveAttribute(
      "href",
      GALLERY_ENTRIES[0].filePage
    );
    await expect(page.getByTestId("gallery-source-link")).toContainText("Wikimedia Commons");

    // One photo at a time, with the ends honestly disabled.
    await expect(page.getByTestId("gallery-prev")).toBeDisabled();
    await expect(page.getByTestId("gallery-next")).toBeEnabled();
    await page.getByTestId("gallery-next").click();
    await expect(page.getByTestId("gallery-position")).toHaveText("2 of 2");
    await expect(page.getByTestId("gallery-viewer-title")).toHaveText(
      "Night train through the Alps"
    );
    await expect(page.getByTestId("gallery-next")).toBeDisabled();
    expect(await decoded(page, "gallery-viewer-image")).toBe(true);

    // Counts only: the spread reports how many photos there were and where the
    // traveller looked — never a title, artist or Commons URL.
    const opened = await waitForAnalyticsEvent(page, "photo_gallery_opened");
    expect(opened.props).toMatchObject({ photos: 2, wikimedia: 2, visuals: 0 });
    const viewed = await waitForAnalyticsEvent(page, "photo_viewed");
    expect(viewed.props).toMatchObject({ index: 2, total: 2 });

    const rows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
    const galleryRows = rows.filter((row) =>
      ["photo_gallery_opened", "photo_viewed"].includes(row.name)
    );
    expect(galleryRows.length).toBeGreaterThanOrEqual(2);
    for (const row of galleryRows) {
      const serialized = JSON.stringify(row.props ?? {});
      expect(serialized).not.toContain("Baltic");
      expect(serialized).not.toContain("commons.wikimedia.org");
      expect(serialized).not.toContain("Jane Doe");
    }

    // Escape closes the viewer and hands focus back to the photo that opened it.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("gallery-viewer")).toHaveCount(0);
    await expect(
      page.getByTestId("gallery-photo-commons-sunset-over-the-baltic-sea")
    ).toBeFocused();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("hides the whole spread when the flight carried no pictures", async ({ page }) => {
    const errors = watchForErrors(page);

    // The shared fixture advertises no gallery and packs no visual chapter.
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    // T9d: an empty spread is not a section — no heading, no grid, no dead box.
    await expect(page.getByTestId("photo-gallery")).toHaveCount(0);
    await expect(page.getByTestId("gallery-empty")).toHaveCount(0);
    await expect(page.getByTestId("gallery-grid")).toHaveCount(0);
    await expect(page.getByTestId("gallery-count")).toHaveCount(0);
    await expect(page.getByTestId("gallery-expand")).toHaveCount(0);
    await expect(page.getByTestId("gallery-photo-commons-sunset-over-the-baltic-sea")).toHaveCount(0);

    // Nothing was opened, so nothing was reported.
    const rows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
    expect(rows.filter((row) => row.name === "photo_gallery_opened")).toHaveLength(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("does not offer the source page while offline", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockGalleryCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    const context = page.context();
    await context.setOffline(true);
    await expect(page.getByTestId("offline-banner")).toBeVisible();

    await page.getByTestId("photo-gallery").scrollIntoViewIfNeeded();
    await page.getByTestId("gallery-photo-commons-night-train-through-the-alps").click();

    // The photo itself is on the device, but a tap on the licence page could
    // only leave the magazine for a browser error page — so it is not offered.
    await expect(page.getByTestId("gallery-viewer")).toBeVisible();
    await expect(page.getByTestId("gallery-viewer-title")).toHaveText(
      "Night train through the Alps"
    );
    await expect(page.getByTestId("gallery-source-link")).toHaveCount(0);

    await context.setOffline(false);
    await expect(page.getByTestId("gallery-source-link")).toBeVisible();

    await page.getByTestId("gallery-close").click();
    await expect(page.getByTestId("gallery-viewer")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("merges packed memes and comics into the Wikimedia spread", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockVisualGalleryCatalog(page);
    await gotoApp(page);
    await waitForVisualBoardingCard(page);
    await packAndOpenMagazine(page);

    await page.getByTestId("photo-gallery").scrollIntoViewIfNeeded();
    // Two Wikimedia photos + two Lemmy posts + one xkcd strip.
    await expect(page.getByTestId("gallery-count")).toHaveText("5 photos");
    await expect(page.getByTestId("gallery-photo-commons-sunset-over-the-baltic-sea")).toBeVisible();
    await expect(page.getByTestId("gallery-photo-visual-visuals-1")).toBeVisible();
    await expect(page.getByTestId("gallery-photo-visual-visuals-2")).toBeVisible();
    await expect(page.getByTestId("gallery-photo-visual-breaks-1")).toBeVisible();
    // The text-only story from the same visual chapter must not appear.
    await expect(page.getByTestId("gallery-photo-visual-breaks-2")).toHaveCount(0);

    // A meme keeps its own title and source — never a Wikimedia credit, and
    // never the shared featured date on the tile (T19b-c).
    await expect(page.getByTestId("gallery-photo-visual-visuals-1")).toContainText(
      "Cats on a keyboard"
    );
    await expect(page.getByTestId("gallery-meta-visual-visuals-1")).toHaveText("Lemmy Memes");
    await expect(page.getByTestId("gallery-meta-visual-visuals-1")).not.toContainText(
      "30 Nov 2026"
    );
    await page.getByTestId("gallery-photo-visual-visuals-1").click();

    await expect(page.getByTestId("gallery-position")).toHaveText("3 of 5");
    await expect(page.getByTestId("gallery-viewer-title")).toHaveText("Cats on a keyboard");
    await expect(page.getByTestId("gallery-viewer-caption")).toContainText(
      "warmest part of the laptop"
    );
    await expect(page.getByTestId("gallery-viewer-credit")).toContainText("Lemmy Memes");
    await expect(page.getByTestId("gallery-viewer-credit")).not.toContainText(
      "Wikimedia Commons"
    );
    await expect(page.getByTestId("gallery-source-link")).toContainText("Lemmy Memes");
    await expect(page.getByTestId("gallery-source-link")).toHaveAttribute(
      "href",
      "https://lemmy.world/post/cats-on-a-keyboard"
    );

    // The comic strip is credited to xkcd, not to the photo gallery.
    await page.getByTestId("gallery-close").click();
    await page.getByTestId("gallery-photo-visual-breaks-1").click();
    await expect(page.getByTestId("gallery-viewer-title")).toHaveText("A comic about deadlines");
    await expect(page.getByTestId("gallery-viewer-credit")).toContainText("xkcd");
    await page.getByTestId("gallery-close").click();

    // Counts only — the merge reports the mix, never a title or source URL.
    const opened = await waitForAnalyticsEvent(page, "photo_gallery_opened");
    expect(opened.props).toMatchObject({ photos: 5, wikimedia: 2, visuals: 3 });
    const rows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
    for (const row of rows.filter((entry) => entry.name === "photo_gallery_opened")) {
      const serialized = JSON.stringify(row.props ?? {});
      expect(serialized).not.toContain("Cats");
      expect(serialized).not.toContain("lemmy.world");
      expect(serialized).not.toContain("xkcd");
    }

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("labels every tile with its source and keeps the date in the viewer", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockVisualGalleryCatalog(page);
    await gotoApp(page);
    await waitForVisualBoardingCard(page);
    await packAndOpenMagazine(page);

    await page.getByTestId("photo-gallery").scrollIntoViewIfNeeded();
    await expect(page.getByTestId("photo-gallery")).toBeVisible();

    // A Commons photo names Commons; a packed meme names its own feed.
    await expect(page.getByTestId("gallery-meta-commons-sunset-over-the-baltic-sea")).toHaveText(
      "Wikimedia Commons"
    );
    await expect(page.getByTestId("gallery-meta-visual-visuals-1")).toHaveText("Lemmy Memes");
    await expect(page.getByTestId("gallery-meta-visual-breaks-1")).toHaveText("xkcd");

    // No tile carries a featured-date stamp: the wall is timeless, and several
    // packed pictures would otherwise repeat the same day.
    const tileLabels = await page.locator('[data-testid^="gallery-meta-"]').allTextContents();
    expect(tileLabels.length).toBeGreaterThan(0);
    for (const label of tileLabels) {
      expect(label.trim().length).toBeGreaterThan(0);
      expect(label).not.toMatch(/\d{1,4}/);
      expect(label).not.toContain("Nov");
    }

    // The full credit and date are still one tap away inside the viewer.
    await page.getByTestId("gallery-photo-commons-sunset-over-the-baltic-sea").click();
    await expect(page.getByTestId("gallery-viewer")).toBeVisible();
    await expect(page.getByTestId("gallery-viewer-credit")).toContainText("Wikimedia Commons");
    await expect(page.getByTestId("gallery-viewer-credit")).toContainText("30 Nov 2026");
    await expect(page.getByTestId("gallery-viewer-caption")).toContainText("The Baltic at dusk");

    // Escape closes it and leaves the wall (and the article list) exactly there.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("gallery-viewer")).toHaveCount(0);
    await expect(page.getByTestId("photo-gallery")).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("lays the spread out as a vertical masonry wall with natural shapes", async ({
    page,
  }, testInfo) => {
    const errors = watchForErrors(page);

    await mockMasonryGalleryCatalog(page);
    await gotoApp(page);
    await waitForVisualBoardingCard(page);
    await packAndOpenMagazine(page);

    const mobile = testInfo.project.name === "mobile";
    const collapsedCap = mobile ? 6 : 8;

    await page.getByTestId("photo-gallery").scrollIntoViewIfNeeded();
    await expect(page.getByTestId("photo-gallery")).toBeVisible();
    await expect(page.getByTestId("gallery-count")).toHaveText("9 photos");

    // A vertical wall, not a carousel: the grid is the multi-column container
    // and nothing inside the spread scrolls sideways.
    const grid = page.getByTestId("gallery-grid");
    await expect(grid).toBeVisible();
    const columnCount = await grid.evaluate(
      (element) => getComputedStyle(element).columnCount
    );
    expect(columnCount).toBe(mobile ? "2" : "3");

    const sidewaysScrollers = await page.getByTestId("photo-gallery").evaluate((section) =>
      Array.from(section.querySelectorAll<HTMLElement>("*")).filter((element) => {
        const style = getComputedStyle(element);
        const scrolls = style.overflowX === "auto" || style.overflowX === "scroll";
        return scrolls && element.scrollWidth > element.clientWidth + 1;
      }).length
    );
    expect(sidewaysScrollers).toBe(0);

    // Two columns on a phone, three on a wide screen — measured from where the
    // tiles really sit, not from the class name.
    const columnOffsets = await page.getByTestId("photo-gallery").evaluate((section) => {
      const offsets = new Set<number>();
      for (const tile of Array.from(
        section.querySelectorAll<HTMLElement>('[data-testid^="gallery-photo-"]')
      )) {
        offsets.add(Math.round(tile.getBoundingClientRect().left * 10) / 10);
      }
      return Array.from(offsets).sort((a, b) => a - b);
    });
    expect(columnOffsets).toHaveLength(mobile ? 2 : 3);

    // Collapsed: the tail of the spread is simply not in the DOM yet.
    await expect(
      page.locator('[data-testid^="gallery-photo-"]')
    ).toHaveCount(collapsedCap);
    await expect(page.getByTestId("gallery-photo-visual-breaks-1")).toHaveCount(0);
    const toggle = page.getByTestId("gallery-expand");
    await expect(toggle).toHaveText("Show all 9 photos");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");

    await toggle.scrollIntoViewIfNeeded();
    const toggleBox = await toggle.boundingBox();
    expect(toggleBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    await toggle.click();

    // Expanded: every picture is on the wall, in one tap, both ways.
    await expect(page.locator('[data-testid^="gallery-photo-"]')).toHaveCount(9);
    await expect(toggle).toHaveText("Show fewer");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const expandedEvent = await waitForAnalyticsEvent(page, "gallery_expanded");
    expect(expandedEvent.props).toMatchObject({ expanded: true, photos: 9, shown: 9 });

    // Every tile keeps its own natural aspect ratio — no forced landscape crop.
    for (const [id, ratio] of [
      ["masonry-panorama-coast", 640 / 300],
      ["masonry-portrait-lighthouse", 300 / 450],
      ["masonry-square-window", 420 / 420],
      ["masonry-panorama-runway", 640 / 200],
      ["visual-visuals-1", 400 / 400],
      ["visual-visuals-2", 480 / 160],
    ] as const) {
      await waitForDecodedImage(page, `gallery-thumb-${id}`);
      const measured = await page.getByTestId(`gallery-thumb-${id}`).evaluate((element) => {
        const image = element as HTMLImageElement;
        const rect = image.getBoundingClientRect();
        return {
          ratio: image.naturalWidth / image.naturalHeight,
          boxRatio: rect.width / rect.height,
          height: rect.height,
        };
      });
      expect(measured.ratio).toBeCloseTo(ratio, 1);
      expect(measured.boxRatio).toBeCloseTo(ratio, 1);
    }

    // A meme brings its own source, so the tile credits Lemmy, not Wikimedia —
    // and the wall stays timeless: no featured-date stamp on any tile.
    await expect(page.getByTestId("gallery-meta-visual-visuals-1")).toHaveText("Lemmy Memes");

    // Only an ultra-tall strip is capped (and the lightbox still shows it whole).
    await waitForDecodedImage(page, "gallery-thumb-visual-breaks-1");
    const strip = await page.getByTestId("gallery-thumb-visual-breaks-1").evaluate(
      (element) => {
        const image = element as HTMLImageElement;
        const rect = image.getBoundingClientRect();
        return {
          ratio: image.naturalWidth / image.naturalHeight,
          boxRatio: rect.width / rect.height,
          height: rect.height,
        };
      }
    );
    expect(strip.ratio).toBeCloseTo(300 / 900, 1);
    expect(strip.height).toBeLessThanOrEqual(421);
    expect(strip.boxRatio).toBeGreaterThan(strip.ratio);

    // The lightbox still walks the *whole* photo set from the first tile.
    await page.getByTestId("gallery-photo-masonry-panorama-coast").click();
    await expect(page.getByTestId("gallery-position")).toHaveText("1 of 9");
    await expect(page.getByTestId("gallery-prev")).toBeDisabled();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("gallery-position")).toHaveText("2 of 9");
    await page.keyboard.press("ArrowLeft");
    await expect(page.getByTestId("gallery-position")).toHaveText("1 of 9");
    await page.getByTestId("gallery-close").click();
    await expect(page.getByTestId("gallery-viewer")).toHaveCount(0);

    // Collapsing puts the wall back the way it was — no hidden state left over.
    await toggle.click();
    await expect(page.locator('[data-testid^="gallery-photo-"]')).toHaveCount(collapsedCap);
    await expect(toggle).toHaveText("Show all 9 photos");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    const collapsedEvent = await waitForAnalyticsEvent(page, "gallery_expanded");
    expect(collapsedEvent.props).toMatchObject({
      expanded: false,
      photos: 9,
      shown: collapsedCap,
    });

    // Counts only: the toggle never reports a title, a source or an image path.
    const rows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
    for (const row of rows.filter((entry) => entry.name === "gallery_expanded")) {
      const serialized = JSON.stringify(row.props ?? {});
      expect(serialized).not.toContain("masonry");
      expect(serialized).not.toContain("Lighthouse");
      expect(serialized).not.toContain("lemmy");
    }

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

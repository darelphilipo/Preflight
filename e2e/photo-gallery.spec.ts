import { expect, test } from "@playwright/test";
import {
  GALLERY_ENTRIES,
  mockCatalog,
  mockGalleryCatalog,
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
 * actually look at them: a snap rail of verified pictures, a full-screen viewer
 * with caption/credit and (only while online) the source page, the flight's
 * memes and comics merged in beside the Wikimedia photos, and no dead section
 * at all when the flight carried nothing visual.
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
    await expect(
      page.getByTestId("gallery-photo-commons-sunset-over-the-baltic-sea")
    ).toContainText("30 Nov 2026");

    await page.getByTestId("gallery-photo-commons-sunset-over-the-baltic-sea").click();

    const viewer = page.getByTestId("gallery-viewer");
    await expect(viewer).toBeVisible();
    await expect(viewer).toHaveAttribute("aria-modal", "true");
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

    // T9d: an empty spread is not a section — no heading, no rail, no dead box.
    await expect(page.getByTestId("photo-gallery")).toHaveCount(0);
    await expect(page.getByTestId("gallery-empty")).toHaveCount(0);
    await expect(page.getByTestId("gallery-rail")).toHaveCount(0);
    await expect(page.getByTestId("gallery-count")).toHaveCount(0);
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

    // A meme keeps its own title, date and source — never a Wikimedia credit.
    await expect(page.getByTestId("gallery-photo-visual-visuals-1")).toContainText(
      "Cats on a keyboard"
    );
    await expect(page.getByTestId("gallery-photo-visual-visuals-1")).toContainText(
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
});

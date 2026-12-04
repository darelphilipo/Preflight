import { expect, test, type Page } from "@playwright/test";
import {
  mockReaderImageCatalog,
  packAndOpenMagazine,
  waitForBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  readTable,
  waitForAnalyticsEvent,
  watchForErrors,
  type AnalyticsEventRow,
} from "./support/harness";

/**
 * T16b — the cabin reader's tap-to-zoom picture viewer.
 *
 * A packed story's `<img>` is 100% of a phone column, which is fine for a photo
 * and useless for a diagram or a comic. Tapping one now lifts it onto a black
 * full-screen viewer with its `alt` + `figcaption` underneath and a 1x/2x
 * toggle. Every dismissal (the X, Escape, browser/Android Back) must leave the
 * story open behind it, and the only thing counted is the chapter id.
 *
 * Runs on BOTH viewports: `mobile` (390x844) and `desktop` (1280x800).
 */

test.use({ serviceWorkers: "block" });

type PreferenceRow = { key: string; value: unknown };

async function openPackedEdition(page: Page): Promise<void> {
  await mockReaderImageCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
}

async function openCoverStory(page: Page): Promise<void> {
  await page.getByTestId("open-cover-story").click();
  await expect(page.getByTestId("article-reader")).toBeVisible();
}

/** The story's own picture (never the hero thumbnail on the cover behind). */
function bodyImage(page: Page) {
  return page.getByTestId("reader-body").locator("img").first();
}

/**
 * Closing the viewer from inside the app also pops the history entry it pushed.
 * Waiting for that entry to disappear keeps the next open (and any real Back)
 * from racing the internal `history.back()`.
 */
async function waitForViewerHistoryToSettle(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(
        () => Boolean((window.history.state as Record<string, unknown> | null)?.preflightImageViewer)
      )
    )
    .toBe(false);
}

async function expectViewerClosed(page: Page): Promise<void> {
  await expect(page.getByTestId("reader-image-viewer")).toHaveCount(0);
  await waitForViewerHistoryToSettle(page);
}

test.describe("reader image zoom", () => {
  test("tapping a story picture opens the full-screen viewer with alt, caption and 2x", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);
    await openCoverStory(page);

    const image = bodyImage(page);
    await image.scrollIntoViewIfNeeded();
    await expect(image).toBeVisible();
    await expect(page.getByTestId("reader-image-viewer")).toHaveCount(0);

    await image.click();

    const viewer = page.getByTestId("reader-image-viewer");
    await expect(viewer).toBeVisible();
    await expect(viewer).toHaveAttribute("role", "dialog");
    await expect(viewer).toHaveAttribute("aria-modal", "true");

    // The picture's meaning survives the zoom: alt text plus its caption.
    await expect(page.getByTestId("reader-image-alt")).toHaveText(
      "A labelled diagram of a jet engine"
    );
    await expect(page.getByTestId("reader-image-caption")).toContainText(
      "the bypass air never touches the core"
    );

    // Full-screen (exactly the reader's own screen) and dark, even in the
    // reader's default light theme.
    const box = await viewer.boundingBox();
    const readerBox = await page.getByTestId("article-reader").boundingBox();
    expect(box?.width).toBe(readerBox?.width);
    expect(box?.height).toBe(readerBox?.height);
    await expect
      .poll(() => viewer.evaluate((element) => getComputedStyle(element).backgroundColor))
      .toBe("rgb(0, 0, 0)");

    // Issue fix — the black viewer (and its scrollable stage) must paint a dark
    // scrollbar even in the reader's Light/Sepia theme. Without `color-scheme:
    // dark` Chromium reserved a cream gutter down the right edge.
    expect(await viewer.evaluate((element) => getComputedStyle(element).colorScheme)).toBe("dark");
    expect(
      await page
        .getByTestId("reader-image-stage")
        .evaluate((element) => getComputedStyle(element).colorScheme)
    ).toBe("dark");

    // Issue fix — the root's reserved scrollbar gutter is released too, so no
    // light page strip survives beside the black stage on a desktop viewport.
    expect(
      await page.evaluate(() => ({
        gutter: document.documentElement.style.scrollbarGutter,
        overflow: document.documentElement.style.overflow,
      }))
    ).toEqual({ gutter: "auto", overflow: "hidden" });

    // 1x fits the picture to the column; 2x makes the stage scroll sideways.
    const full = page.getByTestId("reader-image-full");
    const fitWidth = (await full.boundingBox())?.width ?? 0;
    await expect(page.getByTestId("reader-image-zoom")).toHaveAttribute(
      "aria-pressed",
      "false"
    );

    await page.getByTestId("reader-image-zoom").click();
    await expect(page.getByTestId("reader-image-zoom")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect(viewer).toHaveAttribute("data-zoom", "2");

    await expect
      .poll(async () => (await full.boundingBox())?.width ?? 0)
      .toBeGreaterThan(fitWidth * 1.5);
    await expect
      .poll(() =>
        page
          .getByTestId("reader-image-stage")
          .evaluate((stage) => stage.scrollWidth > stage.clientWidth)
      )
      .toBe(true);

    // Both controls are thumb-sized.
    for (const testId of ["reader-image-zoom", "reader-image-close"]) {
      const control = await page.getByTestId(testId).boundingBox();
      expect(control?.width ?? 0).toBeGreaterThanOrEqual(44);
      expect(control?.height ?? 0).toBeGreaterThanOrEqual(44);
    }

    // Zero-PII: the chapter id only — never the image URL, alt or caption.
    const zoomed = await waitForAnalyticsEvent(page, "article_image_zoomed");
    expect(zoomed.props).toEqual({ topicId: "tech" });
    const payload = JSON.stringify(zoomed.props);
    expect(payload).not.toContain("reader-diagram");
    expect(payload).not.toContain("jet engine");
    expect(payload).not.toContain("bypass air");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the X, Escape and browser Back each close the picture and keep the story", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);
    await openCoverStory(page);

    const viewer = page.getByTestId("reader-image-viewer");
    const image = bodyImage(page);
    await image.scrollIntoViewIfNeeded();

    // The close control is a one-tap dismissal.
    await image.click();
    await expect(viewer).toBeVisible();
    await page.getByTestId("reader-image-close").click();
    await expectViewerClosed(page);
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await expect(page.getByTestId("reader-title")).toHaveText("tech story 1");

    // Escape peels the viewer off, not the story.
    await image.scrollIntoViewIfNeeded();
    await image.click();
    await expect(viewer).toBeVisible();
    await page.keyboard.press("Escape");
    await expectViewerClosed(page);
    await expect(page.getByTestId("article-reader")).toBeVisible();

    // Browser / Android Back dismisses the viewer and nothing else.
    await image.scrollIntoViewIfNeeded();
    await image.click();
    await expect(viewer).toBeVisible();
    // Issue fix — the viewer owns a real URL entry stacked on the story.
    await expect(page).toHaveURL(/#article\/tech-1~preflightImageViewer$/);
    await page.goBack();
    await expectViewerClosed(page);
    await expect(page).toHaveURL(/#article\/tech-1$/);
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await expect(page.getByTestId("reader-title")).toHaveText("tech story 1");

    // No zoom was chosen in this test, so the remembered level is still fit.
    await image.scrollIntoViewIfNeeded();
    await image.click();
    await expect(viewer).toHaveAttribute("data-zoom", "1");
    await page.getByTestId("reader-image-close").click();
    await expectViewerClosed(page);

    // A second Back, with no viewer open, leaves the story as the reader expects.
    await page.goBack();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(
      primaryNav(page).getByRole("button", { name: "Edition" })
    ).toHaveAttribute("aria-current", "page");

    // One event per open — four opens, four rows.
    const rows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
    expect(rows.filter((row) => row.name === "article_image_zoomed")).toHaveLength(4);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the chosen zoom is remembered for the next picture and after a reload", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);
    await openCoverStory(page);

    const viewer = page.getByTestId("reader-image-viewer");
    const image = bodyImage(page);
    await image.scrollIntoViewIfNeeded();

    // A diagram is unreadable at 1x, so the traveller zooms it.
    await image.click();
    await expect(viewer).toHaveAttribute("data-zoom", "1");
    await page.getByTestId("reader-image-zoom").click();
    await expect(viewer).toHaveAttribute("data-zoom", "2");

    const changed = await waitForAnalyticsEvent(page, "reader_image_zoom_changed");
    expect(changed.props).toEqual({ zoom: 2 });

    // The level outlives the viewer: reopening the same picture is already 2x.
    await page.getByTestId("reader-image-close").click();
    await expectViewerClosed(page);
    await image.click();
    await expect(viewer).toHaveAttribute("data-zoom", "2");
    await page.goBack();
    await expectViewerClosed(page);

    // Stored as one preference row, so it survives the app being reopened.
    await expect
      .poll(async () => {
        const prefs = (await readTable<PreferenceRow>(page, "preferences")) ?? [];
        return prefs.find((row) => row.key === "readerImageZoom")?.value ?? 0;
      })
      .toBe(2);

    await page.reload({ waitUntil: "domcontentloaded" });
    await primaryNav(page).getByRole("button", { name: "Edition" }).click();
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await openCoverStory(page);

    const reopened = bodyImage(page);
    await reopened.scrollIntoViewIfNeeded();
    await reopened.click();
    await expect(page.getByTestId("reader-image-viewer")).toHaveAttribute(
      "data-zoom",
      "2"
    );

    // And it is a toggle, not a one-way door: back to fit is remembered too.
    await page.getByTestId("reader-image-zoom").click();
    await expect(page.getByTestId("reader-image-viewer")).toHaveAttribute(
      "data-zoom",
      "1"
    );
    await page.getByTestId("reader-image-close").click();
    await expectViewerClosed(page);
    await expect
      .poll(async () => {
        const prefs = (await readTable<PreferenceRow>(page, "preferences")) ?? [];
        return prefs.find((row) => row.key === "readerImageZoom")?.value ?? 2;
      })
      .toBe(1);

    const toggles = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
    expect(toggles.filter((row) => row.name === "reader_image_zoom_changed")).toHaveLength(2);
    // Zero-PII: the level and nothing else.
    for (const row of toggles) {
      if (row.name !== "reader_image_zoom_changed") continue;
      expect(Object.keys(row.props)).toEqual(["zoom"]);
    }

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

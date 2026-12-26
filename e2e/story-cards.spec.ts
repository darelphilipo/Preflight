import { expect, test, type Page } from "@playwright/test";
import {
  expandMoreOptions,
  mockCatalog,
  mockMixedThumbnailCatalog,
  packAndOpenMagazine,
  waitForBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  watchForErrors,
} from "./support/harness";

/**
 * T5b-c — full-card tap targets and story thumbnails.
 *
 * Every test runs on BOTH viewports (`mobile` 390x844 and `desktop` 1280x800).
 * The service worker is blocked so `page.route` can serve the mocked catalog,
 * while IndexedDB and Cache Storage stay real.
 *
 * The shared fixture packs `tech story 1`, `science story 1`, `tech story 2`, so
 * the cover is `tech story 1` and the story list holds `science-1` + `tech-2`.
 */

test.use({ serviceWorkers: "block" });

async function openPackedEdition(page: Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
}

test.describe("story cards", () => {
  test("the whole card opens the reader, by tap and by keyboard", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    // Tapping the card body — not a button inside it — opens the story.
    await page.getByTestId("story-science-1").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await expect(page.getByTestId("reader-title")).toHaveText("science story 1");

    // Back returns to the cover; the card is still there to be tapped again.
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect(page.getByTestId("story-science-1")).toBeVisible();

    // The stretched overlay is a real button, so Enter opens the story…
    await page.getByTestId("open-tech-2").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("reader-title")).toHaveText("tech story 2");

    // Escape closes it again (the reader is a modal dialog).
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    // …and so does Space.
    await page.getByTestId("open-tech-2").focus();
    await page.keyboard.press("Space");
    await expect(page.getByTestId("reader-title")).toHaveText("tech story 2");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("Mark read stays its own control and never opens the reader", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    await page.getByTestId("mark-read-science-1").click();

    // The reader did not open, and the story is honestly marked read.
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect(page.getByTestId("story-science-1")).toHaveAttribute("data-read", "true");
    await expect(page.getByTestId("mark-read-science-1")).toHaveAttribute("aria-pressed", "true");

    // The card itself is still a tap target afterwards.
    await page.getByTestId("story-science-1").click();
    await expect(page.getByTestId("reader-title")).toHaveText("science story 1");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("shows a square verified thumbnail for an image pack, none for image-lite", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    // The shared fixture verifies one image per story, so the card has a photo.
    const thumb = page.getByTestId("thumb-science-1");
    await expect(thumb).toBeVisible();
    await expect(thumb).toHaveAttribute("src", /\/data\/images\/science-1\.webp$/);

    const box = await thumb.boundingBox();
    expect(box).not.toBeNull();
    expect(box?.width).toBeGreaterThanOrEqual(74);
    expect(box?.width).toBeLessThanOrEqual(78);
    // Square: the scan-by-photo frame must not stretch the layout.
    expect(Math.abs((box?.width ?? 0) - (box?.height ?? 0))).toBeLessThanOrEqual(1);

    // The photo really decoded, so it is not an empty frame.
    await expect
      .poll(() => thumb.evaluate((element) => (element as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("Mark read hugs the same right card edge with or without a thumbnail", async ({ page }) => {
    const errors = watchForErrors(page);

    // One edition, both card shapes: tech-2 verified its photo, science-1 has none.
    await mockMixedThumbnailCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    await expect(page.getByTestId("thumb-tech-2")).toBeVisible();
    await expect(page.getByTestId("thumb-science-1")).toHaveCount(0);

    // How far the pill ends from its own card's right edge: a desktop shows the
    // cards in two columns, so the pills share a line but not an x position.
    const gap = async (id: string): Promise<number> => {
      const pill = (await page.getByTestId(`mark-read-${id}`).boundingBox())!;
      const card = (await page.getByTestId(`story-${id}`).boundingBox())!;
      return Math.abs(card.x + card.width - (pill.x + pill.width));
    };

    // The regression: the footer used to live inside the thumbnail-flexed text
    // column, so a photo shifted the pill left by ~92px. Both hug their card.
    expect(await gap("tech-2")).toBeLessThanOrEqual(1);
    expect(await gap("science-1")).toBeLessThanOrEqual(1);

    // Marking the thumbnail-less card read relabels it without moving the edge.
    await page.getByTestId("mark-read-science-1").click();
    await expect(page.getByTestId("mark-read-science-1")).toHaveText("Read");

    expect(await gap("science-1")).toBeLessThanOrEqual(1);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("an image-lite edition falls back to text with no broken thumbnail", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // T15a-b: Image-lite lives behind the technical disclosure.
    await expandMoreOptions(page);
    await page.getByRole("switch", { name: "Text only" }).click();
    await packAndOpenMagazine(page);

    // The edition is readable…
    await expect(page.getByTestId("story-science-1")).toBeVisible();
    await expect(page.getByTestId("story-science-1")).toContainText("science story 1");

    // …but nothing claims an image it never verified.
    await expect(page.getByTestId("thumb-science-1")).toHaveCount(0);
    await expect(page.getByTestId("thumb-tech-2")).toHaveCount(0);
    await expect(page.getByTestId("cover-image")).toHaveCount(0);

    // Cards still open the reader without a photo.
    await page.getByTestId("story-science-1").click();
    await expect(page.getByTestId("reader-title")).toHaveText("science story 1");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

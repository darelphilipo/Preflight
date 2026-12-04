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
  watchForErrors,
  type AnalyticsEventRow,
} from "./support/harness";

/**
 * T19b-d-b — swipe between the pictures inside the reader's viewer.
 *
 * A story with three diagrams should not make a traveller close the viewer,
 * scroll the column, and tap the next picture. One horizontal swipe (or the
 * arrow keys, or either chevron) now steps to the previous/next picture in
 * place; the ends simply stop instead of wrapping, and the viewer never closes.
 *
 * Runs on BOTH viewports: `mobile` (390x844) and `desktop` (1280x800).
 */

test.use({ serviceWorkers: "block" });

const FIRST_ALT = "A labelled diagram of a jet engine";
const SECOND_ALT = "A cutaway of a turbofan combustor";
const THIRD_ALT = "A close-up of a turbine blade";

async function openCoverStoryViewer(page: Page): Promise<void> {
  await mockReaderImageCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
  await page.getByTestId("open-cover-story").click();
  await expect(page.getByTestId("article-reader")).toBeVisible();

  const image = page.getByTestId("reader-body").locator("img").first();
  await image.scrollIntoViewIfNeeded();
  await expect(image).toBeVisible();
  await image.click();
  await expect(page.getByTestId("reader-image-viewer")).toBeVisible();
}

/** Drag across the middle of the picture stage, well clear of the chevrons. */
async function swipeStage(page: Page, direction: "left" | "right"): Promise<void> {
  const box = await page.getByTestId("reader-image-stage").boundingBox();
  if (!box) throw new Error("The picture stage has no box.");

  const y = box.y + box.height / 2;
  const startX = direction === "left" ? box.x + box.width * 0.75 : box.x + box.width * 0.25;
  const endX = direction === "left" ? box.x + box.width * 0.25 : box.x + box.width * 0.75;

  await page.mouse.move(startX, y);
  await page.mouse.down();
  await page.mouse.move(endX, y, { steps: 8 });
  await page.mouse.up();
}

async function waitForViewerHistoryToSettle(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(
        () => Boolean((window.history.state as Record<string, unknown> | null)?.preflightImageViewer)
      )
    )
    .toBe(false);
}

test.describe("reader picture swipe", () => {
  test("chevrons and arrow keys step through a story's pictures and stop at the ends", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await openCoverStoryViewer(page);

    const viewer = page.getByTestId("reader-image-viewer");
    const counter = page.getByTestId("reader-image-counter");

    // The story really has three pictures, and the viewer opens on the first.
    await expect(viewer).toHaveAttribute("data-total", "3");
    await expect(viewer).toHaveAttribute("data-index", "0");
    await expect(counter).toHaveText("1 / 3");
    await expect(page.getByTestId("reader-image-alt")).toHaveText(FIRST_ALT);

    // At the first picture there is nowhere back to go, so only "next" exists.
    await expect(page.getByTestId("reader-image-prev")).toHaveCount(0);
    const next = page.getByTestId("reader-image-next");
    await expect(next).toBeVisible();

    // Every navigation control is thumb-sized.
    for (const control of [next]) {
      const box = await control.boundingBox();
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }

    // One tap forward: the picture, its caption and the counter all move.
    await next.click();
    await expect(viewer).toHaveAttribute("data-index", "1");
    await expect(counter).toHaveText("2 / 3");
    await expect(page.getByTestId("reader-image-alt")).toHaveText(SECOND_ALT);
    await expect(page.getByTestId("reader-image-caption")).toContainText(
      "fuel burns only inside the liner"
    );

    // ... and one tap back returns to the diagram the traveller started on.
    const prev = page.getByTestId("reader-image-prev");
    await expect(prev).toBeVisible();
    const prevBox = await prev.boundingBox();
    expect(prevBox?.width ?? 0).toBeGreaterThanOrEqual(44);
    expect(prevBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    await prev.click();
    await expect(viewer).toHaveAttribute("data-index", "0");
    await expect(page.getByTestId("reader-image-alt")).toHaveText(FIRST_ALT);

    // The arrow keys do the same without ever closing the viewer.
    await page.keyboard.press("ArrowRight");
    await expect(viewer).toHaveAttribute("data-index", "1");
    await expect(page.getByTestId("reader-image-alt")).toHaveText(SECOND_ALT);
    await page.keyboard.press("ArrowRight");
    await expect(viewer).toHaveAttribute("data-index", "2");
    await expect(page.getByTestId("reader-image-alt")).toHaveText(THIRD_ALT);
    await expect(counter).toHaveText("3 / 3");
    await expect(page.getByTestId("reader-image-next")).toHaveCount(0);

    await page.keyboard.press("ArrowLeft");
    await expect(viewer).toHaveAttribute("data-index", "1");
    await expect(page.getByTestId("reader-image-alt")).toHaveText(SECOND_ALT);

    // At the last picture, forward stops rather than wrapping back to the first.
    await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("reader-image-alt")).toHaveText(THIRD_ALT);
    await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("reader-image-alt")).toHaveText(THIRD_ALT);
    await expect(viewer).toHaveAttribute("data-index", "2");
    await expect(viewer).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("a horizontal swipe moves between pictures, is counted, and Back still leaves the story open", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await openCoverStoryViewer(page);

    const viewer = page.getByTestId("reader-image-viewer");
    await expect(viewer).toHaveAttribute("data-index", "0");

    // A left swipe moves to the next picture in place.
    await swipeStage(page, "left");
    await expect(viewer).toHaveAttribute("data-index", "1");
    await expect(page.getByTestId("reader-image-alt")).toHaveText(SECOND_ALT);
    await expect(page.getByTestId("reader-image-caption")).toContainText(
      "fuel burns only inside the liner"
    );

    // A right swipe returns to the previous one.
    await swipeStage(page, "right");
    await expect(viewer).toHaveAttribute("data-index", "0");
    await expect(page.getByTestId("reader-image-alt")).toHaveText(FIRST_ALT);

    // Swiping back from the first picture stays put instead of wrapping.
    await swipeStage(page, "right");
    await expect(viewer).toHaveAttribute("data-index", "0");

    // Swiping forward twice reaches the last picture, where the end holds too.
    await swipeStage(page, "left");
    await swipeStage(page, "left");
    await expect(viewer).toHaveAttribute("data-index", "2");
    await expect(page.getByTestId("reader-image-alt")).toHaveText(THIRD_ALT);
    await swipeStage(page, "left");
    await expect(viewer).toHaveAttribute("data-index", "2");
    await expect(viewer).toBeVisible();

    // Zero-PII: one direction slug per real move — never a URL, alt or caption.
    const moves = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
    const navigations = moves.filter((row) => row.name === "article_image_navigated");
    expect(navigations).toHaveLength(4);
    expect(navigations.map((row) => row.props.direction)).toEqual([
      "next",
      "prev",
      "next",
      "next",
    ]);
    const payload = JSON.stringify(navigations.map((row) => row.props));
    expect(payload).not.toContain("reader-diagram");
    expect(payload).not.toContain("jet engine");
    expect(payload).not.toContain("bypass air");
    for (const row of navigations) {
      expect(Object.keys(row.props)).toEqual(["direction"]);
    }
    // The open itself is still counted exactly once.
    expect(moves.filter((row) => row.name === "article_image_zoomed")).toHaveLength(1);

    // Back closes the viewer and nothing else — swiping pushed no extra history.
    await page.goBack();
    await expect(page.getByTestId("reader-image-viewer")).toHaveCount(0);
    await waitForViewerHistoryToSettle(page);
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await expect(page.getByTestId("reader-title")).toHaveText("tech story 1");

    // A second Back leaves the story entirely, exactly as before.
    await page.goBack();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(
      primaryNav(page).getByRole("button", { name: "Edition" })
    ).toHaveAttribute("aria-current", "page");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

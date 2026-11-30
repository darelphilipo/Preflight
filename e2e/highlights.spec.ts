import { expect, test, type Page } from "@playwright/test";
import { mockCatalog, packAndOpenMagazine, waitForBoardingCard } from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  readTable,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";

/**
 * T6b-a — keeping a passage from the cabin reader.
 *
 * Runs on BOTH viewports (`mobile` 390x844 and `desktop` 1280x800) against the
 * production build. The service worker is blocked so `page.route` can serve the
 * mocked catalog, while IndexedDB and Cache Storage stay real.
 *
 * Selection is driven through the real Selection API plus the `pointerup` the
 * reader listens for, because Playwright's drag helper cannot reproduce a
 * long-press text selection reliably. The shared fixture body is a 600-word
 * paragraph, so the first 48 characters are deterministic: `word word …`.
 */

test.use({ serviceWorkers: "block" });

type HighlightRow = {
  id?: number;
  articleId: string;
  text: string;
  note?: string;
  createdAt: number;
};

async function openCoverStory(page: Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
  await page.getByTestId("open-cover-story").click();
  await expect(page.getByTestId("article-reader")).toBeVisible();
  await expect(page.getByTestId("reader-body")).toBeVisible();
}

/** Select `characters` chars of the first body paragraph and return the text. */
async function selectPassage(page: Page, characters: number): Promise<string> {
  return page.getByTestId("reader-body").evaluate((body, length) => {
    const paragraph = body.querySelector("p");
    const node = paragraph?.firstChild;
    if (!paragraph || !node) throw new Error("the fixture body has no first paragraph");

    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, Math.min(length as number, node.textContent?.length ?? 0));

    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    body.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    return selection?.toString() ?? "";
  }, characters);
}

test.describe("reader highlights", () => {
  test("keeps a selected passage with a note, entirely offline", async ({ page }) => {
    const errors = watchForErrors(page);

    await openCoverStory(page);

    const selected = await selectPassage(page, 48);
    expect(selected.trim().length).toBeGreaterThan(20);

    // The pill only appears for a real selection inside the story body.
    await expect(page.getByTestId("highlight-pill")).toBeVisible();
    await page.getByTestId("highlight-pill").click();
    await expect(page.getByTestId("highlight-composer")).toBeVisible();
    await expect(page.getByTestId("highlight-preview")).toContainText("word word");

    await page.getByTestId("highlight-note").fill("Kept for the wing notes.");
    await page.getByTestId("confirm-highlight").click();

    await expect(page.getByTestId("highlight-composer")).toHaveCount(0);
    await expect(page.getByTestId("highlight-pill")).toHaveCount(0);
    await expect(page.getByTestId("reader-toast")).toHaveText("Highlight saved");
    // The reader itself stays open: keeping a passage is not leaving the story.
    await expect(page.getByTestId("article-reader")).toBeVisible();

    await expect
      .poll(async () => ((await readTable<HighlightRow>(page, "highlights")) ?? []).length)
      .toBe(1);

    const [row] = (await readTable<HighlightRow>(page, "highlights")) ?? [];
    expect(row.articleId).toBe("tech-1");
    expect(row.text).toBe(selected.replace(/\s+/g, " ").trim());
    expect(row.note).toBe("Kept for the wing notes.");
    expect(row.createdAt).toBeGreaterThan(0);

    // Analytics records the shape of the moment, never the quoted words.
    const created = await waitForAnalyticsEvent(page, "highlight_created");
    expect(created.props).toMatchObject({
      topicId: "tech",
      textLength: row.text.length,
      hasNote: true,
    });
    expect(JSON.stringify(created.props)).not.toContain(row.text);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("ignores an empty selection and lets the composer be dismissed", async ({ page }) => {
    const errors = watchForErrors(page);

    await openCoverStory(page);

    // A plain tap inside the story is a collapsed selection: nothing to keep.
    await page.getByTestId("reader-body").click({ position: { x: 24, y: 24 } });
    await expect(page.getByTestId("highlight-pill")).toHaveCount(0);

    await selectPassage(page, 40);
    await expect(page.getByTestId("highlight-pill")).toBeVisible();

    // Cancel discards the attempt but keeps the passage ready to retry.
    await page.getByTestId("highlight-pill").click();
    await page.getByTestId("cancel-highlight").click();
    await expect(page.getByTestId("highlight-composer")).toHaveCount(0);
    await expect(page.getByTestId("highlight-pill")).toBeVisible();

    // Escape closes the composer only — never the story behind it.
    await page.getByTestId("highlight-pill").click();
    await expect(page.getByTestId("highlight-composer")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("highlight-composer")).toHaveCount(0);
    await expect(page.getByTestId("article-reader")).toBeVisible();

    // Nothing was written to the device.
    const rows = (await readTable<HighlightRow>(page, "highlights")) ?? [];
    expect(rows).toHaveLength(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

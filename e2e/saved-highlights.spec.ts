import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import {
  expandMoreOptions,
  mockCatalog,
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
 * T6b-b — the kept passages list, one-tap delete and the Markdown export.
 *
 * Runs on BOTH viewports (`mobile` 390x844 and `desktop` 1280x800) against the
 * production build. The service worker is blocked so `page.route` can serve the
 * mocked catalog, while IndexedDB, Cache Storage and the real clipboard stay in
 * the loop.
 *
 * The shared fixture body is a 600-word paragraph beginning `word word …`, so a
 * selection of the first 48 characters is deterministic. The cover story is
 * `tech story 1` from Ars Technica, and its link points at `example.com`.
 */

test.use({
  serviceWorkers: "block",
  // Chromium requires an explicit grant before `navigator.clipboard.readText()`.
  permissions: ["clipboard-read", "clipboard-write"],
});

type HighlightRow = {
  id?: number;
  articleId: string;
  text: string;
  note?: string;
  createdAt: number;
};

async function openPackedEdition(page: Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
}

async function openSavedTab(page: Page): Promise<void> {
  await primaryNav(page).getByRole("button", { name: "Saved" }).click();
  await expect(page.getByTestId("reading-stats")).toBeVisible();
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

/** Keep the opening passage of the story currently open in the reader. */
async function keepPassage(page: Page, note: string): Promise<string> {
  const selected = await selectPassage(page, 48);
  expect(selected.trim().length).toBeGreaterThan(20);

  await expect(page.getByTestId("highlight-pill")).toBeVisible();
  await page.getByTestId("highlight-pill").click();
  await expect(page.getByTestId("highlight-composer")).toBeVisible();
  await page.getByTestId("highlight-note").fill(note);
  await page.getByTestId("confirm-highlight").click();
  await expect(page.getByTestId("highlight-composer")).toHaveCount(0);
  await expect(page.getByTestId("reader-toast")).toHaveText("Highlight saved");

  return selected.replace(/\s+/g, " ").trim();
}

test.describe("saved highlights & markdown export", () => {
  test("lists kept passages with their story and forgets one on tap", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    const quote = await keepPassage(page, "Kept for the wing notes.");

    // No scroll happened, so the bar is still on screen.
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    await openSavedTab(page);

    const [row] = (await readTable<HighlightRow>(page, "highlights")) ?? [];
    expect(row).toBeTruthy();

    const saved = page.getByTestId(`saved-highlight-${row.id}`);
    await expect(saved).toBeVisible();
    await expect(saved).toContainText(quote);
    await expect(saved).toContainText("Kept for the wing notes.");
    await expect(saved).toContainText("From tech story 1 · Ars Technica");

    // The count in the library header comes from the same rows the list renders.
    const opened = await waitForAnalyticsEvent(page, "saved_opened");
    expect(opened.props).toMatchObject({ bookmarks: 0, highlights: 1, links: 0 });

    // Delete is immediate: the row disappears and the empty state explains why.
    await page.getByTestId(`remove-highlight-${row.id}`).click();
    await expect(page.getByTestId(`saved-highlight-${row.id}`)).toHaveCount(0);
    await expect(page.getByTestId("saved-highlights-empty")).toContainText(
      "Select a sentence while reading"
    );

    const removed = await waitForAnalyticsEvent(page, "highlight_removed");
    expect(removed.props).toMatchObject({ topicId: "tech" });

    // The quoted words never appear in any analytics event.
    const events = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
    expect(JSON.stringify(events.map((event) => event.props))).not.toContain(quote);

    await expect
      .poll(async () => ((await readTable<HighlightRow>(page, "highlights")) ?? []).length)
      .toBe(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("exports bookmarks, passages and landing links as one Markdown file", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // Pack on Wi-Fi, then fly, so a tapped link lands in Read after landing.
    await page.getByRole("button", { name: "Pack for flight" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("Flight ready", {
      timeout: 20_000,
    });
    // T15a-b: the simulator is one quiet row behind the technical disclosure.
    await expandMoreOptions(page);
    await page.getByRole("switch", { name: "Simulate offline" }).click();
    await expect(page.getByTestId("offline-banner")).toBeVisible();
    await page.getByTestId("open-edition").click();
    await expect(page.getByTestId("cover-story")).toBeVisible();

    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();

    await page.getByTestId("reader-bookmark").click();
    await expect(page.getByTestId("reader-bookmark")).toHaveAttribute("aria-pressed", "true");

    const quote = await keepPassage(page, "Exported from row 12.");

    await page.getByTestId("reader-body").getByRole("link", { name: "Read the full report" }).click();
    await expect(page.getByTestId("reader-toast")).toHaveText("Saved to Read After Landing");

    // Tapping the link scrolls the column and hides the bar: scroll back first.
    await page.getByTestId("reader-scroll").evaluate((element) => {
      element.scrollTop = 0;
      element.dispatchEvent(new Event("scroll"));
    });
    await expect(page.getByTestId("reader-back")).toBeInViewport();
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    await openSavedTab(page);

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId("export-markdown").click(),
    ]);
    const filePath = await download.path();
    expect(filePath, "the browser must hand over a real file").toBeTruthy();
    const markdown = await readFile(String(filePath), "utf8");

    // One document carries all three kinds of kept material.
    expect(markdown).toContain("## Bookmarked stories (1)");
    expect(markdown).toContain("tech story 1");
    expect(markdown).toContain("Ars Technica");
    expect(markdown).toContain("## Kept passages (1)");
    expect(markdown).toContain(`> ${quote}`);
    expect(markdown).toContain("**Note:** Exported from row 12.");
    expect(markdown).toContain("_From: tech story 1 — Ars Technica_");
    expect(markdown).toContain("## Read after landing (1)");
    expect(markdown).toContain("Read the full report");
    expect(markdown).toContain("example.com");

    await expect(page.getByTestId("export-status")).toHaveText(
      "Markdown file saved to your downloads."
    );

    const exported = await waitForAnalyticsEvent(page, "highlights_exported");
    expect(exported.props).toMatchObject({
      bookmarks: 1,
      highlights: 1,
      links: 1,
      format: "download",
    });

    // The same document can go to the clipboard for a quick paste.
    await page.getByTestId("copy-markdown").click();
    await expect(page.getByTestId("export-status")).toHaveText("Copied to the clipboard.");

    const clipboard = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboard).toBe(markdown);

    await expect
      .poll(async () => {
        const events = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
        return events.filter((event) => event.name === "highlights_exported").at(-1)?.props
          .format;
      })
      .toBe("clipboard");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

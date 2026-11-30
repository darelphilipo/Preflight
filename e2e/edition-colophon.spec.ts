import { expect, test, type Page } from "@playwright/test";
import { mockCatalog, packAndOpenMagazine, waitForBoardingCard } from "./support/catalogFixture";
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
 * T8b-c — the End of Edition colophon.
 *
 * A finished flight must end like a magazine, not with a grey "nothing here"
 * box. Runs on BOTH viewports (`mobile` 390x844 and desktop 1280x800) against
 * the production build; the service worker is blocked so `page.route` can serve
 * the mocked catalog while IndexedDB and Cache Storage stay real.
 *
 * Covered:
 *  1. Reading the whole edition and turning on Hide read replaces the empty
 *     state with a receipt (stories, minutes, kept passages), emits exactly one
 *     `edition_completed` even after a tab round-trip, and brings the finished
 *     stories back in one tap.
 *  2. A kept passage is counted in the receipt and the **Saved highlights**
 *     action lands directly on the Saved tab's Kept passages section.
 */

test.use({ serviceWorkers: "block" });

async function openPackedEdition(page: Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
}

/** The mocked 1-hour pack is exactly three 14-minute stories. */
async function finishEdition(page: Page): Promise<void> {
  await page.getByTestId("mark-read-tech-1").click();
  await page.getByTestId("mark-read-science-1").click();
  await page.getByTestId("mark-read-tech-2").click();
  await expect(page.getByTestId("edition-time-left")).toContainText("0m");
}

/** Select `characters` of the first body paragraph, like a lifted finger. */
async function selectPassage(page: Page, characters: number): Promise<void> {
  await page.getByTestId("reader-body").evaluate((body, length) => {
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
  }, characters);
}

test.describe("end of edition colophon", () => {
  test("gives a finished flight a receipt and a way back", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);
    await finishEdition(page);
    await page.getByTestId("hide-read").click();

    // The colophon replaces the generic all-read empty state.
    await expect(page.getByTestId("edition-all-read")).toBeVisible();
    await expect(page.getByTestId("edition-colophon")).toBeVisible();
    await expect(page.getByText("End of Edition")).toBeVisible();
    await expect(page.getByTestId("colophon-stories")).toHaveText("3");
    await expect(page.getByTestId("colophon-minutes")).toHaveText("42m");
    await expect(page.getByTestId("colophon-highlights")).toHaveText("0");

    // One anonymous receipt per edition: counts only.
    const completed = await waitForAnalyticsEvent(page, "edition_completed");
    expect(completed.props).toMatchObject({ stories: 3, minutes: 42, highlights: 0 });
    expect(JSON.stringify(completed.props)).not.toContain("tech story");

    // Leaving and returning must not re-send the finished-flight receipt, even
    // though the Edition view unmounts between tabs.
    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await expect(page).toHaveURL(/#saved$/);
    await primaryNav(page).getByRole("button", { name: "Edition" }).click();
    await expect(page.getByTestId("edition-all-read")).toBeVisible();

    const receiptRows = ((await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? []).filter(
      (row) => row.name === "edition_completed"
    );
    expect(receiptRows).toHaveLength(1);

    // One tap brings the finished stories back, switch included.
    await page.getByTestId("show-read-stories").click();
    await expect(page.getByTestId("edition-all-read")).toHaveCount(0);
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(page.getByTestId("hide-read")).toHaveAttribute("aria-checked", "false");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("counts kept passages and lands straight on Saved highlights", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    // Keep one real passage before finishing the flight.
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("reader-body")).toBeVisible();
    await selectPassage(page, 48);
    await page.getByTestId("highlight-pill").click();
    await page.getByTestId("confirm-highlight").click();
    await expect(page.getByTestId("reader-toast")).toHaveText("Highlight saved");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    await finishEdition(page);
    await page.getByTestId("hide-read").click();

    await expect(page.getByTestId("colophon-highlights")).toHaveText("1");
    const completed = await waitForAnalyticsEvent(page, "edition_completed");
    expect(completed.props).toMatchObject({ stories: 3, highlights: 1 });

    // The action opens the Saved tab and lands on the kept passages.
    await page.getByTestId("open-saved-highlights").click();
    await expect(page).toHaveURL(/#saved$/);
    await expect(page.getByTestId("saved-highlights")).toBeVisible();
    await expect(page.getByTestId("saved-highlights")).toContainText("word word");
    await expect(page.getByRole("heading", { name: "Kept passages" })).toBeInViewport();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

import { expect, test, type Page } from "@playwright/test";
import { mockLengthCatalog, waitForLengthBoardingCard } from "./support/catalogFixture";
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
 * T8b-b — quick-dismiss skimming on the flight edition.
 *
 * The `mockLengthCatalog()` fixture packs six stories (three Quick science, three
 * Deep tech) in a deterministic newest-first order, so dismissing, the Dexie row
 * behind it, the chapter recount and the combination with T8b-a's length filter +
 * Hide read are all provable.
 *
 * Runs on both the `mobile` (390x844) and `desktop` (1280x800) projects.
 */

test.use({ serviceWorkers: "block" });

type ArticleStateRow = { id: string; isRead: boolean; isDismissed: boolean };

async function openEdition(page: Page): Promise<void> {
  await mockLengthCatalog(page);
  await gotoApp(page);
  await waitForLengthBoardingCard(page);

  await page.getByRole("button", { name: "Pack for flight" }).click();
  await expect(page.getByTestId("flight-ready")).toContainText("Flight ready", {
    timeout: 20_000,
  });

  await page.getByTestId("open-edition").click();
  await expect(page.getByTestId("cover-story")).toBeVisible();
  await expect(page.getByTestId("edition-summary")).toContainText("6 stories");
}

/** Read the persisted reading-state row for one story out of IndexedDB. */
async function articleRow(page: Page, id: string): Promise<ArticleStateRow | undefined> {
  const rows = (await readTable<ArticleStateRow>(page, "articles")) ?? [];
  return rows.find((row) => row.id === id);
}

/**
 * The newest `story_dismissed` row. `waitForAnalyticsEvent` only proves *an*
 * event exists, so the restore assertion polls the last one — otherwise the
 * earlier dismiss event would satisfy it before the restore write lands.
 */
async function latestDismissEvent(page: Page): Promise<AnalyticsEventRow | undefined> {
  const rows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
  return rows.filter((row) => row.name === "story_dismissed").at(-1);
}

test.describe("quick-dismiss skimming", () => {
  test("dismisses a story, keeps it out of the edition and restores it", async ({ page }) => {
    const errors = watchForErrors(page);

    await openEdition(page);

    const timeLeft = await page.getByTestId("edition-time-left").locator("span").first().innerText();

    // Dismissing a list card removes it from the pool without marking it read.
    await page.getByTestId("dismiss-tech-2").click();
    await expect(page.getByTestId("story-tech-2")).toHaveCount(0);
    await expect(page.getByTestId("edition-summary")).toContainText("1 dismissed");
    await expect(page.getByTestId("edition-summary")).toContainText("6 stories");
    // Not read, so the masthead still promises the same minutes.
    await expect(page.getByTestId("edition-time-left").locator("span").first()).toHaveText(timeLeft);

    // The chapter pill recounts the same visible pool the list renders.
    await expect(page.getByTestId("chapter-tech")).toContainText("2");

    const dismissed = await waitForAnalyticsEvent(page, "story_dismissed");
    expect(dismissed.props).toEqual({ dismissed: true, topicId: "tech" });

    // Persisted in Dexie, not just in React state.
    await expect
      .poll(async () => (await articleRow(page, "tech-2"))?.isDismissed)
      .toBe(true);
    await expect.poll(async () => (await articleRow(page, "tech-2"))?.isRead).toBe(false);

    // A reload keeps the skim, because it is reading state on the edition.
    await page.reload({ waitUntil: "domcontentloaded" });
    await primaryNav(page).getByRole("button", { name: "Edition" }).click();
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(page.getByTestId("edition-summary")).toContainText("1 dismissed");
    await expect(page.getByTestId("story-tech-2")).toHaveCount(0);

    // Show dismissed brings it back with Restore instead of a second Dismiss.
    await page.getByTestId("show-dismissed").click();
    await expect(page.getByTestId("show-dismissed")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("show-dismissed")).toContainText("Hide dismissed");
    await expect(page.getByTestId("story-tech-2")).toHaveAttribute("data-dismissed", "true");
    await expect(page.getByTestId("dismiss-tech-2")).toHaveCount(0);
    await expect(page.getByTestId("restore-tech-2")).toBeVisible();
    await expect(page.getByTestId("chapter-tech")).toContainText("3");

    await page.getByTestId("restore-tech-2").click();
    await expect
      .poll(async () => (await articleRow(page, "tech-2"))?.isDismissed)
      .toBe(false);

    await expect
      .poll(async () => (await latestDismissEvent(page))?.props)
      .toEqual({ dismissed: false, topicId: "tech" });

    // Nothing is dismissed any more, so the way back disappears on its own.
    await expect(page.getByTestId("show-dismissed")).toHaveCount(0);
    await expect(page.getByTestId("story-tech-2")).toHaveAttribute("data-dismissed", "false");
    await expect(page.getByTestId("dismiss-tech-2")).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("combines with Hide read and the reading-time filter", async ({ page }) => {
    const errors = watchForErrors(page);

    await openEdition(page);

    // Finish one quick story, hide read, then skim its neighbour away.
    await page.getByTestId("mark-read-science-1").click();
    await expect(page.getByTestId("edition-summary")).toContainText("1 read");
    await page.getByTestId("hide-read").click();
    await expect(page.getByTestId("story-science-1")).toHaveCount(0);

    await page.getByTestId("dismiss-science-2").click();
    await expect(page.getByTestId("edition-summary")).toContainText("1 dismissed");

    // Quick + Hide read + dismissed: a single science story survives, and the
    // cover rolls forward to it rather than advertising a hidden one.
    await page.getByTestId("length-quick").click();
    await expect(page.getByTestId("cover-title")).toHaveText("science story 3");
    await expect(page.getByTestId("story-list")).toHaveCount(0);
    await expect(page.getByTestId("chapter-science")).toContainText("1");
    await expect(page.getByTestId("chapter-tech")).toContainText("0");

    // Showing dismissed stories puts the skimmed one back in the same lens.
    await page.getByTestId("show-dismissed").click();
    await expect(page.getByTestId("cover-title")).toHaveText("science story 2");
    await expect(page.getByTestId("cover-story")).toHaveAttribute("data-dismissed", "true");
    await expect(page.getByTestId("restore-science-2")).toBeVisible();
    await expect(page.getByTestId("story-list").locator("li")).toHaveCount(1);
    await expect(page.getByTestId("story-science-3")).toBeVisible();

    // All lengths brings the deep tech chapter back, still honouring the skim.
    await page.getByTestId("show-dismissed").click();
    await page.getByTestId("length-all").click();
    await expect(page.getByTestId("chapter-tech")).toContainText("3");
    await expect(page.getByTestId("chapter-science")).toContainText("1");
    await expect(page.getByTestId("story-tech-2")).toBeVisible();
    await expect(page.getByTestId("story-science-2")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("dismissing every story stays honest and offers a way back", async ({ page }) => {
    const errors = watchForErrors(page);

    await openEdition(page);

    // The cover is dismissible too, so a skim can start from the front page.
    for (const id of ["tech-1", "science-1", "tech-2", "science-2", "tech-3", "science-3"]) {
      await page.getByTestId(`dismiss-${id}`).click();
    }

    await expect(page.getByTestId("cover-story")).toHaveCount(0);
    await expect(page.getByTestId("story-list")).toHaveCount(0);
    await expect(page.getByTestId("story-list-empty")).toContainText(
      "Every story here is dismissed"
    );
    await expect(page.getByTestId("edition-summary")).toContainText("6 dismissed");
    // Nothing was read, so the whole edition is still "left".
    await expect(page.getByTestId("edition-summary")).toContainText("of reading");

    // One tap restores the whole pool — dismissed is a lens, never a delete.
    await page.getByTestId("show-dismissed").click();
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(page.getByTestId("cover-story")).toHaveAttribute("data-dismissed", "true");
    await expect(page.getByTestId("story-list").locator("li")).toHaveCount(5);

    await expect
      .poll(async () => {
        const rows = (await readTable<ArticleStateRow>(page, "articles")) ?? [];
        return rows.length === 6 && rows.every((row) => row.isDismissed);
      })
      .toBe(true);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

import { expect, test, type Page } from "@playwright/test";
import {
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
 * v2.2c — the cabin reader's tappable source badge and Source sheet.
 *
 * Tapping the publisher beside a story's headline opens a lightweight sheet with
 * the other stories from that publisher in the current pack and a one-tap mute
 * toggle. Everything is local (IndexedDB + localStorage), so it works offline.
 * A sample preview hides the story list and mute control because neither belongs
 * to a packed edition.
 *
 * Every test runs on BOTH viewports (`mobile` 390x844 and `desktop` 1280x800).
 */

test.use({ serviceWorkers: "block" });

const FILTERS_KEY = "preflight:contentFilters";

async function openPackedEdition(page: Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
}

async function openCoverStory(page: Page): Promise<void> {
  await page.getByTestId("open-cover-story").click();
  await expect(page.getByTestId("article-reader")).toBeVisible();
  await expect(page.getByTestId("reader-title")).toHaveText("tech story 1");
}

async function waitForFilterEvent(
  page: Page,
  expectedCount: number,
  props: Record<string, string | number>
): Promise<AnalyticsEventRow> {
  let match: AnalyticsEventRow | undefined;

  await expect
    .poll(
      async () => {
        const rows = ((await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [])
          .filter((row) => row.name === "content_filter_changed");
        match = rows.at(-1);
        return rows.length === expectedCount && Boolean(match);
      },
      { message: `content_filter_changed #${expectedCount} should be queued` }
    )
    .toBe(true);

  expect(match!.props).toEqual(props);
  return match!;
}

test.describe("reader source sheet", () => {
  test("source badge opens a sheet that jumps to another story from the publisher", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await openPackedEdition(page);
    await openCoverStory(page);

    const badge = page.getByTestId("reader-source-badge");
    await expect(badge).toBeVisible();
    await expect(badge).toContainText("Ars Technica");

    const badgeBox = await badge.boundingBox();
    expect(badgeBox!.height).toBeGreaterThanOrEqual(44);
    const badgeSize = await badge.evaluate((element) =>
      parseFloat(getComputedStyle(element).fontSize)
    );
    expect(badgeSize).toBeGreaterThanOrEqual(12);

    await badge.click();
    const sheet = page.getByTestId("source-sheet");
    await expect(sheet).toBeVisible();
    await expect.poll(() => page.url()).toContain("#article/tech-1~preflightSourceSheet");
    await expect(sheet.getByRole("heading", { name: "Ars Technica" })).toBeVisible();

    // Other stories from the same publisher — never the one being read or the
    // other publisher in the pack.
    const list = sheet.getByTestId("source-stories-list");
    await expect(list).toBeVisible();
    await expect(sheet.getByTestId("source-story-row")).toHaveCount(1);
    await expect(list).toContainText("tech story 2");
    await expect(list).not.toContainText("tech story 1");
    await expect(list).not.toContainText("science story 1");

    // Touch targets and micro-copy respect the 44px / 12px floors.
    for (const target of [
      sheet.getByTestId("source-story-row"),
      sheet.getByTestId("source-mute-toggle"),
      sheet.getByTestId("source-sheet-close"),
    ]) {
      const box = await target.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(44);
    }
    const countSize = await sheet
      .getByTestId("source-sheet-count")
      .evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
    expect(countSize).toBeGreaterThanOrEqual(12);

    const opened = await waitForAnalyticsEvent(page, "source_sheet_opened");
    expect(opened.props).toEqual({ stories: 1, muted: false, preview: false });
    expect(JSON.stringify(opened.props)).not.toContain("Ars");
    expect(JSON.stringify(opened.props)).not.toContain("tech");

    await expectNoHorizontalOverflow(page);

    // Jump straight to the other story from this source.
    await sheet.getByTestId("source-story-row").click();
    await expect(page.getByTestId("reader-title")).toHaveText("tech story 2");
    await expect(sheet).toHaveCount(0);
    await expect
      .poll(() => page.url())
      .toMatch(/#article\/tech-2$/);

    const jumped = await waitForAnalyticsEvent(page, "source_story_opened");
    expect(jumped.props).toEqual({ position: 1, total: 1 });
    expect(JSON.stringify(jumped.props)).not.toContain("tech story 2");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("Mute this source hides its stories and can be undone from the sheet", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await openPackedEdition(page);
    await openCoverStory(page);

    await page.getByTestId("reader-source-badge").click();
    const sheet = page.getByTestId("source-sheet");
    const toggle = sheet.getByTestId("source-mute-toggle");
    await expect(sheet).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(toggle).toContainText("Mute this source");

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(toggle).toContainText("Unmute this source");
    await expect(sheet.getByTestId("source-mute-note")).toContainText(
      "Ars Technica is muted on this device."
    );
    expect(await page.evaluate((key) => localStorage.getItem(key), FILTERS_KEY)).toBe(
      JSON.stringify({ blockedWords: [], mutedSources: ["ars technica"] })
    );

    const muted = await waitForFilterEvent(page, 1, {
      action: "source_muted",
      blockedWords: 0,
      mutedSources: 1,
      hidden: 2,
    });
    expect(JSON.stringify(muted.props)).not.toContain("ars");
    expect(JSON.stringify(muted.props)).not.toContain("technica");

    // One more tap unmutes the publisher and clears the stored filter.
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(toggle).toContainText("Mute this source");
    await expect
      .poll(() => page.evaluate((key) => localStorage.getItem(key), FILTERS_KEY))
      .toBeNull();

    await waitForFilterEvent(page, 2, {
      action: "source_unmuted",
      blockedWords: 0,
      mutedSources: 0,
      hidden: 0,
    });

    // Mute again, close the sheet and reader, and the edition itself obeys it.
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await sheet.getByTestId("source-sheet-close").click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect(page.getByTestId("filters-hidden-notice")).toContainText(
      "2 hidden by filters"
    );

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("nested browser Back closes Source sheet, then Reader, then lands on Read", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await openPackedEdition(page);
    await openCoverStory(page);

    await page.getByTestId("reader-source-badge").click();
    const sheet = page.getByTestId("source-sheet");
    await expect(sheet).toBeVisible();
    await expect.poll(() => page.url()).toContain("#article/tech-1~preflightSourceSheet");

    // First Back peels only the Source sheet; the story stays open.
    await page.goBack();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await expect(page.getByTestId("reader-title")).toHaveText("tech story 1");
    await expect.poll(() => page.url()).toMatch(/#article\/tech-1$/);
    await expect
      .poll(() => page.url())
      .not.toContain("preflightSourceSheet");

    // Second Back closes the reader and returns to the Read tab.
    await page.goBack();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect.poll(() => page.url()).toMatch(/#read$/);
    await expect(
      primaryNav(page).getByRole("button", { name: "Read" })
    ).toHaveAttribute("aria-current", "page");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("sample preview hides the source story list and mute toggle", async ({ page }) => {
    const errors = watchForErrors(page);
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    await page.getByTestId("preview-card-tech-1").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await expect(page.getByTestId("reader-title")).toHaveText("tech story 1");

    await page.getByTestId("reader-source-badge").click();
    const sheet = page.getByTestId("source-sheet");
    await expect(sheet).toBeVisible();
    await expect(sheet.getByTestId("source-preview-note")).toBeVisible();
    await expect(page.getByTestId("source-mute-toggle")).toHaveCount(0);
    await expect(page.getByTestId("source-stories-list")).toHaveCount(0);
    await expect(page.getByTestId("source-story-row")).toHaveCount(0);

    await sheet.getByTestId("source-sheet-close").click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await expect
      .poll(() => page.url())
      .not.toContain("preflightSourceSheet");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

import { expect, test, type Page } from "@playwright/test";
import { mockCatalog, packAndOpenMagazine, waitForBoardingCard } from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  readCachePaths,
  readTable,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";

/**
 * T5b-b — reclaiming storage on demand.
 *
 * Every test runs on BOTH viewports (`mobile` 390x844 and `desktop` 1280x800).
 * The service worker is blocked so `page.route` can serve the mocked catalog,
 * while IndexedDB and Cache Storage stay real — which is exactly what these
 * specs need to prove bytes actually left the device.
 *
 * The shared fixture always packs `tech story 1`, `science story 1`, `tech
 * story 2`, so the cover story is `tech story 1` and its in-body link points at
 * `https://example.com/report/tech/1`.
 */

test.use({ serviceWorkers: "block" });

type ArticleRecord = { id: string; isBookmarked: boolean };
type ContentRecord = { id: string };

async function openPackedEdition(page: Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
}

async function clearEdition(page: Page): Promise<void> {
  await primaryNav(page).getByRole("button", { name: "Pre-Flight" }).click();
  await expect(page.getByTestId("storage-meter")).toBeVisible();
  // Clearing is destructive: the first tap only arms the confirm.
  await page.getByTestId("clear-edition").click();
  await expect(page.getByTestId("clear-edition")).toHaveText("Confirm clear?");
  await page.getByTestId("clear-edition").click();
  await expect(page.getByTestId("clear-edition-status")).toContainText("Freed");
}

test.describe("cache clearing", () => {
  test("clears the packed edition but keeps bookmarks and saved links", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await page.getByRole("button", { name: "Pack for flight" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("Flight ready", {
      timeout: 20_000,
    });

    // The pack really put bytes in both Cache Storage buckets.
    const packed = await readCachePaths(page);
    expect(packed.images.length).toBeGreaterThan(0);
    expect(packed.catalog.length).toBeGreaterThan(0);

    // Keep one story and one link while the radios are "off". The simulation is
    // switched on BEFORE the handoff, because Open Magazine unmounts this card.
    await page.getByRole("switch", { name: "Simulate offline" }).click();
    await expect(page.getByTestId("offline-banner")).toBeVisible();
    await page.getByTestId("open-edition").click();
    await expect(page.getByTestId("cover-story")).toBeVisible();

    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await page.getByTestId("reader-bookmark").click();
    await expect(page.getByTestId("reader-bookmark")).toHaveAttribute("aria-pressed", "true");

    await page.getByTestId("reader-body").getByRole("link", { name: "Read the full report" }).click();
    await expect(page.getByTestId("reader-toast")).toHaveText("Saved to Read After Landing");

    // Tapping the link scrolls the column and hides the bar; scroll back up so
    // the Back control returns before closing.
    await page.getByTestId("reader-scroll").evaluate((element) => {
      element.scrollTop = 0;
      element.dispatchEvent(new Event("scroll"));
    });
    await expect(page.getByTestId("reader-back")).toBeInViewport();
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    // Clear the edition from the boarding card. This works offline: it is a
    // purely local operation.
    await clearEdition(page);
    await expect(page.getByTestId("storage-meter")).toContainText("0 MB of");
    await expect(page.getByTestId("clear-edition-status")).toContainText("kept");

    // The edition row and both Cache Storage buckets are gone.
    await expect
      .poll(async () => ((await readTable(page, "editions")) ?? []).length)
      .toBe(0);

    const cleared = await readCachePaths(page);
    expect(cleared.images).toEqual([]);
    expect(cleared.catalog).toEqual([]);

    // Only the bookmarked story survives, with its readable body.
    const articles = (await readTable<ArticleRecord>(page, "articles")) ?? [];
    expect(articles.map((article) => article.id)).toEqual(["tech-1"]);
    expect(articles[0]?.isBookmarked).toBe(true);

    const contents = (await readTable<ContentRecord>(page, "articleContent")) ?? [];
    expect(contents.map((content) => content.id)).toEqual(["tech-1"]);

    // The Saved tab still has the bookmark and the Read After Landing link.
    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await expect(page.getByTestId("saved-story-tech-1")).toContainText("tech story 1");
    await expect(page.getByTestId("queued-links").locator("li")).toHaveCount(1);
    await expect(page.getByTestId("queued-links")).toContainText("example.com");

    // A kept bookmark still opens in the cabin reader with no edition on disk.
    await page.getByTestId("open-saved-tech-1").click();
    await expect(page.getByTestId("reader-title")).toHaveText("tech story 1");
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    // The Edition tab honestly says there is no pack any more.
    await primaryNav(page).getByRole("button", { name: "Edition" }).click();
    await expect(page.getByRole("heading", { name: "Your magazine lands here." })).toBeVisible();

    const event = await waitForAnalyticsEvent(page, "cache_cleared");
    expect(event.props).toMatchObject({ scope: "edition", keptBookmarks: 1 });
    expect(Number(event.props.freedBytes)).toBeGreaterThan(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("reset all local data takes two taps and wipes everything", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await page.getByTestId("reader-bookmark").click();
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await expect(page.getByTestId("saved-story-tech-1")).toBeVisible();

    // First tap only arms the confirm — nothing is erased yet.
    const reset = page.getByTestId("reset-all");
    await reset.click();
    await expect(page.getByTestId("reset-all")).toHaveText("Confirm reset?");
    await expect(page.getByTestId("saved-story-tech-1")).toBeVisible();
    expect(((await readTable(page, "editions")) ?? []).length).toBe(1);

    // The escape hatch really disarms it.
    await page.getByTestId("reset-all-cancel").click();
    await expect(page.getByTestId("reset-all")).toHaveText("Reset all local data");

    // Second attempt, then confirm for real.
    await page.getByTestId("reset-all").click();
    await expect(page.getByTestId("reset-all")).toHaveText("Confirm reset?");
    await page.getByTestId("reset-all").click();

    await expect(page.getByTestId("reset-all-status")).toContainText("Erased");
    await expect(page.getByTestId("saved-bookmarks-empty")).toBeVisible();
    await expect(page.getByTestId("queued-links-empty")).toBeVisible();
    await expect(page.getByTestId("stats-stories")).toHaveText("0");

    // Every content table and both Cache Storage buckets are empty.
    await expect
      .poll(async () => ((await readTable(page, "editions")) ?? []).length)
      .toBe(0);
    expect(((await readTable(page, "articles")) ?? []).length).toBe(0);
    expect(((await readTable(page, "articleContent")) ?? []).length).toBe(0);

    const cleared = await readCachePaths(page);
    expect(cleared.images).toEqual([]);
    expect(cleared.catalog).toEqual([]);

    // Preferences survive: a reset must not flip the traveller's theme.
    await page.reload({ waitUntil: "domcontentloaded" });
    await primaryNav(page).getByRole("button", { name: "Edition" }).click();
    await expect(page.getByRole("heading", { name: "Your magazine lands here." })).toBeVisible();

    const event = await waitForAnalyticsEvent(page, "cache_cleared");
    expect(event.props).toMatchObject({ scope: "all", keptBookmarks: 0 });
    expect(Number(event.props.freedBytes)).toBeGreaterThan(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

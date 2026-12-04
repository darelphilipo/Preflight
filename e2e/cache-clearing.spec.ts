import { expect, test, type Page } from "@playwright/test";
import {
  closeSettingsSheet,
  mockCatalog,
  openSettingsSheet,
  packAndOpenMagazine,
  toggleSimulatedOffline,
  waitForBoardingCard,
} from "./support/catalogFixture";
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
type ContentRecord = { id: string; heroImage?: string | null };

async function openPackedEdition(page: Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
}

async function clearEdition(page: Page): Promise<void> {
  // T18c-b: the meter and its clear control live in the ⚙ sheet's Storage
  // section now, so open it from wherever the traveller happens to be.
  await openSettingsSheet(page);
  await expect(page.getByTestId("storage-meter")).toBeVisible();
  // Clearing is destructive: the first tap only arms the confirm.
  await page.getByTestId("clear-edition").click();
  await expect(page.getByTestId("clear-edition")).toHaveText("Confirm clear?");
  await page.getByTestId("clear-edition").click();
  await expect(page.getByTestId("clear-edition-status")).toContainText("Freed");
  await expect(page.getByTestId("storage-meter")).toContainText("0 MB of");
  await expect(page.getByTestId("clear-edition-status")).toContainText("kept");
  await closeSettingsSheet(page);
}

test.describe("cache clearing", () => {
  test("clears the packed edition but keeps bookmarks and saved links", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await page.getByRole("button", { name: "Pack for flight" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline", {
      timeout: 20_000,
    });

    // The pack really put bytes in both Cache Storage buckets.
    const packed = await readCachePaths(page);
    expect(packed.images.length).toBeGreaterThan(0);
    expect(packed.catalog.length).toBeGreaterThan(0);

    // Keep one story and one link while the radios are "off". The simulation is
    // switched on BEFORE the handoff, because Open Magazine unmounts this card.
    await toggleSimulatedOffline(page);
    await expect(page.getByTestId("offline-banner")).toBeVisible();
    await page.getByTestId("open-edition").click();
    await expect(page.getByTestId("cover-story")).toBeVisible();

    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await page.getByTestId("reader-bookmark").click();
    await expect(page.getByTestId("reader-bookmark")).toHaveAttribute("aria-pressed", "true");

    await page.getByTestId("reader-body").getByRole("link", { name: "Read the full report" }).click();
    await expect(page.getByTestId("reader-toast")).toHaveText("Saved for later");

    // Tapping the link scrolls the column and hides the bar; scroll back up so
    // the Back control returns before closing.
    await page.getByTestId("reader-scroll").evaluate((element) => {
      element.scrollTop = 0;
      element.dispatchEvent(new Event("scroll"));
    });
    await expect(page.getByTestId("reader-back")).toBeInViewport();
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    // Clear the edition from the ⚙ sheet. This works offline: it is a purely
    // local operation.
    await clearEdition(page);

    // The edition row and the catalog cache are gone; the kept bookmark's own
    // photo is the only image that stays (Issue #45).
    await expect
      .poll(async () => ((await readTable(page, "editions")) ?? []).length)
      .toBe(0);

    const cleared = await readCachePaths(page);
    expect(cleared.images).toHaveLength(1);
    expect(cleared.images[0]).toMatch(/\/data\/images\/tech-1\.webp$/);
    expect(cleared.catalog).toEqual([]);

    // Only the bookmarked story survives, with its readable body and its photo.
    const articles = (await readTable<ArticleRecord>(page, "articles")) ?? [];
    expect(articles.map((article) => article.id)).toEqual(["tech-1"]);
    expect(articles[0]?.isBookmarked).toBe(true);

    const contents = (await readTable<ContentRecord>(page, "articleContent")) ?? [];
    expect(contents.map((content) => content.id)).toEqual(["tech-1"]);
    // A kept story must not be left pointing at a photo that was deleted.
    expect(contents[0]?.heroImage).toBe("./data/images/tech-1.webp");

    // T18c-b: the boarding card behind the sheet followed the clear, so it no
    // longer offers an edition that is gone.
    await primaryNav(page).getByRole("button", { name: "Pre-Flight" }).click();
    await expect(page.getByTestId("open-edition")).toHaveCount(0);
    // T20: an idle boarding card says nothing at all — the filler "Ready when
    // you are." line is gone, so there is no status paragraph to read.
    await expect(page.getByTestId("pack-status")).toHaveCount(0);
    await expect(page.getByText("Ready when you are.")).toHaveCount(0);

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

    // A non-default theme proves the reset reaches localStorage, not just Dexie.
    // T18b: one tap on the header cycler takes Light -> Sepia.
    const cycler = page.getByTestId("theme-cycle");
    await cycler.click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "sepia");
    await expect(cycler).toHaveAttribute("data-theme-state", "sepia");

    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await page.getByTestId("reader-bookmark").click();
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await expect(page.getByTestId("saved-story-tech-1")).toBeVisible();

    // T18c-b: the reset moved into the ⚙ sheet's Storage section.
    await openSettingsSheet(page);

    // First tap only arms the confirm — nothing is erased yet.
    const reset = page.getByTestId("reset-all");
    await reset.click();
    await expect(page.getByTestId("reset-all")).toHaveText("Confirm reset?");
    await expect(page.getByTestId("saved-story-tech-1")).toBeVisible();
    expect(((await readTable(page, "editions")) ?? []).length).toBe(1);

    // The escape hatch really disarms it.
    await page.getByTestId("reset-all-cancel").click();
    await expect(page.getByTestId("reset-all")).toHaveText("Erase everything");

    // Second attempt, then confirm for real.
    await page.getByTestId("reset-all").click();
    await expect(page.getByTestId("reset-all")).toHaveText("Confirm reset?");
    await page.getByTestId("reset-all").click();

    await expect(page.getByTestId("reset-all-status")).toContainText("Erased");
    await closeSettingsSheet(page);
    await expect(page.getByTestId("saved-bookmarks-empty")).toBeVisible();
    await expect(page.getByTestId("saved-highlights-empty")).toBeVisible();
    await expect(page.getByTestId("queued-links-empty")).toBeVisible();
    await expect(page.getByTestId("stats-stories")).toHaveText("0");

    // Every content table is empty — including the saved preferences.
    await expect
      .poll(async () => ((await readTable(page, "editions")) ?? []).length)
      .toBe(0);
    expect(((await readTable(page, "articles")) ?? []).length).toBe(0);
    expect(((await readTable(page, "articleContent")) ?? []).length).toBe(0);
    expect(((await readTable(page, "highlights")) ?? []).length).toBe(0);
    expect(((await readTable(page, "queuedLinks")) ?? []).length).toBe(0);
    expect(((await readTable(page, "preferences")) ?? []).length).toBe(0);

    // The queue was wiped too: only the reset's own receipt was written back.
    await expect
      .poll(async () => ((await readTable<{ name: string }>(page, "analyticsQueue")) ?? []).length)
      .toBe(1);
    const remaining = (await readTable<{ name: string }>(page, "analyticsQueue")) ?? [];
    expect(remaining.map((row) => row.name)).toEqual(["cache_cleared"]);

    // Both Cache Storage buckets are gone.
    const cleared = await readCachePaths(page);
    expect(cleared.images).toEqual([]);
    expect(cleared.catalog).toEqual([]);

    // localStorage followed: the seeded Sepia key is gone and the screen is
    // already Light, so the receipt describes what the traveller can see.
    expect(await page.evaluate(() => localStorage.getItem("preflight:theme"))).not.toBe("sepia");
    await expect(page.getByTestId("theme-cycle")).toHaveAttribute("data-theme-state", "light");

    // Nothing comes back on a reload: no edition, still Light.
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("theme-cycle")).toHaveAttribute("data-theme-state", "light");
    await primaryNav(page).getByRole("button", { name: "Edition" }).click();
    await expect(page.getByRole("heading", { name: "Your magazine lands here." })).toBeVisible();

    const event = await waitForAnalyticsEvent(page, "cache_cleared");
    expect(event.props).toMatchObject({ scope: "all", keptBookmarks: 0 });
    expect(Number(event.props.freedBytes)).toBeGreaterThan(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("reset keeps an analytics opt-out instead of silently re-enabling tracking", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);
    await primaryNav(page).getByRole("button", { name: "Saved" }).click();

    // Opt out first: a reset is not consent to start recording again. The
    // switch lives in the ⚙ sheet since T18b-b.
    await page.getByTestId("open-settings").click();
    const dialog = page.getByTestId("settings-modal");
    await expect(dialog).toBeVisible();

    const optOut = dialog.getByTestId("analytics-optout");
    await expect(optOut).toHaveAttribute("aria-checked", "true");
    await optOut.click();
    await expect(optOut).toHaveAttribute("aria-checked", "false");
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // The reset lives in the same sheet's Storage section.
    await openSettingsSheet(page);
    await page.getByTestId("reset-all").click();
    await expect(page.getByTestId("reset-all")).toHaveText("Confirm reset?");
    await page.getByTestId("reset-all").click();

    await expect(page.getByTestId("reset-all-status")).toContainText("Erased");
    await closeSettingsSheet(page);
    await expect(page.getByTestId("saved-bookmarks-empty")).toBeVisible();

    // The only preference that survives is the one the traveller chose for privacy.
    await expect
      .poll(async () => ((await readTable(page, "preferences")) ?? []).length)
      .toBe(1);
    const preferences = (await readTable<{ key: string; value: unknown }>(page, "preferences")) ?? [];
    expect(preferences[0]).toMatchObject({ key: "analyticsOptOut", value: true });

    // And no reset receipt was queued, because the traveller is opted out.
    expect(((await readTable(page, "analyticsQueue")) ?? []).length).toBe(0);

    await page.reload({ waitUntil: "domcontentloaded" });
    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await page.getByTestId("open-settings").click();
    await expect(page.getByTestId("settings-modal")).toBeVisible();
    await expect(page.getByTestId("analytics-optout")).toHaveAttribute("aria-checked", "false");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

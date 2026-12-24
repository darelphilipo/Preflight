import { expect, test, type Page } from "@playwright/test";
import {
  CATALOG_TOPICS,
  closeSettingsSheet,
  downloadForFlight,
  mockCatalog,
  openReadyPreflight,
  openSettingsSheet,
  waitForBoardingCard,
} from "./support/catalogFixture";
import { expectNoErrors, gotoApp, primaryNav, watchForErrors } from "./support/harness";

/**
 * What the rest of the app does while a download runs, ends or is cleared.
 *
 * Runs on BOTH viewports: `mobile` (390x844) and `desktop` (1280x800).
 */

type Row = { id: string; isRead: boolean; isBookmarked: boolean };

async function readRows(page: Page): Promise<Row[]> {
  return page.evaluate(
    () =>
      new Promise<Row[]>((resolve, reject) => {
        const open = indexedDB.open("preflight-db");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const all = open.result.transaction("articles").objectStore("articles").getAll();
          all.onsuccess = () => {
            open.result.close();
            resolve(all.result as Row[]);
          };
        };
      })
  );
}

const openTab = (page: Page, name: string) =>
  primaryNav(page).getByRole("button", { name }).click();

/** Hold every matching request until `release()`; `count()` says how many arrived. */
async function hold(page: Page, glob: string) {
  let release = () => {};
  let seen = 0;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(glob, async (route) => {
    seen += 1;
    await gate;
    await route.fallback().catch(() => {});
  });
  return { release, count: () => seen };
}

async function openPackedEdition(page: Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await downloadForFlight(page);
}

/** Start a fresh download that no longer carries `droppedId`, paused on its photos. */
async function startPausedRepack(page: Page, droppedId: string) {
  await page.evaluate(() => caches.delete("preflight-images-v1"));
  await page.route("**/data/topics/*.json*", async (route) => {
    const file = new URL(route.request().url()).pathname.split("/").pop() ?? "";
    const payload = CATALOG_TOPICS[file.replace(".json", "")];
    await route.fulfill({
      json: {
        ...payload,
        articles: payload.articles.filter((article) => article.id !== droppedId),
      },
    });
  });
  const images = await hold(page, "**/data/images/**");
  await openReadyPreflight(page);
  const before = images.count();
  await page.getByTestId("repack").click();
  await page.getByRole("button", { name: "Download a fresh copy" }).click();
  await expect.poll(images.count).toBeGreaterThan(before);
  return images;
}

test.describe("while a download runs", () => {
  test.use({ serviceWorkers: "block" });

  test("bookmarks and read marks made during a download are kept", async ({ page }) => {
    const errors = watchForErrors(page);
    await openPackedEdition(page);
    const images = await startPausedRepack(page, "science-2");

    await openTab(page, "Read");
    await page.getByTestId("mark-read-tech-2").click();
    await page.getByTestId("open-science-2").click();
    await page.getByTestId("reader-bookmark").click();
    await page.goBack();
    images.release();

    // The dropped story leaves the reading list, but the bookmark is still saved.
    await expect(page.getByTestId("story-science-2")).toHaveCount(0, { timeout: 15_000 });
    const rows = await readRows(page);
    expect(rows.find((row) => row.id === "science-2")?.isBookmarked).toBe(true);
    expect(rows.find((row) => row.id === "tech-2")?.isRead).toBe(true);
    await expect(page.getByTestId("story-tech-2")).toHaveAttribute("data-read", "true");
    expectNoErrors(errors);
  });

  test("a story open in the reader survives the swap and can still be saved", async ({ page }) => {
    const errors = watchForErrors(page);
    await openPackedEdition(page);
    const images = await startPausedRepack(page, "science-2");

    await openTab(page, "Read");
    await page.getByTestId("open-science-2").click();
    images.release();
    await expect(page.getByTestId("story-science-2")).toHaveCount(0, { timeout: 15_000 });

    await expect(page.getByTestId("reader-bookmark")).toBeVisible();
    await page.getByTestId("reader-bookmark").click();
    await expect
      .poll(async () => (await readRows(page)).find((row) => row.id === "science-2")?.isBookmarked)
      .toBe(true);

    await page.goBack();
    await expect(page).toHaveURL(/#read$/);
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await openTab(page, "Saved");
    await expect(page.getByTestId("open-saved-science-2")).toBeVisible();
    expectNoErrors(errors);
  });

  test("returning to Preflight shows the running download, not a second one", async ({ page }) => {
    const errors = watchForErrors(page);
    await mockCatalog(page);
    const topics = await hold(page, "**/data/topics/*.json*");
    await gotoApp(page);
    await waitForBoardingCard(page);
    await page.getByRole("button", { name: "Download to read offline" }).click();
    await expect.poll(topics.count).toBe(2);

    await openTab(page, "Saved");
    await openTab(page, "Preflight");
    await expect(page.getByTestId("pack-cancel")).toBeVisible();
    await expect(page.getByRole("button", { name: "Download to read offline" })).toHaveCount(0);

    topics.release();
    await expect(page.getByTestId("cover-story")).toBeVisible({ timeout: 20_000 });
    expect(topics.count()).toBe(2);
    expectNoErrors(errors);
  });

  test("Cancel works from a returning card while chapters are still loading", async ({ page }) => {
    await mockCatalog(page);
    const topics = await hold(page, "**/data/topics/*.json*");
    await gotoApp(page);
    await waitForBoardingCard(page);
    await page.getByRole("button", { name: "Download to read offline" }).click();
    await expect.poll(topics.count).toBe(2);

    await openTab(page, "Saved");
    await openTab(page, "Preflight");
    await page.getByTestId("pack-cancel").click();
    await expect(page.getByTestId("pack-cancelled")).toBeVisible();
    await expect(page.getByRole("button", { name: "Download to read offline" })).toBeEnabled();
    expect(await readRows(page)).toHaveLength(0);

    // The card is not stuck: the next download runs normally.
    topics.release();
    await downloadForFlight(page);
  });
});

test.describe("clearing the edition from Settings", () => {
  test.use({ serviceWorkers: "block" });

  async function clearEdition(page: Page): Promise<void> {
    await page.getByTestId("clear-edition").click();
    const cancel = await page.getByTestId("clear-edition-cancel").boundingBox();
    expect(cancel?.width ?? 0).toBeGreaterThanOrEqual(43.5);
    await page.getByTestId("clear-edition").click();
    await expect(page.getByTestId("clear-edition-status")).toBeVisible();
  }

  test("the Read tab empties right away", async ({ page }) => {
    const errors = watchForErrors(page);
    await openPackedEdition(page);
    await openSettingsSheet(page);
    await clearEdition(page);
    await closeSettingsSheet(page);
    await expect(page.getByTestId("cover-story")).toHaveCount(0);
    await expect(page.getByText("No stories downloaded yet")).toBeVisible();
    expectNoErrors(errors);
  });

  test("clearing from on top of Triage leaves no dead Back stop", async ({ page }) => {
    const errors = watchForErrors(page);
    await openPackedEdition(page);
    // One hidden story gives the deck its "Change filters" way into Settings.
    await openSettingsSheet(page);
    await page.getByTestId("blocked-word-input").fill("tech story 2");
    await page.getByTestId("blocked-word-add").click();
    await expect(page.getByTestId("blocked-word-chip")).toHaveCount(1);
    await closeSettingsSheet(page);
    await page.getByTestId("open-triage").click();
    await page.getByTestId("triage-open-content-filters").click();
    await clearEdition(page);
    await page.goBack();

    await expect(page.getByText("No stories downloaded yet")).toBeVisible();
    await expect(page).toHaveURL(/#read$/);
    await page.goBack();
    await expect(page).toHaveURL(/#preflight$/);
    expectNoErrors(errors);
  });
});

test.describe("airplane mode", () => {
  test("a launch with the radios off says so, even though the catalog is cached", async ({
    page,
    context,
  }) => {
    await gotoApp(page);
    await page.evaluate(() => navigator.serviceWorker.ready);
    // The second load is served by the worker, which then caches the catalog.
    await page.reload();
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const cache = await caches.open("preflight-catalog-v1");
          return Boolean(navigator.serviceWorker.controller) && (await cache.keys()).length > 0;
        })
      )
      .toBe(true);

    await context.setOffline(true);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("offline-banner")).toBeVisible();

    await context.setOffline(false);
    await expect(page.getByTestId("offline-banner")).toHaveCount(0);
  });
});

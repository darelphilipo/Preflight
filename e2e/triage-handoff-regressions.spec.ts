import { expect, test, type Page } from "@playwright/test";
import {
  CATALOG_TOPICS,
  downloadForFlight,
  downloadFreshCopy,
  mockCatalog,
  openReadyPreflight,
  waitForBoardingCard,
} from "./support/catalogFixture";
import { expectNoErrors, gotoApp, primaryNav, watchForErrors } from "./support/harness";

/**
 * Triage, content filters and the download handoff working together.
 *
 * Runs on BOTH viewports: `mobile` (390x844) and `desktop` (1280x800).
 */

test.use({ serviceWorkers: "block" });

async function openPackedEdition(page: Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await downloadForFlight(page);
}

/** Hold every topic payload until the returned function is called. */
async function holdTopics(page: Page): Promise<() => void> {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/data/topics/*.json*", async (route) => {
    await gate;
    await route.fallback();
  });
  return release;
}

/** Serve a rolled-over catalog that no longer carries one story. */
async function dropFromCatalog(page: Page, articleId: string): Promise<void> {
  await page.route("**/data/topics/*.json*", async (route) => {
    const file = new URL(route.request().url()).pathname.split("/").pop() ?? "";
    const payload = CATALOG_TOPICS[file.replace(".json", "")];
    await route.fulfill({
      json: {
        ...payload,
        articles: payload.articles.filter((article) => article.id !== articleId),
      },
    });
  });
}

async function setTriage(page: Page, statuses: Record<string, string>): Promise<void> {
  await page.evaluate((value) => {
    localStorage.setItem(
      "preflight:triage",
      JSON.stringify({ version: 1, statuses: value, undo: [] })
    );
  }, statuses);
  await page.reload({ waitUntil: "domcontentloaded" });
}

async function waitForPack(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            new Promise<number>((resolve, reject) => {
              const open = indexedDB.open("preflight-db");
              open.onerror = () => reject(open.error);
              open.onsuccess = () => {
                const db = open.result;
                const count = db.transaction("editions").objectStore("editions").count();
                count.onsuccess = () => {
                  db.close();
                  resolve(count.result);
                };
              };
            })
        ),
      { timeout: 20_000 }
    )
    .toBe(1);
}

test.describe("Later stories", () => {
  test("an unread Later story survives a fresh download and still opens", async ({ page }) => {
    const errors = watchForErrors(page);
    await openPackedEdition(page);

    await page.getByTestId("open-triage").click();
    const id = await page.getByTestId("triage-card").getAttribute("data-story-id");
    if (!id) throw new Error("The triage card has no story id.");
    await page.getByTestId("triage-later").click();
    await expect(page.getByTestId("triage-toast")).toContainText("Saved to Later");
    await page.getByTestId("triage-close").click();

    await dropFromCatalog(page, id);
    await openReadyPreflight(page);
    await page.getByTestId("repack").click();
    await downloadFreshCopy(page);

    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await page.getByTestId("saved-filter-later").click();
    await page.getByTestId(`open-saved-later-${id}`).click();
    await expect(page.getByTestId("reader-source-badge")).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId(`saved-later-story-${id}`)).toBeVisible();
    expectNoErrors(errors);
  });

  test("a Later story that was read leaves with the old edition", async ({ page }) => {
    await openPackedEdition(page);
    await setTriage(page, { "tech-1": "later", "science-1": "later" });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          const open = indexedDB.open("preflight-db");
          open.onsuccess = () => {
            const db = open.result;
            const tx = db.transaction("articles", "readwrite");
            const store = tx.objectStore("articles");
            const get = store.get("tech-1");
            get.onsuccess = () => store.put({ ...get.result, isRead: true });
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
          };
        })
    );

    await dropFromCatalog(page, "tech-1");
    await openReadyPreflight(page);
    await page.getByTestId("repack").click();
    await downloadFreshCopy(page);

    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await page.getByTestId("saved-filter-later").click();
    await expect(page.getByTestId("saved-later-story-science-1")).toBeVisible();
    await expect(page.getByTestId("saved-later-story-tech-1")).toHaveCount(0);
  });
});

test.describe("download handoff", () => {
  test("a finished download leaves another tab alone", async ({ page }) => {
    await mockCatalog(page);
    const release = await holdTopics(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await page.getByRole("button", { name: "Download to read offline" }).click();
    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    release();
    await waitForPack(page);
    // Give a wrong handoff time to happen before proving it did not.
    await page.waitForTimeout(500);
    expect(new URL(page.url()).hash).toBe("#saved");

    await openReadyPreflight(page);
    await page.getByTestId("open-edition").click();
    await expect(page.getByTestId("cover-story")).toBeVisible();
  });

  test("a finished download waits behind an open Settings sheet", async ({ page }) => {
    await mockCatalog(page);
    const release = await holdTopics(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await page.getByRole("button", { name: "Download to read offline" }).click();
    await page.getByRole("button", { name: "Settings & About" }).click();
    await expect(page.getByTestId("settings-content-filters")).toBeVisible();
    release();
    await waitForPack(page);
    await page.waitForTimeout(500);
    expect(new URL(page.url()).hash).toBe("#preflight~preflightSettings");

    // Back closes only the sheet, onto a card that is ready rather than packing.
    await page.goBack();
    await expect(page.getByTestId("settings-content-filters")).toHaveCount(0);
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline");
    await expect(page.getByTestId("open-edition")).toBeVisible();
  });
});

test.describe("hidden stories and stacked sheets", () => {
  test("Next story passes over skipped and muted stories", async ({ page }) => {
    await openPackedEdition(page);
    const order: string[] = [];
    await page.getByTestId("open-cover-story").click();
    for (;;) {
      const id = new URL(page.url()).hash.replace("#article/", "");
      if (order.at(-1) !== id) order.push(id);
      const next = page.getByTestId("reader-next");
      if ((await next.count()) === 0) break;
      await next.click();
      await expect
        .poll(() => new URL(page.url()).hash.replace("#article/", ""))
        .not.toBe(id);
    }
    expect(order.length).toBeGreaterThan(2);
    const title = (id: string) =>
      Object.values(CATALOG_TOPICS)
        .flatMap((topic) => topic.articles)
        .find((article) => article.id === id)!.title;

    // Skip the very next story: the reader offers the one after it.
    // Opened by its own link, because a slow run can finish the first story and
    // the cover then moves on to the next unread one.
    await page.goto(`./#article/${order[0]}`);
    await setTriage(page, { [order[1]]: "skipped" });
    await expect(page.getByTestId("reader-next")).toContainText(title(order[2]));

    // Mute the open story's publisher: its other stories are passed over too.
    await page.getByTestId("reader-source-badge").click();
    await page.getByTestId("source-mute-toggle").click();
    await page.getByTestId("source-sheet-close").click();
    const sourceOf = (id: string) =>
      Object.values(CATALOG_TOPICS)
        .flatMap((topic) => topic.articles)
        .find((article) => article.id === id)!.sourceName;
    const muted = sourceOf(order[0]);
    const expected = order.slice(2).find((id) => sourceOf(id) !== muted);
    if (expected) {
      await expect(page.getByTestId("reader-next")).toContainText(title(expected));
    } else {
      await expect(page.getByTestId("reader-next")).toHaveCount(0);
    }
  });

  test("Escape and Back peel Settings off the Triage deck one level at a time", async ({
    page,
  }) => {
    await openPackedEdition(page);
    await page.evaluate(() => {
      localStorage.setItem(
        "preflight:contentFilters",
        JSON.stringify({ blockedWords: [], mutedSources: ["quanta"] })
      );
    });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("open-triage").click();
    const settings = page.getByTestId("settings-content-filters");

    await page.getByTestId("triage-open-content-filters").click();
    await expect(settings).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
    await expect.poll(() => new URL(page.url()).hash).toBe("#read~preflightTriage");
    await expect(page.getByTestId("triage-deck")).toBeVisible();

    await page.getByTestId("triage-open-content-filters").click();
    await expect(settings).toBeVisible();
    await page.goBack();
    await expect(settings).toHaveCount(0);
    await expect(page.getByTestId("triage-deck")).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(page.getByTestId("triage-deck")).toHaveCount(0);
    await expect.poll(() => new URL(page.url()).hash).toBe("#read");
  });
});

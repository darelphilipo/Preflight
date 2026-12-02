import { expect, test, type Page } from "@playwright/test";
import {
  mockLengthCatalog,
  packAndOpenMagazine,
  waitForLengthBoardingCard,
} from "./support/catalogFixture";
import {
  DB_NAME,
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  readTable,
  watchForErrors,
} from "./support/harness";

/**
 * T13a-b-b — the edition speaks the traveller's own pace.
 *
 * The mixed-length catalog packs six stories: tech 12 / 14 / 11 min and science
 * 4 / 3 / 5 min (49 min in total at the packing assumption of 230 wpm). A seeded
 * pace of **190 wpm** re-prices them to 15 / 17 / 13 and 5 / 4 / 6 (60 min), which
 * also moves the 5-minute science story out of the **Quick ≤ 5m** bucket — proof
 * that the Length filter reads the same numbers as the masthead.
 *
 * Runs on both the `mobile` (390x844) and `desktop` (1280x800) projects.
 */

test.use({ serviceWorkers: "block" });

type PreferenceRow = { key: string; value: unknown };

/** Write one `preferences` row through IndexedDB, exactly as the app would. */
async function seedPreference(page: Page, key: string, value: unknown): Promise<void> {
  await page.evaluate(
    async ({ dbName, rowKey, rowValue }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(dbName);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });

      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction("preferences", "readwrite");
          tx.objectStore("preferences").put({
            key: rowKey,
            value: rowValue,
            updatedAt: Date.now(),
          });
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        });
      } finally {
        db.close();
      }
    },
    { dbName: DB_NAME, rowKey: key, rowValue: value }
  );
}

/** Mock the six-story catalog and wait until Dexie exists to be seeded. */
async function openBoardingCard(page: Page): Promise<void> {
  await mockLengthCatalog(page);
  await gotoApp(page);
  await waitForLengthBoardingCard(page);

  await expect
    .poll(async () => (await readTable<PreferenceRow>(page, "preferences")) !== null, {
      message: "Dexie should exist before seeding a pace",
    })
    .toBe(true);
}

/** Reload and land on the edition that is already packed on this device. */
async function reopenEdition(page: Page): Promise<void> {
  await page.reload({ waitUntil: "domcontentloaded" });
  await primaryNav(page).getByRole("button", { name: "Edition" }).click();
  await expect(page.getByTestId("cover-story")).toBeVisible();
}

test.describe("edition pricing at the measured pace", () => {
  test("an uncalibrated device keeps exactly the packed estimates", async ({ page }) => {
    const errors = watchForErrors(page);

    await openBoardingCard(page);
    await packAndOpenMagazine(page);

    // 12 + 14 + 11 + 4 + 3 + 5 min at the packing assumption: today's numbers.
    await expect(page.getByTestId("edition-summary")).toContainText("49m of reading");
    await expect(page.getByTestId("edition-time-left")).toContainText("49m");
    await expect(page.getByTestId("cover-story")).toContainText("12 min read");

    // Quick holds all three science stories (4 / 3 / 5).
    await page.getByTestId("length-quick").click();
    await expect(page.getByTestId("story-list").locator("li")).toHaveCount(2);
    await expect(page.getByTestId("story-science-3")).toContainText("5 min read");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("a measured 190 wpm pace re-prices the masthead, cards and Length filter", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await openBoardingCard(page);
    await packAndOpenMagazine(page);
    await seedPreference(page, "personalWpm", 190);
    await reopenEdition(page);

    // 12→15, 14→17, 11→13, 4→5, 3→4, 5→6: 60 minutes at this traveller's pace.
    await expect(page.getByTestId("edition-summary")).toContainText("1h of reading");
    await expect(page.getByTestId("edition-time-left")).toContainText("1h");
    await expect(page.getByTestId("cover-story")).toContainText("15 min read");
    await expect(page.getByTestId("story-science-3")).toContainText("6 min read");

    // The 5-minute science story became a 6-minute one, so Quick now holds only
    // the two stories that really fit: proof the filter follows the pricing.
    await page.getByTestId("length-quick").click();
    await expect(page.getByTestId("cover-title")).toHaveText("science story 1");
    await expect(page.getByTestId("story-list").locator("li")).toHaveCount(1);
    await expect(page.getByTestId("story-science-2")).toBeVisible();
    await expect(page.getByTestId("story-science-3")).toHaveCount(0);
    await expect(page.getByTestId("chapter-science")).toContainText("2");

    // Deep is unchanged in membership (all three tech stories grew, none shrank).
    await page.getByTestId("length-deep").click();
    await expect(page.getByTestId("cover-story")).toContainText("15 min read");
    await expect(page.getByTestId("story-list").locator("li")).toHaveCount(2);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("an impossible stored pace is ignored, not trusted", async ({ page }) => {
    const errors = watchForErrors(page);

    await openBoardingCard(page);
    await packAndOpenMagazine(page);
    await seedPreference(page, "personalWpm", 9_000);
    await reopenEdition(page);

    // A hand-edited row cannot make a flight look instant: junk reads as 0.
    await expect(page.getByTestId("edition-summary")).toContainText("49m of reading");
    await expect(page.getByTestId("cover-story")).toContainText("12 min read");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

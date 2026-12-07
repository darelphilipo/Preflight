import { expect, test, type Page } from "@playwright/test";
import {
  PILL_TOPICS,
  mockLandingCatalog,
  mockPillCatalog,
  waitForCatalogReady,
  waitForLandingBoardingCard,
} from "./support/catalogFixture";
import {
  DB_NAME,
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  readTable,
  watchForErrors,
} from "./support/harness";

/**
 * Issue — the topic rail must stay calm under a thumb.
 *
 * Two failures are pinned here on both viewports:
 *  - an empty faint dashed pill used to appear beside `Food` once every
 *    chapter was visible/selected;
 *  - deselecting a pinned chapter collapsed the row mid-tap, so the next pill
 *    moved out from under the finger.
 *
 * The first-visit default is also proven: News, Entertainment, Light & Fun and
 * Longreads, never a stale saved list.
 */

test.use({ serviceWorkers: "block" });

/** Seed the Dexie preference the way a device saved an older selection. */
async function seedSelectedTopics(page: Page, ids: string[]) {
  await page.evaluate(
    async ({ dbName, value }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(dbName);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction("preferences", "readwrite");
          tx.objectStore("preferences").put({
            key: "selectedTopics",
            value,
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
    { dbName: DB_NAME, value: ids }
  );
}

test.describe("topic pills", () => {
  test("starts on the four default chapters and never draws an empty toggle", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await mockPillCatalog(page);
    await gotoApp(page);
    await waitForCatalogReady(page);

    // First visit: exactly the four mainstream defaults are selected. Every
    // chapter exists in this production-shaped 11-topic catalog, so no fallback
    // is involved.
    for (const id of ["world", "entertainment", "light", "longreads"]) {
      await expect(page.getByTestId(`topic-pill-${id}`)).toHaveAttribute(
        "aria-pressed",
        "true"
      );
    }
    for (const id of ["tech", "health", "food"]) {
      const pill = page.getByTestId(`topic-pill-${id}`);
      if ((await pill.count()) > 0) {
        await expect(pill).toHaveAttribute("aria-pressed", "false");
      }
    }

    // Expand and select every chapter.
    const toggle = page.getByTestId("topics-toggle");
    await toggle.click();
    await expect(toggle).toContainText("Fewer topics");
    for (const topic of PILL_TOPICS) {
      const pill = page.getByTestId(`topic-pill-${topic.id}`);
      await expect(pill).toBeVisible();
      if ((await pill.getAttribute("aria-pressed")) !== "true") await pill.click();
    }

    // 11/11 selected and expanded: the toggle is a real `Fewer topics` control.
    await expect(toggle).toContainText("Fewer topics");

    // Collapsing now hides nothing, so the dashed pill must disappear entirely
    // instead of painting an empty `+ … more` chip beside Food.
    await toggle.click();
    await expect(page.getByTestId("topics-toggle")).toHaveCount(0);
    for (const topic of PILL_TOPICS) {
      await expect(page.getByTestId(`topic-pill-${topic.id}`)).toBeVisible();
    }

    // Deselecting a chapter keeps it exactly where it was: no reflow mid-tap.
    const food = page.getByTestId("topic-pill-food");
    const before = (await food.boundingBox())!;
    await food.click();
    await expect(food).toHaveAttribute("aria-pressed", "false");
    await expect(food).toBeVisible();
    await expect(page.getByTestId("topics-toggle")).toHaveCount(0);

    const after = (await food.boundingBox())!;
    expect(Math.round(after.x)).toBe(Math.round(before.x));
    expect(Math.round(after.y)).toBe(Math.round(before.y));
    expect(Math.round(after.width)).toBe(Math.round(before.width));

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("keeps a newly selected chapter visible when the compact row folds", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await mockLandingCatalog(page);
    await gotoApp(page);
    await waitForLandingBoardingCard(page);

    const toggle = page.getByTestId("topics-toggle");
    await expect(toggle).toContainText("+ Health, Food & 3 more");

    // Health is neither primary nor a first-visit default, so it starts folded.
    // Select it from the expanded list, then collapse: an active choice is
    // pinned beside the compact six rather than hidden behind the toggle.
    await toggle.click();
    const health = page.getByTestId("topic-pill-health");
    await health.click();
    await expect(health).toHaveAttribute("aria-pressed", "true");

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(health).toBeVisible();

    const label = await toggle.innerText();
    const before = (await health.boundingBox())!;

    // Deselecting a pinned chapter leaves it exactly where it was, so the next
    // tap never lands on a pill that shifted under the finger.
    await health.click();
    await expect(health).toHaveAttribute("aria-pressed", "false");
    await expect(health).toBeVisible();
    await expect(toggle).toHaveText(label);

    const after = (await health.boundingBox())!;
    expect(Math.round(after.x)).toBe(Math.round(before.x));
    expect(Math.round(after.y)).toBe(Math.round(before.y));

    // An explicit expand retires the session latch, so a later collapse folds
    // the now-unselected chapter away again (the traveller asked for calm six).
    await toggle.click();
    await expect(toggle).toHaveText("Fewer topics");
    await toggle.click();
    await expect(page.getByTestId("topic-pill-health")).toHaveCount(0);
    await expect(toggle).not.toHaveText(label);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("remaps a saved selection from the retired chapters", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockLandingCatalog(page);
    await gotoApp(page);
    await waitForCatalogReady(page);

    // Dexie exists after the first catalog read; save the old 14-chapter slugs.
    await expect
      .poll(async () => (await readTable(page, "preferences")) !== null, {
        message: "Dexie should exist before seeding preferences",
      })
      .toBe(true);
    await seedSelectedTopics(page, ["culture", "visuals", "indie"]);

    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForCatalogReady(page);

    // Culture → Entertainment, Visuals → Light & Fun, Indie → Tech.
    for (const id of ["entertainment", "light", "tech"]) {
      await expect(page.getByTestId(`topic-pill-${id}`)).toHaveAttribute(
        "aria-pressed",
        "true"
      );
    }
    for (const id of ["world", "longreads", "science"]) {
      await expect(page.getByTestId(`topic-pill-${id}`)).toHaveAttribute(
        "aria-pressed",
        "false"
      );
    }

    // The device keeps the remapped ids, so the next visit needs no remap.
    await expect
      .poll(async () => {
        const rows = (await readTable<{ key: string; value: unknown }>(page, "preferences")) ?? [];
        return rows.find((row) => row.key === "selectedTopics")?.value;
      })
      .toEqual(["entertainment", "light", "tech"]);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

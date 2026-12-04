import { expect, test, type Page } from "@playwright/test";
import { mockCatalog, packAndOpenMagazine, waitForBoardingCard } from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  readTable,
  watchForErrors,
} from "./support/harness";

/**
 * Issue — one clear action for clearing a story.
 *
 * The redundant per-card **Dismiss** control is gone. **Mark read** is the only
 * story action, and **Hide read** is what takes it off the page, so a traveller
 * never has to choose between two controls that look like the same decision.
 *
 * The shared fixture packs `tech story 1`, `science story 1`, `tech story 2`:
 * the cover is `tech-1` and the list holds `science-1` + `tech-2`.
 *
 * Runs on both the `mobile` (390x844) and `desktop` (1280x800) projects.
 */

test.use({ serviceWorkers: "block" });

async function openPackedEdition(page: Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
}

async function reopenEdition(page: Page): Promise<void> {
  await page.reload({ waitUntil: "domcontentloaded" });
  await primaryNav(page).getByRole("button", { name: "Edition" }).click();
  await expect(page.getByTestId("cover-story")).toBeVisible();
}

test.describe("one clear action per story", () => {
  test("Mark read + Hide read clears a story, with no Dismiss control anywhere", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    // The card and the cover story expose only Mark read — no second hiding action.
    await expect(page.getByTestId("dismiss-science-1")).toHaveCount(0);
    await expect(page.getByTestId("dismiss-tech-1")).toHaveCount(0);
    await expect(page.getByTestId("restore-science-1")).toHaveCount(0);
    await expect(page.getByTestId("show-dismissed")).toHaveCount(0);
    await expect(page.getByTestId("mark-read-science-1")).toBeVisible();
    await expect(page.getByTestId("mark-read-tech-1")).toBeVisible();

    // Mark read is the one decision; Hide read is what removes it from the page.
    await page.getByTestId("mark-read-science-1").click();
    await expect(page.getByTestId("story-science-1")).toHaveAttribute("data-read", "true");
    await expect(page.getByTestId("edition-summary")).toContainText("1 read");
    // Still on the page until Hide read is on: a read story is not a deleted one.
    await expect(page.getByTestId("story-science-1")).toBeVisible();

    await page.getByTestId("hide-read").click();
    await expect(page.getByTestId("story-science-1")).toHaveCount(0);
    // science-2 is still unread, so the chapter keeps one story to show.
    await expect(page.getByTestId("chapter-science")).toContainText("1");
    // The masthead keeps telling the truth about the edition's packed size.
    await expect(page.getByTestId("edition-summary")).toContainText("4 stories");
    await expect(page.getByTestId("edition-summary")).not.toContainText("dismissed");

    // Both the read state and Hide read survive a reload, with no dismiss chrome.
    await reopenEdition(page);
    await expect(page.getByTestId("story-science-1")).toHaveCount(0);
    await expect(page.getByTestId("edition-summary")).toContainText("1 read");
    await expect(page.getByTestId("dismiss-science-1")).toHaveCount(0);
    await expect(page.getByTestId("show-dismissed")).toHaveCount(0);

    // Turning Hide read off brings the finished story back in one tap.
    await page.getByTestId("hide-read").click();
    await expect(page.getByTestId("story-science-1")).toBeVisible();
    await expect(page.getByTestId("story-science-1")).toHaveAttribute("data-read", "true");
    await expect(page.getByTestId("mark-read-science-1")).toHaveAttribute("aria-pressed", "true");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("a legacy isDismissed row from the old build stays visible", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    // A device that used the retired control still has the flag on disk. With no
    // Restore UI left, that flag must never strand a story behind an invisible
    // filter — the Edition view now ignores it entirely.
    await page.evaluate(async (articleId) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open("preflight-db");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });

      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction("articles", "readwrite");
        const store = transaction.objectStore("articles");
        const read = store.get(articleId);

        read.onsuccess = () => {
          store.put({ ...read.result, isDismissed: true });
        };

        transaction.oncomplete = () => {
          database.close();
          resolve();
        };
        transaction.onerror = () => reject(transaction.error);
      });
    }, "science-1");

    // Prove the legacy condition really exists on the device before reloading.
    const seeded = (await readTable<{ id: string; isDismissed: boolean }>(page, "articles")) ?? [];
    expect(seeded.find((row) => row.id === "science-1")?.isDismissed).toBe(true);

    await reopenEdition(page);

    // The stale flag neither hides the story nor invents a "dismissed" lens.
    await expect(page.getByTestId("story-science-1")).toBeVisible();
    await expect(page.getByTestId("edition-summary")).toContainText("4 stories");
    await expect(page.getByTestId("edition-summary")).not.toContainText("dismissed");
    await expect(page.getByTestId("restore-science-1")).toHaveCount(0);
    await expect(page.getByTestId("show-dismissed")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

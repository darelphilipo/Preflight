import { expect, test, type Page } from "@playwright/test";
import { ENABLE_PUZZLES } from "../src/lib/features";
import {
  mockGalleryCatalog,
  packAndOpenMagazine,
  waitForBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  watchForErrors,
} from "./support/harness";

/**
 * T14-0 — Puzzles are feature-flagged off.
 *
 * `src/lib/features.ts` exports `ENABLE_PUZZLES = false`, so the live app is a
 * pure offline reading companion: no Puzzles spread, no **Play Tango / Queens /
 * Word** controls, no puzzle heading and no puzzle chunk requested. The engines,
 * the `puzzles` row and their pure specs all stay intact behind the flag, which
 * means flipping it back to `true` restores the spread without touching any of
 * this UI.
 *
 * The tests are written against the flag itself, so they describe whichever
 * build is being served: with the flag off they prove the spread is gone, and if
 * it is ever turned back on they prove it is present again.
 *
 * Runs on both the `mobile` (390x844) and `desktop` (1280x800) projects.
 */

test.use({ serviceWorkers: "block" });

const PUZZLE_TEST_IDS = [
  "puzzle-section",
  "open-puzzle",
  "open-queens",
  "open-word",
  "tango-board",
  "queens-board",
  "word-board",
];

async function openPackedEdition(page: Page): Promise<void> {
  // The gallery variant proves the back of the magazine keeps its photo spread
  // even though the puzzle that used to sit below it is gone.
  await mockGalleryCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
}

test.describe("Puzzles feature flag", () => {
  test("the edition honours the ENABLE_PUZZLES flag", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    // The magazine itself is unaffected by the flag.
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(page.getByTestId("edition-summary")).toBeVisible();

    for (const testId of PUZZLE_TEST_IDS) {
      await expect(page.getByTestId(testId)).toHaveCount(ENABLE_PUZZLES ? 1 : 0);
    }

    // No heading, and no stray copy promising a puzzle that is not there.
    const puzzleHeadings = page.getByRole("heading", { name: /Puzzle/i });
    await expect(puzzleHeadings).toHaveCount(ENABLE_PUZZLES ? 1 : 0);
    if (!ENABLE_PUZZLES) {
      await expect(page.getByText(/Play Tango|Play Queens|Play Word/)).toHaveCount(0);
    }

    // Nothing behind the flag is downloaded: no module named for a puzzle board
    // may appear among the resources the page requested.
    const puzzleResources = await page.evaluate(() =>
      performance
        .getEntriesByType("resource")
        .map((entry) => entry.name)
        .filter((name) => /tango|queens|word|puzzle/i.test(name))
    );
    expect(puzzleResources).toEqual([]);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the back of the magazine still ends with photos and Wind Down", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    // The gallery is a sibling of the (now absent) puzzle spread and survives.
    await expect(page.getByTestId("photo-gallery")).toBeVisible();
    await expect(page.getByTestId("open-winddown")).toBeVisible();

    // Wind Down still opens and still closes, so the last page of the arc works.
    await page.getByTestId("open-winddown").click();
    await expect(page.getByTestId("winddown-overlay")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("winddown-overlay")).toHaveCount(0);
    await expect(page.getByTestId("open-winddown")).toBeFocused();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

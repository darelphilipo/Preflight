import { expect, test, type Page } from "@playwright/test";
import { ENABLE_PUZZLES } from "../src/lib/features";
import { generateTangoPuzzle } from "../src/lib/tango";
import { mockCatalog, packAndOpenMagazine, waitForBoardingCard } from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  readTable,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";

/**
 * T10a-b — the back-of-the-magazine Puzzles spread.
 *
 * The Tango engine and its Dexie table were proven in `e2e/tango.spec.ts`
 * (T10a-a). These tests prove the part a traveller actually touches: the spread
 * is reachable from the Edition, taps cycle Sun → Moon → empty, fixed cells
 * ignore taps, broken rules are highlighted, a real board can be solved, and the
 * grid survives a reload (and a Reset).
 *
 * Runs on both the `mobile` (390x844) and `desktop` (1280x800) projects.
 */

test.use({ serviceWorkers: "block" });

// T14-0 — the Puzzles spread is feature-flagged off (`src/lib/features.ts`).
// The UI specs stay in the repo and re-arm the moment the flag is turned on.
test.skip(!ENABLE_PUZZLES, "Puzzles are feature-flagged off (T14-0).");

async function openPuzzle(page: Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);

  // The spread sits at the back of the edition, below the photo gallery.
  await expect(page.getByTestId("puzzle-section")).toBeVisible();
  await page.getByTestId("open-puzzle").click();
  await expect(page.getByTestId("tango-board")).toBeVisible();
  await expect(page.locator('[data-testid^="tango-cell-"]')).toHaveCount(36);
}

async function reopenPuzzle(page: Page): Promise<void> {
  await page.reload({ waitUntil: "domcontentloaded" });
  await primaryNav(page).getByRole("button", { name: "Edition" }).click();
  await expect(page.getByTestId("puzzle-section")).toBeVisible();
  await page.getByTestId("open-puzzle").click();
  await expect(page.getByTestId("tango-board")).toBeVisible();
}

/** The first row with no fixed cells, so a test owns every tap in it. */
async function freeRow(page: Page): Promise<number[]> {
  return page.evaluate(() => {
    const nodes = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid^="tango-cell-"]')
    );

    for (let row = 0; row < 6; row += 1) {
      const indices = Array.from({ length: 6 }, (_, column) => row * 6 + column);
      if (indices.every((index) => nodes[index]?.dataset.locked === "false")) return indices;
    }

    return [];
  });
}

test.describe("Tango on the Puzzles spread", () => {
  test("opens from the Edition and cycles a cell through Sun, Moon and empty", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await openPuzzle(page);

    // Every generated board locks exactly three cells.
    await expect(page.locator('[data-testid^="tango-cell-"][data-locked="true"]')).toHaveCount(3);

    const target = await page.evaluate(() => {
      const nodes = Array.from(
        document.querySelectorAll<HTMLElement>('[data-testid^="tango-cell-"]')
      );
      return nodes.findIndex(
        (node) => node.dataset.locked === "false" && node.dataset.symbol === "empty"
      );
    });
    expect(target).toBeGreaterThanOrEqual(0);

    const cell = page.getByTestId(`tango-cell-${target}`);
    await expect(cell).toHaveAttribute("data-symbol", "empty");

    await cell.click();
    await expect(cell).toHaveAttribute("data-symbol", "sun");
    await cell.click();
    await expect(cell).toHaveAttribute("data-symbol", "moon");
    await cell.click();
    await expect(cell).toHaveAttribute("data-symbol", "empty");
    await expect(page.getByTestId("tango-moves")).toContainText("3 moves");

    // A fixed cell is part of the puzzle, not a tap target.
    const lockedIndex = await page.evaluate(() => {
      const nodes = Array.from(
        document.querySelectorAll<HTMLElement>('[data-testid^="tango-cell-"]')
      );
      return nodes.findIndex((node) => node.dataset.locked === "true");
    });
    const locked = page.getByTestId(`tango-cell-${lockedIndex}`);
    const before = await locked.getAttribute("data-symbol");
    await locked.click();
    await expect(locked).toHaveAttribute("data-symbol", before ?? "empty");
    await expect(page.getByTestId("tango-moves")).toContainText("3 moves");

    // The puzzle is the calm end of the edition — nothing overflows.
    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("highlights a broken line and Undo takes the last move back", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPuzzle(page);

    const row = await freeRow(page);
    expect(row).toHaveLength(6);
    await expect(page.getByTestId("tango-undo")).toBeDisabled();

    // Three Suns in a row is a real rule break: the row must say so.
    for (const index of row.slice(0, 3)) {
      await page.getByTestId(`tango-cell-${index}`).click();
      await expect(page.getByTestId(`tango-cell-${index}`)).toHaveAttribute("data-symbol", "sun");
    }

    const flagged = page.locator('[data-conflict="true"]');
    await expect(flagged).not.toHaveCount(0);
    await expect(page.getByTestId(`tango-cell-${row[0]}`)).toHaveAttribute("data-conflict", "true");

    // Undo removes the third Sun: the empty cell drops out of the flagged set.
    // The rest of the board is deliberately not asserted to be conflict-free —
    // some boards carry a vertical `=`/`×` mark next to a fixed cell, and a
    // different daily board must not make this test lie.
    await page.getByTestId("tango-undo").click();
    await expect(page.getByTestId(`tango-cell-${row[2]}`)).toHaveAttribute("data-symbol", "empty");
    await expect(page.getByTestId(`tango-cell-${row[2]}`)).toHaveAttribute("data-conflict", "false");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("solves a seeded board, reports it once, and keeps it across a reload", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await openPuzzle(page);

    // "New board" is seeded from its counter, so the test can compute the exact
    // solution the browser is holding.
    await page.getByTestId("tango-new-board").click();
    const puzzle = generateTangoPuzzle("tango-new-1");

    for (let index = 0; index < puzzle.solution.length; index += 1) {
      const target = puzzle.solution[index];
      const cell = page.getByTestId(`tango-cell-${index}`);

      // empty → Sun → Moon → empty: at most two taps reach any target.
      for (let tap = 0; tap < 2; tap += 1) {
        if ((await cell.getAttribute("data-symbol")) === target) break;
        await cell.click();
      }

      await expect(cell).toHaveAttribute("data-symbol", target);
    }

    await expect(page.getByTestId("tango-solved")).toBeVisible();
    await expect(page.getByTestId("tango-solved")).toContainText("Solved");

    const completed = await waitForAnalyticsEvent(page, "puzzle_completed");
    expect(completed.props).toMatchObject({ puzzle: "tango" });
    expect(Number(completed.props?.moves ?? 0)).toBeGreaterThan(0);

    // The grid and the receipt survive a reload, and the event is not re-sent.
    await reopenPuzzle(page);
    await expect(page.getByTestId("tango-solved")).toBeVisible();

    const rows =
      (await readTable<{ name: string }>(page, "analyticsQueue")) ?? [];
    expect(rows.filter((row) => row.name === "puzzle_completed")).toHaveLength(1);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("resumes a half-finished board and Reset clears it back to the givens", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await openPuzzle(page);

    const target = await page.evaluate(() => {
      const nodes = Array.from(
        document.querySelectorAll<HTMLElement>('[data-testid^="tango-cell-"]')
      );
      return nodes.findIndex((node) => node.dataset.locked === "false");
    });

    await page.getByTestId(`tango-cell-${target}`).click();
    await expect(page.getByTestId(`tango-cell-${target}`)).toHaveAttribute("data-symbol", "sun");

    // The tap is already in Dexie, so a reload resumes the same grid.
    const stored = (await readTable<{ id: string; board: string }>(page, "puzzles")) ?? [];
    expect(stored.find((row) => row.id === "tango")?.board).toHaveLength(36);

    await reopenPuzzle(page);
    await expect(page.getByTestId(`tango-cell-${target}`)).toHaveAttribute("data-symbol", "sun");
    await expect(page.getByTestId("tango-resumed")).toBeVisible();

    // Reset returns the board to its fixed cells only.
    await page.getByTestId("tango-reset").click();
    await expect(page.getByTestId(`tango-cell-${target}`)).toHaveAttribute("data-symbol", "empty");
    await expect(page.locator('[data-testid^="tango-cell-"][data-locked="true"]')).toHaveCount(3);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

import { expect, test, type Page } from "@playwright/test";
import { ENABLE_PUZZLES } from "../src/lib/features";
import { generateQueensPuzzle } from "../src/lib/queens";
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
 * T10b-b — the Queens board on the back-of-the-magazine Puzzles spread.
 *
 * The engine and the shared `puzzles` table were proven in `e2e/queens.spec.ts`
 * (T10b-a). These tests prove what a traveller touches: the spread opens, taps
 * cycle note → crown → empty, broken rules are flagged, the colour regions and
 * their borders really render, a seeded board can be solved and survives a
 * reload, and the 7 × 7 switch works without overflowing a phone.
 *
 * Runs on both the `mobile` (390x844) and `desktop` (1280x800) projects.
 */

test.use({ serviceWorkers: "block" });

// T14-0 — the Puzzles spread is feature-flagged off (`src/lib/features.ts`).
test.skip(!ENABLE_PUZZLES, "Puzzles are feature-flagged off (T14-0).");

async function openQueens(page: Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);

  // The spread sits at the back of the edition, below the photo gallery.
  await expect(page.getByTestId("puzzle-section")).toBeVisible();
  await page.getByTestId("open-queens").click();
  await expect(page.getByTestId("queens-board")).toBeVisible();
  await expect(page.locator('[data-testid^="queens-cell-"]')).toHaveCount(36);
}

async function reopenQueens(page: Page): Promise<void> {
  await page.reload({ waitUntil: "domcontentloaded" });
  await primaryNav(page).getByRole("button", { name: "Edition" }).click();
  await expect(page.getByTestId("puzzle-section")).toBeVisible();
  await page.getByTestId("open-queens").click();
  await expect(page.getByTestId("queens-board")).toBeVisible();
}

/** Cycle a cell to the wanted symbol: at most two taps reach any target. */
async function setCell(page: Page, index: number, target: string): Promise<void> {
  const cell = page.getByTestId(`queens-cell-${index}`);

  for (let tap = 0; tap < 2; tap += 1) {
    if ((await cell.getAttribute("data-symbol")) === target) return;
    await cell.click();
  }

  await expect(cell).toHaveAttribute("data-symbol", target);
}

test.describe("Queens on the Puzzles spread", () => {
  test("opens from the Edition, paints its regions and cycles a cell", async ({ page }) => {
    const errors = watchForErrors(page);

    await openQueens(page);

    // Six regions, each cell tagged, and every region a different colour.
    const regionIds = await page.evaluate(() =>
      Array.from(
        new Set(
          Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="queens-cell-"]')).map(
            (node) => node.dataset.region
          )
        )
      )
    );
    expect(regionIds).toHaveLength(6);

    const fills = await page.evaluate(() =>
      Array.from(
        new Set(
          Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="queens-cell-"]')).map(
            (node) => getComputedStyle(node).backgroundColor
          )
        )
      )
    );
    expect(fills).toHaveLength(6);

    // Region edges are drawn, not merely tinted.
    const bordered = await page.evaluate(
      () =>
        Array.from(
          document.querySelectorAll<HTMLElement>('[data-testid^="queens-cell-"]')
        ).filter((node) => parseFloat(getComputedStyle(node).borderTopWidth) > 0).length
    );
    expect(bordered).toBeGreaterThan(0);

    // empty → note → crown → empty.
    const cell = page.getByTestId("queens-cell-0");
    await expect(cell).toHaveAttribute("data-symbol", "empty");
    await cell.click();
    await expect(cell).toHaveAttribute("data-symbol", "mark");
    await expect(cell).toHaveAttribute("data-conflict", "false");
    await cell.click();
    await expect(cell).toHaveAttribute("data-symbol", "crown");
    await cell.click();
    await expect(cell).toHaveAttribute("data-symbol", "empty");

    await expect(page.getByTestId("queens-moves")).toContainText("3 moves");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("flags a broken row and Undo takes the last crown back", async ({ page }) => {
    const errors = watchForErrors(page);

    await openQueens(page);
    await expect(page.getByTestId("queens-undo")).toBeDisabled();

    // Two crowns in row 1, two columns apart: same row, no touching involved.
    await setCell(page, 0, "crown");
    await setCell(page, 2, "crown");

    await expect(page.getByTestId("queens-cell-0")).toHaveAttribute("data-conflict", "true");
    await expect(page.getByTestId("queens-cell-2")).toHaveAttribute("data-conflict", "true");

    // A note can never be wrong, even beside a broken line.
    await setCell(page, 5, "mark");
    await expect(page.getByTestId("queens-cell-5")).toHaveAttribute("data-conflict", "false");

    // Undo walks the board back one tap at a time: the note first, then the
    // second crown's note, then the crown itself.
    await page.getByTestId("queens-undo").click();
    await expect(page.getByTestId("queens-cell-5")).toHaveAttribute("data-symbol", "empty");

    await page.getByTestId("queens-undo").click();
    await expect(page.getByTestId("queens-cell-2")).toHaveAttribute("data-symbol", "mark");
    await expect(page.locator('[data-conflict="true"]')).toHaveCount(0);

    await page.getByTestId("queens-undo").click();
    await expect(page.getByTestId("queens-cell-2")).toHaveAttribute("data-symbol", "empty");
    await expect(page.getByTestId("queens-cell-0")).toHaveAttribute("data-symbol", "crown");
    await expect(page.locator('[data-conflict="true"]')).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("solves a seeded board, reports it once, and keeps it across a reload", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await openQueens(page);

    // "New board" is seeded from its counter, so the test can compute the exact
    // answer the browser is holding.
    await page.getByTestId("queens-new-board").click();
    const puzzle = generateQueensPuzzle("queens-new-1", 6);
    expect(puzzle.size).toBe(6);

    for (let row = 0; row < puzzle.size; row += 1) {
      await setCell(page, row * puzzle.size + puzzle.solution[row], "crown");
    }

    await expect(page.getByTestId("queens-solved")).toBeVisible();
    await expect(page.getByTestId("queens-solved")).toContainText("Solved");

    const completed = await waitForAnalyticsEvent(page, "puzzle_completed");
    expect(completed.props).toMatchObject({ puzzle: "queens", regions: 6 });
    expect(Number(completed.props?.moves ?? 0)).toBeGreaterThan(0);

    // The grid and the receipt survive a reload, and the event is not re-sent.
    await reopenQueens(page);
    await expect(page.getByTestId("queens-solved")).toBeVisible();

    const rows = (await readTable<{ name: string }>(page, "analyticsQueue")) ?? [];
    expect(rows.filter((row) => row.name === "puzzle_completed")).toHaveLength(1);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("switches to a 7 × 7 board, keeps it across a reload, and Reset clears it", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await openQueens(page);

    await page.getByTestId("queens-size-7").click();
    await expect(page.getByTestId("queens-size-7")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('[data-testid^="queens-cell-"]')).toHaveCount(49);

    const regions = await page.evaluate(
      () =>
        new Set(
          Array.from(
            document.querySelectorAll<HTMLElement>('[data-testid^="queens-cell-"]')
          ).map((node) => node.dataset.region)
        ).size
    );
    expect(regions).toBe(7);

    await expectNoHorizontalOverflow(page);

    // A note is enough to prove the 7 × 7 board really persisted.
    await page.getByTestId("queens-cell-0").click();
    await expect(page.getByTestId("queens-cell-0")).toHaveAttribute("data-symbol", "mark");

    const stored = (await readTable<{ id: string; board: string }>(page, "puzzles")) ?? [];
    expect(stored.find((row) => row.id === "queens")?.board).toHaveLength(49);

    await reopenQueens(page);
    await expect(page.getByTestId("queens-size-7")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('[data-testid^="queens-cell-"]')).toHaveCount(49);
    await expect(page.getByTestId("queens-cell-0")).toHaveAttribute("data-symbol", "mark");
    await expect(page.getByTestId("queens-resumed")).toBeVisible();

    await page.getByTestId("queens-reset").click();
    await expect(page.getByTestId("queens-cell-0")).toHaveAttribute("data-symbol", "empty");
    await expect(page.locator('[data-testid^="queens-cell-"]')).toHaveCount(49);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

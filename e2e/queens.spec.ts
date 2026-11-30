import { expect, test } from "@playwright/test";
import {
  QUEENS_RULES,
  QUEENS_SIZE,
  QUEENS_SIZES,
  countQueensSolutions,
  generateQueensPuzzle,
  isQueensSolved,
  queensConflicts,
  queensDateSeed,
  queensNeighbours,
  type QueensCell,
  type QueensPuzzle,
} from "../src/lib/queens";
import {
  decodeQueensBoard,
  encodeQueensBoard,
  queensBoardFromPuzzle,
} from "../src/lib/puzzles";
import {
  expectNoErrors,
  gotoApp,
  readStoreNames,
  watchForErrors,
} from "./support/harness";

/**
 * T10b-a — the Queens engine, proven without a browser.
 *
 * The generator has to be trustworthy before the board component is built on
 * it: a region map with two answers is a guessing game, and a "solved" grid
 * that still breaks a rule would congratulate a wrong board. These assertions
 * run on both the mobile (390x844) and desktop (1280x800) projects, so the
 * shared gate also proves the existing schema still opens on both viewports.
 */

function crownsOf(puzzle: QueensPuzzle): QueensCell[] {
  const cells = new Array<QueensCell>(puzzle.size * puzzle.size).fill(null);
  puzzle.solution.forEach((column, row) => {
    cells[row * puzzle.size + column] = "crown";
  });
  return cells;
}

function cellsOfRegion(regions: number[], size: number, region: number): number[] {
  const cells: number[] = [];
  for (let index = 0; index < size * size; index += 1) {
    if (regions[index] === region) cells.push(index);
  }
  return cells;
}

function isConnected(cells: number[], regions: number[], size: number): boolean {
  if (cells.length === 0) return false;
  const region = regions[cells[0]];
  const seen = new Set<number>([cells[0]]);
  const stack = [cells[0]];

  while (stack.length > 0) {
    const cell = stack.pop() as number;
    for (const neighbour of queensNeighbours(cell, size)) {
      if (regions[neighbour] !== region || seen.has(neighbour)) continue;
      seen.add(neighbour);
      stack.push(neighbour);
    }
  }

  return seen.size === cells.length;
}

test.describe("Queens engine", () => {
  test("generates a deterministic board with exactly one solution", () => {
    const seed = queensDateSeed(new Date("2026-11-30T00:00:00Z"));
    expect(seed).toBe("queens-2026-11-30");
    expect(QUEENS_RULES).toHaveLength(4);
    expect(QUEENS_SIZES).toEqual([6, 7]);

    for (const size of QUEENS_SIZES) {
      const puzzle = generateQueensPuzzle(seed, size);

      // Deterministic: a reload (or another device) rebuilds the same board.
      expect(generateQueensPuzzle(seed, size)).toEqual(puzzle);
      // A "New board" seed is its own stable puzzle (it may legitimately land
      // on the same crown placement as another seed, so only the id is fixed).
      expect(generateQueensPuzzle("queens-new-1", size).id).toBe("queens-new-1");
      expect(generateQueensPuzzle("queens-new-1", size)).toEqual(
        generateQueensPuzzle("queens-new-1", size)
      );

      // Shape.
      expect(puzzle.id).toBe(seed);
      expect(puzzle.size).toBe(size);
      expect(puzzle.regions).toHaveLength(size * size);
      expect(puzzle.solution).toHaveLength(size);

      // Exactly `size` connected regions, and each one holds one crown.
      expect(new Set(puzzle.regions).size).toBe(size);
      for (let region = 0; region < size; region += 1) {
        const cells = cellsOfRegion(puzzle.regions, size, region);
        expect(cells.length).toBeGreaterThan(0);
        expect(isConnected(cells, puzzle.regions, size)).toBe(true);

        const crownsInside = puzzle.solution.filter(
          (column, row) => puzzle.regions[row * size + column] === region
        );
        expect(crownsInside).toHaveLength(1);
      }

      // The accepted answer obeys every rule…
      const solutionCells = crownsOf(puzzle);
      expect(queensConflicts(solutionCells, puzzle)).toEqual([]);
      expect(isQueensSolved(solutionCells, puzzle)).toBe(true);

      // …one crown per column, no two touching…
      expect(new Set(puzzle.solution).size).toBe(size);
      for (let row = 1; row < size; row += 1) {
        expect(Math.abs(puzzle.solution[row] - puzzle.solution[row - 1])).toBeGreaterThan(1);
      }

      // …and nothing else does: exactly one answer survives the regions.
      expect(countQueensSolutions(puzzle.regions, { size, limit: 2 })).toBe(1);
    }

    // Default size is the 6×6 board, and it matches the explicit request.
    expect(generateQueensPuzzle(seed)).toEqual(generateQueensPuzzle(seed, QUEENS_SIZE));
  });

  test("every seeded board it hands out is unique", () => {
    // A handful of independent seeds per size — the generator is the only
    // source of boards, so a seed that produced two answers would be shipped.
    for (const size of QUEENS_SIZES) {
      for (let day = 1; day <= 12; day += 1) {
        const seed = `queens-2026-12-${String(day).padStart(2, "0")}`;
        const puzzle = generateQueensPuzzle(seed, size);
        expect(countQueensSolutions(puzzle.regions, { size, limit: 2 })).toBe(1);
        expect(isQueensSolved(crownsOf(puzzle), puzzle)).toBe(true);
      }
    }
  });

  test("flags every kind of rule violation and nothing else", () => {
    const puzzle = generateQueensPuzzle("queens-2026-12-01");
    const { size } = puzzle;
    const empty = new Array<QueensCell>(size * size).fill(null);

    // An empty board is never "solved" and has no conflicts to show yet.
    expect(isQueensSolved(empty, puzzle)).toBe(false);
    expect(queensConflicts(empty, puzzle)).toEqual([]);

    // Notes are never wrong: a board full of `x` stays quiet.
    const notes = empty.map<QueensCell>((_, index) =>
      puzzle.solution[Math.floor(index / size)] === index % size ? null : "mark"
    );
    expect(queensConflicts(notes, puzzle)).toEqual([]);

    // Two crowns in one row.
    const rowDuplicate = [...empty];
    rowDuplicate[0] = "crown";
    rowDuplicate[1] = "crown";
    expect(queensConflicts(rowDuplicate, puzzle)).toEqual(expect.arrayContaining([0, 1]));

    // Two crowns in one column.
    const columnDuplicate = [...empty];
    columnDuplicate[0] = "crown";
    columnDuplicate[size] = "crown";
    expect(queensConflicts(columnDuplicate, puzzle)).toEqual(
      expect.arrayContaining([0, size])
    );

    // Two crowns in one colour region (found, not assumed).
    let regionPair: [number, number] | null = null;
    for (let first = 0; first < size * size && !regionPair; first += 1) {
      for (let second = first + 1; second < size * size; second += 1) {
        if (puzzle.regions[first] !== puzzle.regions[second]) continue;
        if (Math.floor(first / size) === Math.floor(second / size)) continue;
        if (first % size === second % size) continue;
        if (Math.abs(Math.floor(first / size) - Math.floor(second / size)) <= 1 &&
            Math.abs((first % size) - (second % size)) <= 1) {
          continue;
        }
        regionPair = [first, second];
        break;
      }
    }
    expect(regionPair).not.toBeNull();
    const regionDuplicate = [...empty];
    regionDuplicate[regionPair![0]] = "crown";
    regionDuplicate[regionPair![1]] = "crown";
    expect(queensConflicts(regionDuplicate, puzzle)).toEqual(
      expect.arrayContaining([regionPair![0], regionPair![1]])
    );

    // Crowns may not touch, even diagonally.
    const touchingPair: [number, number] = [0, size + 1];
    const diagonalDuplicate = [...empty];
    diagonalDuplicate[touchingPair[0]] = "crown";
    diagonalDuplicate[touchingPair[1]] = "crown";
    expect(queensConflicts(diagonalDuplicate, puzzle)).toEqual(
      expect.arrayContaining([touchingPair[0], touchingPair[1]])
    );

    // One crown short is incomplete, not solved.
    const short = crownsOf(puzzle);
    short[puzzle.solution[0]] = null;
    expect(isQueensSolved(short, puzzle)).toBe(false);
  });

  test("round-trips a Queens board through its stored string form", () => {
    const puzzle = generateQueensPuzzle("queens-new-7");
    const cells = crownsOf(puzzle);

    const encoded = encodeQueensBoard(cells);
    expect(encoded).toHaveLength(puzzle.size * puzzle.size);
    expect(encoded).toMatch(/^[.q]+$/);
    expect(decodeQueensBoard(encoded)).toEqual(cells);

    // Notes survive the round-trip too.
    const mixed: QueensCell[] = ["crown", "mark", null];
    expect(decodeQueensBoard(encodeQueensBoard(mixed))).toEqual([
      ...mixed,
      ...new Array<QueensCell>(puzzle.size * puzzle.size - mixed.length).fill(null),
    ]);

    // A 7×7 board uses the explicit size on both sides.
    const large = generateQueensPuzzle("queens-2026-12-02", 7);
    const largeEncoded = encodeQueensBoard(crownsOf(large), large.size);
    expect(largeEncoded).toHaveLength(49);
    expect(decodeQueensBoard(largeEncoded, large.size)).toEqual(crownsOf(large));

    // A fresh board carries no givens.
    expect(queensBoardFromPuzzle(puzzle)).toEqual(
      new Array<QueensCell>(puzzle.size * puzzle.size).fill(null)
    );

    // Odd input degrades to an empty board instead of throwing.
    expect(decodeQueensBoard(undefined)).toEqual(
      new Array<QueensCell>(puzzle.size * puzzle.size).fill(null)
    );
    expect(decodeQueensBoard("q?x")).toEqual([
      "crown",
      null,
      "mark",
      ...new Array<QueensCell>(puzzle.size * puzzle.size - 3).fill(null),
    ]);

    // A malformed region map simply has no answers to count.
    expect(countQueensSolutions([], { size: 6 })).toBe(0);
    expect(countQueensSolutions([0, 1, 2], { size: 6 })).toBe(0);
  });

  test("keeps the puzzles table open without disturbing the schema", async ({ page }) => {
    const errors = watchForErrors(page);
    await gotoApp(page);

    // The database is opened lazily by the first read, so poll instead of
    // assuming it exists on the first frame.
    await expect
      .poll(async () => readStoreNames(page), { message: "the Dexie schema should exist" })
      .not.toBeNull();

    const stores = await readStoreNames(page);
    expect(stores).not.toBeNull();
    // T10b adds no new store: Queens shares the T10a `puzzles` table.
    expect(stores).toEqual(
      expect.arrayContaining([
        "preferences",
        "editions",
        "articles",
        "articleContent",
        "highlights",
        "queuedLinks",
        "analyticsQueue",
        "puzzles",
      ])
    );

    expectNoErrors(errors);
  });
});

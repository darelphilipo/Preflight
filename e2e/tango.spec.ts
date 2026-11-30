import { expect, test } from "@playwright/test";
import {
  TANGO_CELLS,
  TANGO_HALF,
  TANGO_SIZE,
  countTangoSolutions,
  createSeededRandom,
  generateTangoPuzzle,
  isTangoSolved,
  tangoConflicts,
  tangoDateSeed,
  type TangoCell,
} from "../src/lib/tango";
import {
  boardFromPuzzle,
  decodeTangoBoard,
  encodeTangoBoard,
} from "../src/lib/puzzles";
import {
  expectNoErrors,
  gotoApp,
  readStoreNames,
  watchForErrors,
} from "./support/harness";

/**
 * T10a-a — the Tango puzzle engine, proven without a browser.
 *
 * The generator has to be trustworthy before any UI is built on it: a board with
 * two answers is a guessing game, and a "solved" board that still breaks a rule
 * would let the Puzzles screen congratulate a wrong grid. These assertions run
 * on both the mobile (390x844) and desktop (1280x800) projects, so the shared
 * gate also proves the schema upgrade on both viewports.
 */

function sunsInLine(cells: TangoCell[]): number[] {
  return Array.from({ length: TANGO_SIZE }, (_, line) => {
    const row = Array.from({ length: TANGO_SIZE }, (_, column) => cells[line * TANGO_SIZE + column]);
    return row.filter((cell) => cell === "sun").length;
  });
}

test.describe("Tango engine", () => {
  test("generates a deterministic board with exactly one solution", () => {
    const seed = tangoDateSeed(new Date("2026-11-30T00:00:00Z"));
    expect(seed).toBe("tango-2026-11-30");

    const puzzle = generateTangoPuzzle(seed);

    // Deterministic: a reload (or another device) rebuilds the same board.
    expect(generateTangoPuzzle(seed)).toEqual(puzzle);
    expect(generateTangoPuzzle("tango-new-1").solution).not.toEqual(puzzle.solution);

    // Shape.
    expect(puzzle.size).toBe(TANGO_SIZE);
    expect(puzzle.solution).toHaveLength(TANGO_CELLS);
    expect(puzzle.givens.length).toBeGreaterThan(0);
    expect(puzzle.constraints.length).toBeGreaterThan(0);

    // The accepted answer obeys every rule…
    expect(tangoConflicts(puzzle.solution, puzzle)).toEqual([]);
    expect(isTangoSolved(puzzle.solution, puzzle)).toBe(true);

    // …each row and column really is an even split…
    expect(sunsInLine(puzzle.solution)).toEqual(Array(TANGO_SIZE).fill(TANGO_HALF));

    // …and nothing else does: exactly one solution survives the hints.
    expect(countTangoSolutions(puzzle.constraints, { givens: puzzle.givens, limit: 2 })).toBe(1);

    // The givens match the answer, and every constraint matches it too.
    for (const given of puzzle.givens) {
      expect(puzzle.solution[given.index]).toBe(given.value);
    }
    for (const { a, b, kind } of puzzle.constraints) {
      const same = puzzle.solution[a] === puzzle.solution[b];
      expect(kind).toBe(same ? "same" : "different");
    }
  });

  test("flags every kind of rule violation and nothing else", () => {
    const puzzle = generateTangoPuzzle("tango-2026-12-01");
    const empty: TangoCell[] = new Array(TANGO_CELLS).fill(null);

    // An empty board is never "solved" and has no conflicts to show yet.
    expect(isTangoSolved(empty, puzzle)).toBe(false);
    expect(tangoConflicts(empty, puzzle)).toEqual([]);

    // Three Suns in a row is a triple violation (and the row is over its quota).
    const triple: TangoCell[] = [...empty];
    triple[0] = "sun";
    triple[1] = "sun";
    triple[2] = "sun";
    expect(tangoConflicts(triple, puzzle)).toEqual(expect.arrayContaining([0, 1, 2]));

    // A broken neighbour mark marks exactly its two cells.
    const [first] = puzzle.constraints;
    const broken: TangoCell[] = [...puzzle.solution];
    broken[first.a] = broken[first.a] === "sun" ? "moon" : "sun";
    expect(tangoConflicts(broken, puzzle)).toEqual(expect.arrayContaining([first.a, first.b]));
    expect(isTangoSolved(broken, puzzle)).toBe(false);

    // Overwriting a fixed cell is a conflict even before any other rule trips.
    const given = puzzle.givens[0];
    const overwritten: TangoCell[] = [...puzzle.solution];
    overwritten[given.index] = given.value === "sun" ? "moon" : "sun";
    expect(tangoConflicts(overwritten, puzzle)).toContain(given.index);
  });

  test("round-trips a board through its stored string form", () => {
    const puzzle = generateTangoPuzzle("tango-new-7");
    const fresh = boardFromPuzzle(puzzle);

    // A fresh board carries only the fixed cells.
    expect(fresh.filter(Boolean)).toHaveLength(puzzle.givens.length);
    for (const given of puzzle.givens) expect(fresh[given.index]).toBe(given.value);

    const encoded = encodeTangoBoard(puzzle.solution);
    expect(encoded).toHaveLength(TANGO_CELLS);
    expect(encoded).toMatch(/^[sm]+$/);
    expect(decodeTangoBoard(encoded)).toEqual(puzzle.solution);

    // Odd input degrades to an empty board instead of throwing.
    expect(decodeTangoBoard(undefined)).toEqual(new Array(TANGO_CELLS).fill(null));
    expect(decodeTangoBoard("s?m")).toEqual(
      ["sun", null, "moon", ...new Array(TANGO_CELLS - 3).fill(null)] as TangoCell[]
    );

    // The seeded RNG is stable, so a "New board" counter is reproducible.
    const first = createSeededRandom("new-board-3");
    const second = createSeededRandom("new-board-3");
    const numbers = Array.from({ length: 4 }, () => first());
    expect(numbers).toEqual(Array.from({ length: 4 }, () => second()));
  });

  test("creates the puzzles table without disturbing the existing schema", async ({ page }) => {
    const errors = watchForErrors(page);
    await gotoApp(page);

    // The database is opened lazily by the first read (the boarding card's
    // preferences), so poll instead of assuming it exists on the first frame.
    await expect
      .poll(async () => readStoreNames(page), { message: "the Dexie schema should exist" })
      .not.toBeNull();

    const stores = await readStoreNames(page);
    expect(stores).not.toBeNull();
    // T10a adds one additive table; every older store is still there.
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

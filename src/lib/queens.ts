/**
 * T10b-a — Queens, the back-of-the-magazine crown puzzle.
 *
 * A Queens board (a.k.a. Star Battle with one star) is a grid cut into colour
 * regions. The traveller places exactly one crown in every row, every column
 * and every colour region, and two crowns may never touch — not even at a
 * corner. Every non-crown cell can be marked with an `x` as a note.
 *
 * Everything here is **pure**: no React, no Dexie, no network. That keeps the
 * generator and the rule checker provable in Node (see `e2e/queens.spec.ts`),
 * and lets the board component stay a thin renderer.
 *
 * Generation is two-stage, because a random partition is almost never unique:
 *
 *  1. pick a legal crown placement (one per row and column, no diagonal
 *     neighbours) and grow a connected region out of every crown, so the
 *     placement is always a valid answer;
 *  2. hill-climb the region borders — moving one boundary cell at a time,
 *     keeping every region connected and holding its crown — until
 *     `countQueensSolutions()` reports **exactly one** answer. A board with two
 *     answers is a guessing game, not a logic puzzle, so nothing is returned
 *     until uniqueness is proven.
 *
 * Boards are generated from a text seed (the date, or "new board" + counter),
 * so the same seed rebuilds the same puzzle on every device and in every test.
 */

import { createSeededRandom } from "./tango";

export type QueensCell = "crown" | "mark" | null;

/** Supported board sizes. Both are small enough for an honest 44px touch grid. */
export const QUEENS_SIZES = [6, 7] as const;
export type QueensSize = (typeof QUEENS_SIZES)[number];
export const QUEENS_SIZE: QueensSize = 6;

/** The rules, in the traveller's words. */
export const QUEENS_RULES = [
  "One crown in every row.",
  "One crown in every column.",
  "One crown in every coloured region.",
  "Crowns never touch — not even at a corner.",
] as const;

export interface QueensPuzzle {
  /** Stable id for persistence, e.g. `queens-2026-11-30`. */
  id: string;
  seed: string;
  size: number;
  /**
   * Region index per cell, row-major. There are always exactly `size` regions
   * and every one is orthogonally connected, so the coloured areas read as
   * real map regions rather than scattered specks.
   */
  regions: number[];
  /**
   * The one accepted answer, row-major: `solution[row]` is the crown's column.
   * Kept so the board can check a grid without re-solving it.
   */
  solution: number[];
}

/** `queens-2026-11-30` — the daily board's stable id. */
export function queensDateSeed(date: Date = new Date()): string {
  return `queens-${date.toISOString().slice(0, 10)}`;
}

/* -------------------------------------------------------------------------- */
/*  Grid helpers                                                              */
/* -------------------------------------------------------------------------- */

/** Orthogonal neighbours of a cell, clipped to the board. */
export function queensNeighbours(index: number, size: number): number[] {
  const row = Math.floor(index / size);
  const column = index % size;
  const neighbours: number[] = [];

  if (row > 0) neighbours.push(index - size);
  if (row < size - 1) neighbours.push(index + size);
  if (column > 0) neighbours.push(index - 1);
  if (column < size - 1) neighbours.push(index + 1);

  return neighbours;
}

/** True when two cells touch, diagonals included. */
function touching(a: number, b: number, size: number): boolean {
  const rowA = Math.floor(a / size);
  const rowB = Math.floor(b / size);
  const columnA = a % size;
  const columnB = b % size;

  return Math.abs(rowA - rowB) <= 1 && Math.abs(columnA - columnB) <= 1;
}

/** Every legal crown placement: one per row and column, no diagonal neighbours. */
function legalPlacements(size: number): number[][] {
  const placements: number[][] = [];
  const columns: number[] = [];
  const used = new Set<number>();

  const walk = (row: number) => {
    if (row === size) {
      placements.push([...columns]);
      return;
    }

    for (let column = 0; column < size; column += 1) {
      if (used.has(column)) continue;
      if (row > 0 && Math.abs(columns[row - 1] - column) <= 1) continue;

      used.add(column);
      columns.push(column);
      walk(row + 1);
      columns.pop();
      used.delete(column);
    }
  };

  walk(0);
  return placements;
}

/* -------------------------------------------------------------------------- */
/*  Solving                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Count the answers a region map allows, up to `limit`.
 *
 * Rows are filled one at a time, so "one crown per row" is free; columns and
 * regions are tracked as bit-free boolean arrays, and the adjacency rule only
 * ever needs the previous row's column. 6×6 and 7×7 are tiny enough that the
 * uniqueness proof is instant on a phone.
 */
export function countQueensSolutions(
  regions: number[],
  { size = QUEENS_SIZE, limit = 2 }: { size?: number; limit?: number } = {}
): number {
  if (!Number.isInteger(size) || size <= 0 || regions.length !== size * size) return 0;

  let count = 0;
  const usedColumns = new Array<boolean>(size).fill(false);
  const usedRegions = new Array<boolean>(size).fill(false);

  const walk = (row: number, previousColumn: number) => {
    if (count >= limit) return;
    if (row === size) {
      count += 1;
      return;
    }

    for (let column = 0; column < size; column += 1) {
      const index = row * size + column;
      const region = regions[index];
      if (usedColumns[column] || usedRegions[region]) continue;
      if (previousColumn !== -1 && Math.abs(previousColumn - column) <= 1) continue;

      usedColumns[column] = true;
      usedRegions[region] = true;
      walk(row + 1, column);
      usedColumns[column] = false;
      usedRegions[region] = false;

      if (count >= limit) return;
    }
  };

  walk(0, -1);
  return count;
}

/* -------------------------------------------------------------------------- */
/*  Generating                                                                */
/* -------------------------------------------------------------------------- */

/** A region stays one connected blob when `skip` is removed. */
function staysConnected(regions: number[], region: number, size: number, skip: number): boolean {
  const cells: number[] = [];
  for (let index = 0; index < size * size; index += 1) {
    if (regions[index] === region && index !== skip) cells.push(index);
  }
  if (cells.length === 0) return false;

  const seen = new Set<number>([cells[0]]);
  const stack = [cells[0]];

  while (stack.length > 0) {
    const cell = stack.pop() as number;
    for (const neighbour of queensNeighbours(cell, size)) {
      if (regions[neighbour] !== region || neighbour === skip || seen.has(neighbour)) continue;
      seen.add(neighbour);
      stack.push(neighbour);
    }
  }

  return seen.size === cells.length;
}

/** Seed every region with its crown, then grow one random frontier cell at a time. */
function growRegions(solution: number[], size: number, random: () => number): number[] | null {
  const regions = new Array<number>(size * size).fill(-1);

  for (let row = 0; row < size; row += 1) {
    regions[row * size + solution[row]] = row;
  }

  for (let step = 0; step < size * size - size; step += 1) {
    const options: Array<{ region: number; cells: number[] }> = [];

    for (let region = 0; region < size; region += 1) {
      const cells: number[] = [];
      for (let index = 0; index < size * size; index += 1) {
        if (regions[index] !== region) continue;
        for (const neighbour of queensNeighbours(index, size)) {
          if (regions[neighbour] === -1) cells.push(neighbour);
        }
      }
      if (cells.length > 0) options.push({ region, cells });
    }

    if (options.length === 0) return null;

    const pick = options[Math.floor(random() * options.length)];
    const cell = pick.cells[Math.floor(random() * pick.cells.length)];
    regions[cell] = pick.region;
  }

  return regions.every((region) => region >= 0) ? regions : null;
}

/**
 * Move boundary cells until the region map admits exactly one answer.
 *
 * A move only happens when the source region stays connected without the cell
 * and the target stays connected with it, so every region is always a single
 * blob holding its own crown. Equal-count moves are accepted occasionally so
 * the walk can cross a plateau instead of stalling on it.
 */
function refineRegions(
  solution: number[],
  size: number,
  random: () => number,
  maxMoves: number
): number[] | null {
  let regions = growRegions(solution, size, random);
  if (!regions) return null;

  let best = countQueensSolutions(regions, { size, limit: 500 });
  if (best === 1) return regions;

  for (let move = 0; move < maxMoves; move += 1) {
    const index = Math.floor(random() * size * size);
    if (solution[Math.floor(index / size)] === index % size) continue;

    const options = queensNeighbours(index, size).filter(
      (neighbour) => regions[neighbour] !== regions[index]
    );
    if (options.length === 0) continue;

    const target = regions[options[Math.floor(random() * options.length)]];
    const source = regions[index];

    if (!staysConnected(regions, source, size, index)) continue;

    regions[index] = target;
    if (!staysConnected(regions, target, size, -1)) {
      regions[index] = source;
      continue;
    }

    const count = countQueensSolutions(regions, { size, limit: 500 });
    if (count < best || (count === best && random() < 0.15)) {
      best = count;
      if (best === 1) return regions;
    } else {
      regions[index] = source;
    }
  }

  return null;
}

/** How many independent region maps a single generation tries before giving up. */
const MAX_ATTEMPTS = 24;
/** Boundary moves per attempt; later attempts get more time to escape a plateau. */
const BASE_MOVES = 4000;

function normalizeSize(size: number | undefined): QueensSize {
  return size === 7 ? 7 : QUEENS_SIZE;
}

/**
 * Build the board for a seed.
 *
 * The returned board is proven unique: `countQueensSolutions()` found exactly
 * one answer, and that answer is the returned `solution`. If 24 independent
 * partitions all fail — which no seed in the stress test does — the generator
 * throws rather than hand out a board with two answers.
 */
export function generateQueensPuzzle(seed: string, size?: number): QueensPuzzle {
  const boardSize = normalizeSize(size);
  const random = createSeededRandom(`${seed}#${boardSize}`);
  const placements = legalPlacements(boardSize);

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const solution = placements[attempt % placements.length];
    const moves = BASE_MOVES * (1 + Math.floor(attempt / 4));
    const regions = refineRegions(solution, boardSize, random, moves);
    if (!regions) continue;

    // The final word is a fresh, bounded count: never trust the climb's own
    // bookkeeping alone.
    if (countQueensSolutions(regions, { size: boardSize, limit: 2 }) !== 1) continue;

    return { id: seed, seed, size: boardSize, regions, solution: [...solution] };
  }

  throw new Error(`Unable to generate a unique Queens board for "${seed}"`);
}

/* -------------------------------------------------------------------------- */
/*  Checking a traveller's grid                                               */
/* -------------------------------------------------------------------------- */

/**
 * Every crown that breaks a rule, as cell indices.
 *
 * Rows, columns, regions and touching pairs are all pairwise violations, so one
 * double loop covers them: a line or region with two crowns flags both, and a
 * diagonal neighbour flags its two cells. Marked (`x`) cells are notes and can
 * never be wrong.
 */
export function queensConflicts(cells: QueensCell[], puzzle: QueensPuzzle): number[] {
  const { size, regions } = puzzle;
  const crowns: number[] = [];

  for (let index = 0; index < size * size; index += 1) {
    if (cells[index] === "crown") crowns.push(index);
  }

  const flagged = new Set<number>();

  for (let first = 0; first < crowns.length; first += 1) {
    for (let second = first + 1; second < crowns.length; second += 1) {
      const a = crowns[first];
      const b = crowns[second];
      const sameRow = Math.floor(a / size) === Math.floor(b / size);
      const sameColumn = a % size === b % size;
      const sameRegion = regions[a] === regions[b];

      if (sameRow || sameColumn || sameRegion || touching(a, b, size)) {
        flagged.add(a);
        flagged.add(b);
      }
    }
  }

  return [...flagged].sort((a, b) => a - b);
}

/** True only for a complete grid that obeys every rule. */
export function isQueensSolved(cells: QueensCell[], puzzle: QueensPuzzle): boolean {
  const { size, regions } = puzzle;
  if (cells.length < size * size) return false;

  const crowns: number[] = [];
  for (let index = 0; index < size * size; index += 1) {
    if (cells[index] === "crown") crowns.push(index);
  }

  // One crown per row is already a count check: `size` crowns in `size` rows,
  // each row holding at most one (or `queensConflicts` would flag it).
  if (crowns.length !== size) return false;
  if (queensConflicts(cells, puzzle).length > 0) return false;

  const rows = new Set(crowns.map((index) => Math.floor(index / size)));
  const columns = new Set(crowns.map((index) => index % size));
  const usedRegions = new Set(crowns.map((index) => regions[index]));

  return rows.size === size && columns.size === size && usedRegions.size === size;
}

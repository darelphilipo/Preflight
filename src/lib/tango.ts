/**
 * T10a-a — Tango, the calm six-by-six sun/moon logic puzzle.
 *
 * A Tango board is a grid of Suns and Moons with three rules:
 *
 *  1. every row and every column holds an equal number of Suns and Moons,
 *  2. no three identical symbols sit next to each other in a line,
 *  3. a few neighbour marks (`=` same, `x` different) pin pairs of cells.
 *
 * A handful of cells are pre-filled (and locked). They are not decoration: the
 * three rules alone are symmetric under swapping Suns and Moons, so *every*
 * board without a fixed cell has two mirror answers. One given is enough to
 * break that symmetry, and the generator keeps checking until exactly one
 * solution remains.
 *
 * Everything here is **pure**: no React, no Dexie, no network. That keeps the
 * generator and the rule checker provable in Node (see `e2e/tango.spec.ts`)
 * without a browser, and lets the UI stay a thin renderer.
 *
 * Boards are generated from a text seed (the date, or "new board" + counter) so
 * the same seed always rebuilds the same puzzle — a reload, a second device or a
 * regression test all see one deterministic board. Every generated board is
 * verified to have exactly one solution before it is handed out, because a
 * puzzle with two answers is a guessing game, not a logic puzzle.
 */

export type TangoSymbol = "sun" | "moon";
export type TangoCell = TangoSymbol | null;
export type TangoConstraintKind = "same" | "different";

/** The board is square; the rules only make sense on an even grid. */
export const TANGO_SIZE = 6;
export const TANGO_CELLS = TANGO_SIZE * TANGO_SIZE;
/** Suns (and Moons) per row and per column. */
export const TANGO_HALF = TANGO_SIZE / 2;

export interface TangoConstraint {
  /** Left cell of a horizontal pair, or top cell of a vertical pair. */
  a: number;
  /** Right cell of a horizontal pair, or bottom cell of a vertical pair. */
  b: number;
  kind: TangoConstraintKind;
}

/** A pre-filled, locked cell. */
export interface TangoGiven {
  index: number;
  value: TangoSymbol;
}

export interface TangoPuzzle {
  /** Stable id for persistence, e.g. `tango-2026-11-30`. */
  id: string;
  seed: string;
  size: number;
  givens: TangoGiven[];
  constraints: TangoConstraint[];
  /** The one accepted answer. Kept so the UI can reveal it and tests can check it. */
  solution: TangoSymbol[];
}

/** The rules, in the traveller's words. */
export const TANGO_RULES = [
  "Each row and column needs three Suns and three Moons.",
  "Never three of the same symbol in a row.",
  "Respect every = and x between neighbours.",
  "Fixed cells cannot be changed.",
] as const;

/* -------------------------------------------------------------------------- */
/*  Deterministic randomness                                                   */
/* -------------------------------------------------------------------------- */

/** FNV-1a — a tiny, stable string hash so a seed is a real seed. */
export function hashSeed(seed: string): number {
  let hash = 2166136261 >>> 0;

  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }

  return hash >>> 0;
}

/** Mulberry32: small, fast and identical on every device. */
export function createSeededRandom(seed: string): () => number {
  let state = hashSeed(seed) || 1;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: T[], random: () => number): T[] {
  const next = [...items];

  for (let index = next.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [next[index], next[swap]] = [next[swap], next[index]];
  }

  return next;
}

/** `tango-2026-11-30` — the daily board's stable id. */
export function tangoDateSeed(date: Date = new Date()): string {
  return `tango-${date.toISOString().slice(0, 10)}`;
}

/* -------------------------------------------------------------------------- */
/*  Generating a solved grid                                                   */
/* -------------------------------------------------------------------------- */

const SUN = 1;
const MOON = 0;

/** Every legal row: an equal split with no three identical neighbours. */
function legalRows(size: number): number[][] {
  const rows: number[][] = [];
  const total = 1 << size;

  for (let mask = 0; mask < total; mask += 1) {
    let suns = 0;
    let moons = 0;
    let triple = false;
    let previous: number | null = null;
    let run = 0;
    const row: number[] = [];

    for (let column = 0; column < size; column += 1) {
      const value = (mask >> column) & 1;
      row.push(value);
      if (value === SUN) suns += 1;
      else moons += 1;

      if (value === previous) {
        run += 1;
        if (run >= 3) triple = true;
      } else {
        previous = value;
        run = 1;
      }
    }

    if (!triple && suns === size / 2 && moons === size / 2) rows.push(row);
  }

  return rows;
}

/**
 * Build one complete, rule-abiding grid by stacking legal rows.
 *
 * Column balance and vertical triples are checked as each row lands, so the
 * search never wanders into a dead board.
 */
function buildSolvedGrid(size: number, random: () => number): TangoSymbol[] | null {
  const half = size / 2;
  const patterns = shuffle(legalRows(size), random);
  const grid: number[] = new Array(size * size).fill(-1);
  const columnSuns = new Array<number>(size).fill(0);

  const place = (rowIndex: number): boolean => {
    if (rowIndex === size) return true;

    for (const pattern of shuffle(patterns, random)) {
      let ok = true;

      for (let column = 0; column < size; column += 1) {
        const value = pattern[column];
        const suns = columnSuns[column] + (value === SUN ? 1 : 0);
        const moons = rowIndex + 1 - suns;

        // Column balance, and enough rows left to still reach half.
        if (suns > half || moons > half) ok = false;
        if (suns + (size - rowIndex - 1) < half) ok = false;

        // Vertical triple.
        if (ok && rowIndex >= 2) {
          const above1 = grid[(rowIndex - 1) * size + column];
          const above2 = grid[(rowIndex - 2) * size + column];
          if (above1 === value && above2 === value) ok = false;
        }

        if (!ok) break;
      }

      if (!ok) continue;

      for (let column = 0; column < size; column += 1) {
        grid[rowIndex * size + column] = pattern[column];
        if (pattern[column] === SUN) columnSuns[column] += 1;
      }

      if (place(rowIndex + 1)) return true;

      for (let column = 0; column < size; column += 1) {
        grid[rowIndex * size + column] = -1;
        if (pattern[column] === SUN) columnSuns[column] -= 1;
      }
    }

    return false;
  };

  if (!place(0)) return null;

  return grid.map((value) => (value === SUN ? "sun" : "moon"));
}

/* -------------------------------------------------------------------------- */
/*  Solving / counting                                                         */
/* -------------------------------------------------------------------------- */

type Neighbour = { index: number; kind: TangoConstraintKind };

function neighbourMap(size: number, constraints: TangoConstraint[]): Neighbour[][] {
  const map: Neighbour[][] = Array.from({ length: size * size }, () => []);

  for (const { a, b, kind } of constraints) {
    if (a < 0 || b < 0 || a >= size * size || b >= size * size) continue;
    map[a].push({ index: b, kind });
    map[b].push({ index: a, kind });
  }

  return map;
}

function relationHolds(left: number, right: number, kind: TangoConstraintKind): boolean {
  return kind === "same" ? left === right : left !== right;
}

/**
 * Count the board's solutions, stopping at `limit`.
 *
 * Depth-first over the cells with balance, triple, given and neighbour pruning.
 * Six by six is tiny, so a uniqueness check is a few milliseconds even on a
 * phone.
 */
export function countTangoSolutions(
  constraints: TangoConstraint[],
  options: { size?: number; limit?: number; givens?: TangoGiven[] } = {}
): number {
  const size = options.size ?? TANGO_SIZE;
  const limit = options.limit ?? 2;
  const half = size / 2;
  const neighbours = neighbourMap(size, constraints);
  const fixed = new Int8Array(size * size).fill(-1);
  for (const given of options.givens ?? []) {
    if (given.index >= 0 && given.index < size * size) {
      fixed[given.index] = given.value === "sun" ? SUN : MOON;
    }
  }
  const cells = new Int8Array(size * size).fill(-1);
  const rowSuns = new Int8Array(size);
  const columnSuns = new Int8Array(size);
  let solutions = 0;

  const assign = (index: number): void => {
    if (index === size * size) {
      solutions += 1;
      return;
    }

    const row = Math.floor(index / size);
    const column = index % size;
    const rowsLeftAfter = size - 1 - row;
    const candidates = fixed[index] === -1 ? [SUN, MOON] : [fixed[index]];

    for (const value of candidates) {
      const suns = rowSuns[row] + (value === SUN ? 1 : 0);
      const moons = column + 1 - suns;

      if (suns > half || moons > half) continue;
      if (suns + (size - 1 - column) < half) continue;

      const columnSunCount = columnSuns[column] + (value === SUN ? 1 : 0);
      const columnMoonCount = row + 1 - columnSunCount;

      if (columnSunCount > half || columnMoonCount > half) continue;
      if (columnSunCount + rowsLeftAfter < half) continue;

      if (column >= 2 && cells[index - 1] === value && cells[index - 2] === value) continue;
      if (
        row >= 2 &&
        cells[index - size] === value &&
        cells[index - 2 * size] === value
      ) {
        continue;
      }

      let consistent = true;
      for (const neighbour of neighbours[index]) {
        const other = cells[neighbour.index];
        if (other === -1) continue;
        if (!relationHolds(value, other, neighbour.kind)) {
          consistent = false;
          break;
        }
      }
      if (!consistent) continue;

      cells[index] = value;
      if (value === SUN) {
        rowSuns[row] += 1;
        columnSuns[column] += 1;
      }

      assign(index + 1);

      cells[index] = -1;
      if (value === SUN) {
        rowSuns[row] -= 1;
        columnSuns[column] -= 1;
      }

      if (solutions >= limit) return;
    }
  };

  assign(0);
  return solutions;
}

/* -------------------------------------------------------------------------- */
/*  Generating a puzzle                                                        */
/* -------------------------------------------------------------------------- */

function allEdges(size: number): { a: number; b: number }[] {
  const edges: { a: number; b: number }[] = [];

  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column < size; column += 1) {
      const index = row * size + column;
      if (column + 1 < size) edges.push({ a: index, b: index + 1 });
      if (row + 1 < size) edges.push({ a: index, b: index + size });
    }
  }

  return edges;
}

/**
 * Generate a date-seeded Tango board with exactly one solution.
 *
 * Strategy: build a solved grid, lock a few of its cells (breaking the Sun/Moon
 * mirror symmetry), then reveal neighbour marks one at a time — in seeded
 * order — until only that grid survives. A final greedy pass drops marks that
 * turned out to be redundant, so the board carries the fewest hints that still
 * leave a single answer.
 */
export function generateTangoPuzzle(seed: string): TangoPuzzle {
  const random = createSeededRandom(seed);
  const solution = buildSolvedGrid(TANGO_SIZE, random) ?? fallbackSolution();
  const valueAt = (index: number) => (solution[index] === "sun" ? SUN : MOON);

  // Three fixed cells across different rows/columns: enough to break the mirror
  // answer without handing over a third of the board.
  const givens: TangoGiven[] = shuffle(
    Array.from({ length: TANGO_CELLS }, (_, index) => index),
    random
  )
    .slice(0, 3)
    .sort((left, right) => left - right)
    .map((index) => ({ index, value: solution[index] }));

  const candidates = shuffle(allEdges(TANGO_SIZE), random).map(({ a, b }) => ({
    a,
    b,
    kind: (valueAt(a) === valueAt(b) ? "same" : "different") as TangoConstraintKind,
  }));

  const constraints: TangoConstraint[] = [];

  for (const candidate of candidates) {
    constraints.push(candidate);
    if (countTangoSolutions(constraints, { givens }) === 1) break;
  }

  // Trim hints that are not needed for uniqueness — a calmer board.
  for (let index = constraints.length - 1; index >= 0; index -= 1) {
    const without = constraints.filter((_, position) => position !== index);
    if (countTangoSolutions(without, { givens }) === 1) constraints.splice(index, 1);
  }

  return {
    id: seed,
    seed,
    size: TANGO_SIZE,
    givens,
    constraints,
    solution,
  };
}

/**
 * A hand-checked board used only if the search ever fails (it does not, but a
 * puzzle screen must never render an empty grid).
 */
function fallbackSolution(): TangoSymbol[] {
  return [
    "sun", "sun", "moon", "moon", "sun", "moon",
    "moon", "moon", "sun", "sun", "moon", "sun",
    "sun", "moon", "moon", "sun", "moon", "sun",
    "moon", "sun", "sun", "moon", "sun", "moon",
    "sun", "moon", "sun", "moon", "moon", "sun",
    "moon", "sun", "moon", "sun", "sun", "moon",
  ];
}

/* -------------------------------------------------------------------------- */
/*  Checking a board the traveller is filling in                               */
/* -------------------------------------------------------------------------- */

/**
 * Every cell that currently breaks a rule.
 *
 * Counts and triples mark the whole offending line, because the traveller needs
 * to see *which* line is wrong rather than guess from one cell. A broken `=`/`x`
 * marks just its two cells, and a fixed cell that was overwritten is flagged too.
 */
export function tangoConflicts(
  cells: TangoCell[],
  puzzle: Pick<TangoPuzzle, "constraints" | "givens"> & { size?: number }
): number[] {
  const size = puzzle.size ?? TANGO_SIZE;
  const constraints = puzzle.constraints ?? [];
  const conflicts = new Set<number>();
  const half = size / 2;

  const markLine = (indices: number[]) => {
    for (const index of indices) conflicts.add(index);
  };

  for (const given of puzzle.givens ?? []) {
    if (cells[given.index] && cells[given.index] !== given.value) conflicts.add(given.index);
  }

  for (let row = 0; row < size; row += 1) {
    const indices = Array.from({ length: size }, (_, column) => row * size + column);
    const suns = indices.filter((index) => cells[index] === "sun").length;
    const moons = indices.filter((index) => cells[index] === "moon").length;

    if (suns > half || moons > half) markLine(indices);

    for (let column = 0; column + 2 < size; column += 1) {
      const [a, b, c] = [indices[column], indices[column + 1], indices[column + 2]];
      const value = cells[a];
      if (value && value === cells[b] && value === cells[c]) markLine([a, b, c]);
    }
  }

  for (let column = 0; column < size; column += 1) {
    const indices = Array.from({ length: size }, (_, row) => row * size + column);
    const suns = indices.filter((index) => cells[index] === "sun").length;
    const moons = indices.filter((index) => cells[index] === "moon").length;

    if (suns > half || moons > half) markLine(indices);

    for (let row = 0; row + 2 < size; row += 1) {
      const [a, b, c] = [indices[row], indices[row + 1], indices[row + 2]];
      const value = cells[a];
      if (value && value === cells[b] && value === cells[c]) markLine([a, b, c]);
    }
  }

  for (const { a, b, kind } of constraints) {
    const left = cells[a];
    const right = cells[b];
    if (!left || !right) continue;
    if (!relationHolds(left === "sun" ? SUN : MOON, right === "sun" ? SUN : MOON, kind)) {
      conflicts.add(a);
      conflicts.add(b);
    }
  }

  return [...conflicts].sort((left, right) => left - right);
}

/** True only when every cell is filled and no rule is broken. */
export function isTangoSolved(
  cells: TangoCell[],
  puzzle: Pick<TangoPuzzle, "constraints" | "givens"> & { size?: number }
): boolean {
  const size = puzzle.size ?? TANGO_SIZE;
  if (cells.length !== size * size) return false;
  if (cells.some((cell) => cell === null)) return false;
  return tangoConflicts(cells, puzzle).length === 0;
}

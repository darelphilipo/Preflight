import { db, type PuzzleStateRow } from "../db/preflightDb";
import {
  TANGO_CELLS,
  TANGO_SIZE,
  type TangoCell,
  type TangoPuzzle,
  type TangoSymbol,
} from "./tango";
import { QUEENS_SIZE, type QueensCell, type QueensPuzzle } from "./queens";

/**
 * T10a-a / T10b-a / T10c-a — on-device puzzle progress.
 *
 * A puzzle is played for two minutes on a plane, so its board has to survive a
 * reload and a screen lock exactly like a story's scroll position does. The row
 * is one tiny string per board keyed by puzzle id, which keeps Dexie writes
 * cheap and makes the stored shape readable in devtools.
 *
 * Each puzzle owns its own alphabet (Tango: `.`/`s`/`m`, Queens: `.`/`x`/`q`,
 * Word: guesses joined by `|`, encoded by `./wordPuzzle`), but they share one
 * writer: `savePuzzleState()` stores whatever board string the board component
 * hands it. Every read/write degrades gracefully — blocked storage means the
 * board lives for this session only, never a crash on the Puzzles screen.
 *
 * The Word codec deliberately lives in `./wordPuzzle` rather than here: this
 * module is imported by the Tango and Queens boards, and reaching back for the
 * Word engine would drag the 13 KB dictionary into every edition.
 */

/** One row per puzzle type. */
export const TANGO_PUZZLE_ID = "tango";
export const QUEENS_PUZZLE_ID = "queens";
export const WORD_PUZZLE_ID = "word";

const EMPTY = ".";
const SUN_CODE = "s";
const MOON_CODE = "m";
const MARK_CODE = "x";
const CROWN_CODE = "q";

function codeOf(symbol: TangoSymbol): string {
  return symbol === "sun" ? SUN_CODE : MOON_CODE;
}

function symbolOf(code: string): TangoCell {
  if (code === SUN_CODE) return "sun";
  if (code === MOON_CODE) return "moon";
  return null;
}

/** `sun, null, moon…` → `"s.m…"` — always exactly `size * size` characters. */
export function encodeTangoBoard(cells: TangoCell[], size: number = TANGO_SIZE): string {
  const board = Array.from({ length: size * size }, (_, index) => {
    const cell = cells[index];
    return cell ? codeOf(cell) : EMPTY;
  });

  return board.join("");
}

/** The inverse, tolerant of a short/hand-edited row: anything odd reads as empty. */
export function decodeTangoBoard(
  raw: string | null | undefined,
  size: number = TANGO_SIZE
): TangoCell[] {
  const source = typeof raw === "string" ? raw : "";

  return Array.from({ length: size * size }, (_, index) => symbolOf(source[index] ?? EMPTY));
}

/** A fresh board: the puzzle's fixed cells are already filled in. */
export function boardFromPuzzle(puzzle: TangoPuzzle): TangoCell[] {
  const cells: TangoCell[] = new Array(TANGO_CELLS).fill(null);
  for (const given of puzzle.givens) cells[given.index] = given.value;
  return cells;
}

function queensCodeOf(cell: QueensCell): string {
  if (cell === "crown") return CROWN_CODE;
  if (cell === "mark") return MARK_CODE;
  return EMPTY;
}

function queensCellOf(code: string): QueensCell {
  if (code === CROWN_CODE) return "crown";
  if (code === MARK_CODE) return "mark";
  return null;
}

/** `crown, mark, null…` → `"qx.…"` — always exactly `size * size` characters. */
export function encodeQueensBoard(cells: QueensCell[], size: number = QUEENS_SIZE): string {
  return Array.from({ length: size * size }, (_, index) => queensCodeOf(cells[index] ?? null)).join("");
}

/** The inverse, tolerant of a short/hand-edited row: anything odd reads as empty. */
export function decodeQueensBoard(
  raw: string | null | undefined,
  size: number = QUEENS_SIZE
): QueensCell[] {
  const source = typeof raw === "string" ? raw : "";

  return Array.from({ length: size * size }, (_, index) =>
    queensCellOf(source[index] ?? EMPTY)
  );
}

/**
 * A fresh Queens board: no givens, only the traveller's own notes and crowns.
 *
 * (The colour regions are part of the puzzle, not the grid, so they are rebuilt
 * from the stored seed instead of being stored again.)
 */
export function queensBoardFromPuzzle(puzzle: QueensPuzzle): QueensCell[] {
  return new Array<QueensCell>(puzzle.size * puzzle.size).fill(null);
}

export async function loadPuzzleState(id: string): Promise<PuzzleStateRow | null> {
  try {
    return (await db.puzzles.get(id)) ?? null;
  } catch {
    return null;
  }
}

/**
 * Save the board after a tap.
 *
 * `startedAt` is preserved across saves so the UI can tell a resumed board from
 * a brand-new one, and `solved` is stored rather than re-derived on load: the
 * rules that decide "solved" live in the puzzle's own engine module, not in the
 * database. The board string is encoded by the caller (`encodeTangoBoard()` /
 * `encodeQueensBoard()`), so this writer never needs to know the puzzle type.
 */
export async function savePuzzleState({
  id,
  seed,
  board,
  solved,
  now = Date.now(),
}: {
  id: string;
  seed: string;
  board: string;
  solved: boolean;
  now?: number;
}): Promise<PuzzleStateRow | null> {
  const existing = await loadPuzzleState(id);
  const row: PuzzleStateRow = {
    id,
    seed,
    board,
    solved,
    startedAt: existing?.startedAt ?? now,
    updatedAt: now,
  };

  try {
    await db.puzzles.put(row);
    return row;
  } catch {
    return null;
  }
}

/** Forget one board (a fresh "New board" replaces it anyway, this is for resets). */
export async function clearPuzzleState(id: string): Promise<void> {
  try {
    await db.puzzles.delete(id);
  } catch {
    // Blocked storage: nothing was stored to begin with.
  }
}

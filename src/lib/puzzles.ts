import { db, type PuzzleStateRow } from "../db/preflightDb";
import {
  TANGO_CELLS,
  TANGO_SIZE,
  type TangoCell,
  type TangoPuzzle,
  type TangoSymbol,
} from "./tango";

/**
 * T10a-a — on-device puzzle progress.
 *
 * A puzzle is played for two minutes on a plane, so its board has to survive a
 * reload and a screen lock exactly like a story's scroll position does. The row
 * is one tiny string per board (`.`, `s`, `m`) keyed by puzzle id, which keeps
 * Dexie writes cheap and makes the stored shape readable in devtools.
 *
 * Every read/write degrades gracefully: blocked storage means the board lives
 * for this session only, never a crash on the Puzzles screen.
 */

/** One row per puzzle type — Tango is the first. */
export const TANGO_PUZZLE_ID = "tango";

const EMPTY = ".";
const SUN_CODE = "s";
const MOON_CODE = "m";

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
 * rules that decide "solved" live in `lib/tango.ts`, not in the database.
 */
export async function savePuzzleState({
  id,
  seed,
  cells,
  solved,
  now = Date.now(),
}: {
  id: string;
  seed: string;
  cells: TangoCell[];
  solved: boolean;
  now?: number;
}): Promise<PuzzleStateRow | null> {
  const existing = await loadPuzzleState(id);
  const row: PuzzleStateRow = {
    id,
    seed,
    board: encodeTangoBoard(cells),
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

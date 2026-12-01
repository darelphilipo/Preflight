import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Crown, RotateCcw, Shuffle, Undo2, X } from "lucide-react";
import { trackEvent } from "../../lib/analytics";
import {
  QUEENS_RULES,
  QUEENS_SIZE,
  generateQueensPuzzle,
  isQueensSolved,
  queensConflicts,
  queensDateSeed,
  type QueensCell,
  type QueensPuzzle as QueensBoard,
} from "../../lib/queens";
import {
  QUEENS_PUZZLE_ID,
  decodeQueensBoard,
  encodeQueensBoard,
  loadPuzzleState,
  queensBoardFromPuzzle,
  savePuzzleState,
} from "../../lib/puzzles";
import { useTheme } from "../../lib/useTheme";

/**
 * T10b-b — the Queens board on screen.
 *
 * Every legal question is asked of `src/lib/queens.ts` (T10b-a); this file only
 * owns taps, the undo stack, the size switch and the Dexie round-trip. A tap
 * cycles empty → note → crown → empty, and the receipt fires once per board.
 *
 * Regions are painted with the Okabe–Ito palette, which stays distinguishable
 * for the common forms of colour blindness, and every region boundary is drawn
 * as a solid edge — so the map reads without relying on hue alone. The fills are
 * alpha-blended, and the alpha rises on the OLED theme, so the same colours stay
 * legible on paper-white, sepia and true black.
 */

const NEXT_SYMBOL: Record<string, QueensCell> = {
  empty: "mark",
  mark: "crown",
  crown: null,
};

const UNDO_DEPTH = 100;

/** Okabe–Ito: safe for deuteranopia, protanopia and tritanopia. */
const REGION_COLOURS = [
  "#0072b2",
  "#e69f00",
  "#009e73",
  "#cc79a7",
  "#56b4e9",
  "#d55e00",
  "#7f7f7f",
] as const;

/** Fill strength per cabin light; OLED needs a little more to read at all. */
const REGION_ALPHA = { light: 0.22, sepia: 0.28, oled: 0.44 } as const;

const REGION_BORDER_ALPHA = { light: 0.85, sepia: 0.85, oled: 0.9 } as const;

/**
 * Issue fix — subtle inner cell gridlines.
 *
 * Region borders alone leave a large block looking like one tap target, which
 * makes a 7 × 7 board (and the bigger 6 × 6 regions) hard to count across. A
 * one-pixel inset line per cell restores the grid without competing with the
 * 2px region boundaries, and the colour rises on Sepia and OLED so the line
 * survives every cabin light.
 */
const CELL_GRID_LINE = {
  light: "rgba(0, 0, 0, 0.12)",
  sepia: "rgba(80, 55, 25, 0.18)",
  oled: "rgba(255, 255, 255, 0.2)",
} as const;

function toRgba(hex: string, alpha: number): string {
  const value = hex.replace("#", "");
  const red = Number.parseInt(value.slice(0, 2), 16);
  const green = Number.parseInt(value.slice(2, 4), 16);
  const blue = Number.parseInt(value.slice(4, 6), 16);
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

function regionColour(region: number): string {
  return REGION_COLOURS[region % REGION_COLOURS.length];
}

function cellSymbol(cell: QueensCell): string {
  return cell ?? "empty";
}

/** A stored board knows its own size: it is always exactly `size × size` long. */
function sizeFromStoredBoard(board: string | undefined): number {
  return typeof board === "string" && board.length === 49 ? 7 : QUEENS_SIZE;
}

export default function QueensPuzzle() {
  const { theme } = useTheme();
  const [puzzle, setPuzzle] = useState<QueensBoard | null>(null);
  const [cells, setCells] = useState<QueensCell[]>(() => new Array(QUEENS_SIZE ** 2).fill(null));
  const [history, setHistory] = useState<QueensCell[][]>([]);
  const [moves, setMoves] = useState(0);
  const [resumed, setResumed] = useState(false);
  const [boardCount, setBoardCount] = useState(0);
  // Session facts, not render inputs: flipping them must never schedule a save.
  const played = useRef(false);
  const started = useRef(false);
  const completed = useRef(false);

  // Read the stored board first; a fresh device gets today's board.
  useEffect(() => {
    let cancelled = false;

    void (async () => {
      const stored = await loadPuzzleState(QUEENS_PUZZLE_ID);
      if (cancelled) return;

      const seed = stored?.seed || queensDateSeed();
      const size = sizeFromStoredBoard(stored?.board);
      const next = generateQueensPuzzle(seed, size);
      const decoded = stored
        ? decodeQueensBoard(stored.board, size)
        : queensBoardFromPuzzle(next);

      const counter = /^queens-new-(\d+)$/.exec(seed);

      setPuzzle(next);
      setCells(decoded);
      setResumed(Boolean(stored));
      setBoardCount(counter ? Number(counter[1]) : 0);
      completed.current = Boolean(stored?.solved);
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const solved = useMemo(
    () => (puzzle ? isQueensSolved(cells, puzzle) : false),
    [puzzle, cells]
  );

  const conflicts = useMemo(() => {
    if (!puzzle) return new Set<number>();
    return new Set(queensConflicts(cells, puzzle));
  }, [puzzle, cells]);

  // Persist after every real change — a reload or a screen lock resumes the grid.
  useEffect(() => {
    if (!puzzle || !played.current) return;
    void savePuzzleState({
      id: QUEENS_PUZZLE_ID,
      seed: puzzle.seed,
      board: encodeQueensBoard(cells, puzzle.size),
      solved,
    });
  }, [puzzle, cells, solved]);

  // The receipt fires once per board; a reload of a solved grid stays quiet.
  useEffect(() => {
    if (!puzzle || !solved || completed.current) return;

    completed.current = true;
    // Counts only — the region map and the crowns never leave the device.
    void trackEvent("puzzle_completed", {
      puzzle: "queens",
      regions: puzzle.size,
      moves,
    });
  }, [puzzle, solved, moves]);

  const handleTap = useCallback(
    (index: number) => {
      if (!puzzle) return;

      const next = NEXT_SYMBOL[cellSymbol(cells[index])] ?? null;
      const previous = cells;
      const nextCells = [...cells];
      nextCells[index] = next;

      setHistory((current) => [...current.slice(-(UNDO_DEPTH - 1)), previous]);
      setCells(nextCells);
      setMoves((current) => current + 1);

      if (!started.current) {
        started.current = true;
        played.current = true;
        void trackEvent("puzzle_started", {
          puzzle: "queens",
          regions: puzzle.size,
          moves: 0,
        });
      }
    },
    [cells, puzzle]
  );

  const handleUndo = useCallback(() => {
    setHistory((current) => {
      if (current.length === 0) return current;
      const previous = current[current.length - 1];
      setCells(previous);
      played.current = true;
      return current.slice(0, -1);
    });
  }, []);

  const handleReset = useCallback(() => {
    if (!puzzle) return;
    setHistory([]);
    setCells(queensBoardFromPuzzle(puzzle));
    played.current = true;
    completed.current = false;
  }, [puzzle]);

  const handleNewBoard = useCallback(() => {
    if (!puzzle) return;
    const counter = boardCount + 1;
    const next = generateQueensPuzzle(`queens-new-${counter}`, puzzle.size);

    setBoardCount(counter);
    setPuzzle(next);
    setCells(queensBoardFromPuzzle(next));
    setHistory([]);
    setMoves(0);
    setResumed(false);
    played.current = true;
    completed.current = false;
  }, [boardCount, puzzle]);

  const handleSize = useCallback(
    (size: number) => {
      if (!puzzle || puzzle.size === size) return;

      // The seed decides the board, so the same seed at a new size is a new,
      // equally reproducible board — no hidden state to persist.
      const next = generateQueensPuzzle(puzzle.seed, size);

      setPuzzle(next);
      setCells(queensBoardFromPuzzle(next));
      setHistory([]);
      setMoves(0);
      setResumed(false);
      played.current = true;
      completed.current = false;
    },
    [puzzle]
  );

  if (!puzzle) {
    return (
      <p role="status" data-testid="queens-loading" className="text-[0.85rem] text-muted">
        Drawing the regions…
      </p>
    );
  }

  const { size, regions } = puzzle;
  const fillAlpha = REGION_ALPHA[theme];
  const borderAlpha = REGION_BORDER_ALPHA[theme];
  const gridLine = CELL_GRID_LINE[theme];

  return (
    <div data-testid="queens-puzzle" className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <p className="eyebrow">
            Queens · {size} × {size}
          </p>
          <h3 className="mt-1 font-serif text-[1.15rem] leading-tight font-semibold">
            One crown per region
          </h3>
        </div>
        <p data-testid="queens-moves" className="text-[0.75rem] font-medium tabular-nums text-muted">
          {moves} {moves === 1 ? "move" : "moves"} · {size} regions
        </p>
      </div>

      <div
        role="group"
        aria-label="Board size"
        data-testid="queens-size-switch"
        className="flex gap-2"
      >
        {[6, 7].map((option) => {
          const active = option === size;
          return (
            <button
              key={option}
              type="button"
              data-testid={`queens-size-${option}`}
              aria-pressed={active}
              onClick={() => handleSize(option)}
              className={`inline-flex min-h-11 items-center rounded-full border px-4 text-[0.78rem] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                active
                  ? "border-accent/50 bg-accent/15 text-ink"
                  : "border-line bg-surface text-muted hover:bg-surface-2"
              }`}
            >
              {option} × {option}
            </button>
          );
        })}
        <span
          data-testid="queens-size-hint"
          className="self-center text-[0.75rem] text-muted"
        >
          {size === 6
            ? "6 × 6 is the calm one."
            : "7 × 7 — a little more to hold in mind."}
        </span>
      </div>

      <div
        role="group"
        aria-label="Queens board"
        data-testid="queens-board"
        data-size={size}
        className="grid w-full overflow-hidden rounded-xl border border-line bg-surface"
        style={{ gridTemplateColumns: `repeat(${size}, minmax(0, 1fr))` }}
      >
        {cells.map((cell, index) => {
          const row = Math.floor(index / size);
          const column = index % size;
          const region = regions[index];
          const conflict = conflicts.has(index);
          const symbol = cellSymbol(cell);
          const colour = regionColour(region);

          // Draw only the edges that face a different region, so each colour
          // block reads as one area instead of a painted-in grid.
          const top = row === 0 || regions[index - size] !== region;
          const bottom = row === size - 1 || regions[index + size] !== region;
          const left = column === 0 || regions[index - 1] !== region;
          const right = column === size - 1 || regions[index + 1] !== region;

          return (
            <button
              key={index}
              type="button"
              data-testid={`queens-cell-${index}`}
              data-symbol={symbol}
              data-region={region}
              data-conflict={conflict ? "true" : "false"}
              data-gridline="true"
              aria-label={`Row ${row + 1}, column ${column + 1}: ${symbol}, region ${region + 1}${conflict ? ", breaks a rule" : ""}`}
              onClick={() => handleTap(index)}
              style={{
                backgroundColor: toRgba(colour, fillAlpha),
                borderColor: toRgba(colour, borderAlpha),
                borderTopWidth: top ? 2 : 0,
                borderBottomWidth: bottom ? 2 : 0,
                borderLeftWidth: left ? 2 : 0,
                borderRightWidth: right ? 2 : 0,
                boxShadow: `inset 0 0 0 1px ${gridLine}`,
              }}
              className={`grid aspect-square min-h-11 min-w-0 place-items-center border-solid transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${
                conflict ? "ring-2 ring-inset ring-rose-500" : ""
              }`}
            >
              {cell === "crown" && (
                <Crown
                  className={`size-5 ${conflict ? "text-rose-500" : "text-ink"}`}
                  strokeWidth={2.2}
                  aria-hidden
                />
              )}
              {cell === "mark" && <X className="size-4 text-muted" strokeWidth={2.4} aria-hidden />}
            </button>
          );
        })}
      </div>

      {solved ? (
        <p
          role="status"
          data-testid="queens-solved"
          className="rounded-xl border border-accent/40 bg-accent/10 px-4 py-3 text-[0.85rem] leading-relaxed font-medium text-ink"
        >
          Solved — one crown in every row, column and region, and none touching.
        </p>
      ) : (
        <p className="text-[0.78rem] leading-relaxed text-muted">
          Tap a cell to cycle note → crown → empty. Colour blocks are the regions.
        </p>
      )}

      {resumed && !solved && moves === 0 && (
        <p data-testid="queens-resumed" className="text-[0.75rem] leading-relaxed text-muted">
          Your board was saved on this device — carry on where you left off.
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          data-testid="queens-undo"
          onClick={handleUndo}
          disabled={history.length === 0}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-surface px-4 text-[0.8rem] font-semibold text-ink transition-colors enabled:hover:bg-surface-2 disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <Undo2 className="size-4" aria-hidden />
          Undo
        </button>
        <button
          type="button"
          data-testid="queens-reset"
          onClick={handleReset}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-surface px-4 text-[0.8rem] font-semibold text-ink transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <RotateCcw className="size-4" aria-hidden />
          Reset
        </button>
        <button
          type="button"
          data-testid="queens-new-board"
          onClick={handleNewBoard}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-surface px-4 text-[0.8rem] font-semibold text-ink transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <Shuffle className="size-4" aria-hidden />
          New board
        </button>
      </div>

      <ul className="space-y-1 border-t border-line pt-3 text-[0.75rem] leading-relaxed text-muted">
        {QUEENS_RULES.map((rule) => (
          <li key={rule}>{rule}</li>
        ))}
      </ul>
    </div>
  );
}

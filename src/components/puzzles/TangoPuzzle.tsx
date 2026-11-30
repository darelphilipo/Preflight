import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Moon, RotateCcw, Shuffle, Sun, Undo2 } from "lucide-react";
import { trackEvent } from "../../lib/analytics";
import {
  TANGO_CELLS,
  TANGO_RULES,
  TANGO_SIZE,
  generateTangoPuzzle,
  isTangoSolved,
  tangoConflicts,
  tangoDateSeed,
  type TangoCell,
  type TangoPuzzle as TangoBoard,
  type TangoConstraintKind,
} from "../../lib/tango";
import {
  TANGO_PUZZLE_ID,
  boardFromPuzzle,
  decodeTangoBoard,
  encodeTangoBoard,
  loadPuzzleState,
  savePuzzleState,
} from "../../lib/puzzles";

/**
 * T10a-b — the Tango board on screen.
 *
 * The rules, the generator and the conflict checker already live in
 * `src/lib/tango.ts` (T10a-a), so this file is deliberately a thin renderer: it
 * owns the traveller's taps, the undo stack and the Dexie round-trip, and it
 * asks the engine every question about legality.
 *
 * Calm by design — no timer, no sound, no score. A tap cycles
 * empty → Sun → Moon → empty, fixed cells ignore taps, and a solved grid says so
 * once and then gets out of the way.
 */

const NEXT_SYMBOL: Record<string, TangoCell> = {
  empty: "sun",
  sun: "moon",
  moon: null,
};

const UNDO_DEPTH = 100;

/** Neighbour marks, keyed by the lower cell index first so both directions hit. */
function markKey(a: number, b: number): string {
  return a < b ? `${a}-${b}` : `${b}-${a}`;
}

function cellSymbol(cell: TangoCell): string {
  return cell ?? "empty";
}

export default function TangoPuzzle() {
  const [puzzle, setPuzzle] = useState<TangoBoard | null>(null);
  const [cells, setCells] = useState<TangoCell[]>(() => new Array(TANGO_CELLS).fill(null));
  const [history, setHistory] = useState<TangoCell[][]>([]);
  const [moves, setMoves] = useState(0);
  const [resumed, setResumed] = useState(false);
  const [boardCount, setBoardCount] = useState(0);
  // Refs, not state: these describe a session, and flipping them must never
  // schedule another render (or another save).
  const played = useRef(false);
  const started = useRef(false);
  const completed = useRef(false);

  // Load the stored board first; a fresh device gets today's board.
  useEffect(() => {
    let cancelled = false;

    void (async () => {
      const stored = await loadPuzzleState(TANGO_PUZZLE_ID);
      if (cancelled) return;

      const seed = stored?.seed || tangoDateSeed();
      const next = generateTangoPuzzle(seed);
      const decoded = stored ? decodeTangoBoard(stored.board) : boardFromPuzzle(next);

      // A fixed cell can never be overwritten, even by a hand-edited row.
      const merged = decoded.map((cell, index) => {
        const given = next.givens.find((entry) => entry.index === index);
        return given ? given.value : cell;
      });

      const counter = /^tango-new-(\d+)$/.exec(seed);

      setPuzzle(next);
      setCells(merged);
      setResumed(Boolean(stored));
      setBoardCount(counter ? Number(counter[1]) : 0);
      completed.current = Boolean(stored?.solved);
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const solved = useMemo(
    () => (puzzle ? isTangoSolved(cells, puzzle) : false),
    [puzzle, cells]
  );

  const conflicts = useMemo(() => {
    if (!puzzle) return new Set<number>();
    return new Set(tangoConflicts(cells, puzzle));
  }, [puzzle, cells]);

  const marks = useMemo(() => {
    const map = new Map<string, TangoConstraintKind>();
    for (const constraint of puzzle?.constraints ?? []) {
      map.set(markKey(constraint.a, constraint.b), constraint.kind);
    }
    return map;
  }, [puzzle]);

  const givenIndices = useMemo(
    () => new Set((puzzle?.givens ?? []).map((given) => given.index)),
    [puzzle]
  );

  // Persist after every real change — a reload or a screen lock resumes the grid.
  useEffect(() => {
    if (!puzzle || !played.current) return;
    void savePuzzleState({
      id: TANGO_PUZZLE_ID,
      seed: puzzle.seed,
      board: encodeTangoBoard(cells),
      solved,
    });
  }, [puzzle, cells, solved]);

  // The receipt fires once per board; a reload of a solved grid stays quiet.
  useEffect(() => {
    if (!puzzle || !solved || completed.current) return;

    completed.current = true;
    // Counts only — the grid itself never leaves the device.
    void trackEvent("puzzle_completed", {
      puzzle: "tango",
      givens: puzzle.givens.length,
      constraints: puzzle.constraints.length,
      moves,
    });
  }, [puzzle, solved, moves]);

  const handleTap = useCallback(
    (index: number) => {
      if (!puzzle || givenIndices.has(index)) return;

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
          puzzle: "tango",
          givens: puzzle.givens.length,
          constraints: puzzle.constraints.length,
          moves: 0,
        });
      }
    },
    [cells, givenIndices, puzzle]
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
    setCells(boardFromPuzzle(puzzle));
    played.current = true;
    completed.current = false;
  }, [puzzle]);

  const handleNewBoard = useCallback(() => {
    const counter = boardCount + 1;
    const next = generateTangoPuzzle(`tango-new-${counter}`);

    setBoardCount(counter);
    setPuzzle(next);
    setCells(boardFromPuzzle(next));
    setHistory([]);
    setMoves(0);
    setResumed(false);
    played.current = true;
    completed.current = false;
  }, [boardCount]);

  if (!puzzle) {
    return (
      <p role="status" data-testid="tango-loading" className="text-[0.85rem] text-muted">
        Setting up the board…
      </p>
    );
  }

  const tracks = Array.from({ length: TANGO_SIZE * 2 - 1 }, (_, index) =>
    index % 2 === 0 ? "minmax(0, 1fr)" : "0.32fr"
  ).join(" ");

  return (
    <div data-testid="tango-puzzle" className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <p className="eyebrow">Tango · 6 × 6</p>
          <h3 className="mt-1 font-serif text-[1.15rem] leading-tight font-semibold">Suns & Moons</h3>
        </div>
        <p data-testid="tango-moves" className="text-[0.72rem] font-medium tabular-nums text-muted">
          {moves} {moves === 1 ? "move" : "moves"} · {puzzle.givens.length} fixed
        </p>
      </div>

      <div
        role="group"
        aria-label="Tango board"
        data-testid="tango-board"
        className="grid w-full gap-0 rounded-xl border border-line bg-surface p-2 sm:p-3"
        style={{ gridTemplateColumns: tracks, gridTemplateRows: tracks }}
      >
        {cells.map((cell, index) => {
          const row = Math.floor(index / TANGO_SIZE);
          const column = index % TANGO_SIZE;
          const locked = givenIndices.has(index);
          const conflict = conflicts.has(index);
          const symbol = cellSymbol(cell);

          const tone = conflict
            ? "border-rose-500 bg-rose-500/10 text-rose-500"
            : locked
              ? "border-ink/60 bg-surface-2 text-ink"
              : cell === "sun"
                ? "border-accent/50 bg-accent/15 text-accent"
                : cell === "moon"
                  ? "border-line bg-surface-2 text-ink"
                  : "border-line bg-surface text-muted hover:bg-surface-2";

          return (
            <button
              key={index}
              type="button"
              data-testid={`tango-cell-${index}`}
              data-symbol={symbol}
              data-locked={locked ? "true" : "false"}
              data-conflict={conflict ? "true" : "false"}
              aria-label={`Row ${row + 1}, column ${column + 1}: ${symbol}${locked ? ", fixed" : ""}`}
              onClick={() => handleTap(index)}
              style={{ gridColumn: column * 2 + 1, gridRow: row * 2 + 1 }}
              className={`grid aspect-square min-h-11 min-w-0 place-items-center rounded-md border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${tone}`}
            >
              {cell === "sun" && <Sun className="size-5" strokeWidth={2.2} aria-hidden />}
              {cell === "moon" && <Moon className="size-5" strokeWidth={2.2} aria-hidden />}
            </button>
          );
        })}

        {/* One mark per neighbouring pair, drawn in the gutter between cells. */}
        {[...marks.entries()].map(([key, kind]) => {
          const [a, b] = key.split("-").map(Number);
          const horizontal = b === a + 1;
          const row = Math.floor(a / TANGO_SIZE);
          const column = a % TANGO_SIZE;

          return (
            <span
              key={key}
              aria-hidden
              data-testid={`tango-mark-${key}`}
              data-kind={kind}
              style={{
                gridColumn: horizontal ? column * 2 + 2 : column * 2 + 1,
                gridRow: horizontal ? row * 2 + 1 : row * 2 + 2,
              }}
              className="grid place-items-center text-[0.68rem] leading-none font-bold text-muted"
            >
              {kind === "same" ? "=" : "×"}
            </span>
          );
        })}
      </div>

      {solved ? (
        <p
          role="status"
          data-testid="tango-solved"
          className="rounded-xl border border-accent/40 bg-accent/10 px-4 py-3 text-[0.85rem] leading-relaxed font-medium text-ink"
        >
          Solved — every row, column and mark agrees. Nicely done.
        </p>
      ) : (
        <p className="text-[0.78rem] leading-relaxed text-muted">
          Tap a cell to cycle Sun → Moon → empty. Fixed cells cannot be changed.
        </p>
      )}

      {resumed && !solved && moves === 0 && (
        <p data-testid="tango-resumed" className="text-[0.75rem] leading-relaxed text-muted">
          Your board was saved on this device — carry on where you left off.
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          data-testid="tango-undo"
          onClick={handleUndo}
          disabled={history.length === 0}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-surface px-4 text-[0.8rem] font-semibold text-ink transition-colors enabled:hover:bg-surface-2 disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <Undo2 className="size-4" aria-hidden />
          Undo
        </button>
        <button
          type="button"
          data-testid="tango-reset"
          onClick={handleReset}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-surface px-4 text-[0.8rem] font-semibold text-ink transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <RotateCcw className="size-4" aria-hidden />
          Reset
        </button>
        <button
          type="button"
          data-testid="tango-new-board"
          onClick={handleNewBoard}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-surface px-4 text-[0.8rem] font-semibold text-ink transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <Shuffle className="size-4" aria-hidden />
          New board
        </button>
      </div>

      <ul className="space-y-1 border-t border-line pt-3 text-[0.75rem] leading-relaxed text-muted">
        {TANGO_RULES.map((rule) => (
          <li key={rule}>{rule}</li>
        ))}
      </ul>
    </div>
  );
}

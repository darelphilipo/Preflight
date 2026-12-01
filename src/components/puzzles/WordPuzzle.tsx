import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Delete, CornerDownLeft, Shuffle } from "lucide-react";
import { trackEvent } from "../../lib/analytics";
import {
  MAX_GUESSES,
  WORD_LENGTH,
  WORD_RULES,
  buildWordGuesses,
  createWordPuzzle,
  decodeWordGuesses,
  encodeWordGuesses,
  isValidGuess,
  keyboardStates,
  wordDateSeed,
  wordNewSeed,
  wordStatus,
  type LetterState,
  type WordPuzzle as WordBoard,
} from "../../lib/wordPuzzle";
import {
  WORD_PUZZLE_ID,
  loadPuzzleState,
  savePuzzleState,
} from "../../lib/puzzles";

/**
 * T10c-b — the Word board on screen.
 *
 * The dictionary, the two-pass scoring and the stored-guess codec already live in
 * `src/lib/wordPuzzle.ts` (T10c-a), so this file is deliberately a thin renderer:
 * it owns the typed row, the on-screen/physical keyboard and the Dexie round-trip,
 * and it asks the engine every question about legality.
 *
 * Calm by design — no timer, no sound, no score. Six rows of five, a receipt when
 * the word lands, and one gentle line when it does not. Marks never rely on
 * colour alone: every tile carries a glyph (✓ / ~ / ×) and the legend spells the
 * three states out in words, so the board reads in any cabin light.
 */

const KEY_ROWS = ["qwertyuiop", "asdfghjkl", "zxcvbnm"] as const;

const MARKER: Record<LetterState, string> = {
  correct: "✓",
  present: "~",
  absent: "×",
};

const TILE_TONE: Record<LetterState | "empty", string> = {
  correct: "border-2 border-accent bg-accent text-accent-ink",
  present: "border-2 border-dashed border-accent bg-accent/15 text-ink",
  absent: "border border-dotted border-line bg-surface-2 text-muted",
  empty: "border border-line bg-surface text-ink",
};

const KEY_TONE: Record<LetterState | "empty", string> = {
  correct: "border-2 border-accent bg-accent text-accent-ink",
  present: "border-2 border-dashed border-accent bg-accent/15 text-ink",
  absent: "border border-dotted border-line bg-surface-2 text-muted/70",
  empty: "border border-line bg-surface text-ink hover:bg-surface-2",
};

/** `keyboardStates()` has no opinion about unguessed letters; the UI says empty. */
function keyStateOf(
  states: Record<string, LetterState>,
  letter: string
): LetterState | "empty" {
  return states[letter] ?? "empty";
}

function isTypingField(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element) return false;

  const tag = element.tagName;
  return (
    element.isContentEditable ||
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT"
  );
}

export default function WordPuzzle() {
  const [puzzle, setPuzzle] = useState<WordBoard | null>(null);
  const [guesses, setGuesses] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [resumed, setResumed] = useState(false);
  const [boardCount, setBoardCount] = useState(0);
  // Session facts, not render inputs: flipping them must never schedule a save.
  const played = useRef(false);
  const started = useRef(false);
  const completed = useRef(false);
  const boardRef = useRef<HTMLDivElement | null>(null);

  // Every key tap hands focus back to the board, so the next physical keystroke
  // (Enter included) belongs to the game instead of re-activating the key that
  // happens to still be focused.
  const focusBoard = useCallback(() => {
    boardRef.current?.focus({ preventScroll: true });
  }, []);

  // Read the stored guesses first; a fresh device gets today's word.
  useEffect(() => {
    let cancelled = false;

    void (async () => {
      const stored = await loadPuzzleState(WORD_PUZZLE_ID);
      if (cancelled) return;

      const seed = stored?.seed || wordDateSeed();
      const next = createWordPuzzle(seed);
      const storedGuesses = stored ? decodeWordGuesses(stored.board) : [];
      const counter = /^word-new-(\d+)$/.exec(seed);

      setPuzzle(next);
      setGuesses(storedGuesses);
      setResumed(Boolean(stored));
      setBoardCount(counter ? Number(counter[1]) : 0);
      started.current = storedGuesses.length > 0;
      // A finished board (won or lost) is a receipt already sent: a reload must
      // never queue it a second time.
      completed.current = wordStatus(storedGuesses, next.answer) !== "playing";
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const status = useMemo(
    () => (puzzle ? wordStatus(guesses, puzzle.answer) : "playing"),
    [puzzle, guesses]
  );

  const rows = useMemo(
    () => (puzzle ? buildWordGuesses(guesses, puzzle.answer) : []),
    [puzzle, guesses]
  );

  const keyStates = useMemo(() => keyboardStates(rows), [rows]);

  // The traveller just tapped "Play Word": hand the board the keyboard so a
  // physical Enter/letter goes to the game, not to the toggle that opened it.
  useEffect(() => {
    if (!puzzle) return;
    focusBoard();
  }, [puzzle, focusBoard]);

  // Persist after every accepted guess — a reload or a screen lock resumes the
  // exact rows. Only the guesses are stored; the answer is rebuilt from the seed.
  useEffect(() => {
    if (!puzzle || !played.current) return;
    void savePuzzleState({
      id: WORD_PUZZLE_ID,
      seed: puzzle.seed,
      board: encodeWordGuesses(guesses),
      solved: status === "won",
    });
  }, [puzzle, guesses, status]);

  // The receipt fires once per board, whether the word landed or the sixth
  // guess was spent; a reload of a finished board stays quiet.
  useEffect(() => {
    if (!puzzle || status === "playing" || completed.current) return;

    completed.current = true;
    // Counts only — neither the word nor the guesses ever leave the device.
    void trackEvent("puzzle_completed", {
      puzzle: "word",
      guesses: guesses.length,
      solved: status === "won",
    });
  }, [puzzle, status, guesses.length]);

  const append = useCallback(
    (letter: string) => {
      if (!puzzle || wordStatus(guesses, puzzle.answer) !== "playing") return;

      setDraft((current) => (current.length >= WORD_LENGTH ? current : current + letter));
      setMessage(null);

      if (!started.current) {
        started.current = true;
        played.current = true;
        void trackEvent("puzzle_started", {
          puzzle: "word",
          guesses: guesses.length,
          solved: false,
        });
      }
    },
    [guesses, puzzle]
  );

  const backspace = useCallback(() => {
    setDraft((current) => current.slice(0, -1));
    setMessage(null);
  }, []);

  const submit = useCallback(() => {
    if (!puzzle || wordStatus(guesses, puzzle.answer) !== "playing") return;

    if (draft.length < WORD_LENGTH) {
      setMessage("Five letters, please.");
      return;
    }

    if (!isValidGuess(draft)) {
      setMessage("Not in this dictionary.");
      return;
    }

    played.current = true;
    setMessage(null);
    setGuesses((current) => [...current, draft]);
    setDraft("");
  }, [draft, guesses, puzzle]);

  // Desktop: the physical keyboard is the natural way to play. A focused input
  // (the edition search bar) keeps its own keys, and Enter on a focused control
  // is left to that control so a tabbed-to key never submits twice.
  useEffect(() => {
    if (!puzzle) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTypingField(event.target)) return;

      const tag = (event.target as HTMLElement | null)?.tagName ?? "";

      if (event.key === "Enter") {
        if (tag === "BUTTON" || tag === "A") return;
        event.preventDefault();
        submit();
        return;
      }

      if (event.key === "Backspace") {
        event.preventDefault();
        backspace();
        return;
      }

      if (/^[a-zA-Z]$/.test(event.key)) {
        event.preventDefault();
        append(event.key.toLowerCase());
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [append, backspace, puzzle, submit]);

  const handleNewWord = useCallback(() => {
    const counter = boardCount + 1;
    const seed = wordNewSeed(counter);
    const next = createWordPuzzle(seed);

    setBoardCount(counter);
    setPuzzle(next);
    setGuesses([]);
    setDraft("");
    setMessage(null);
    setResumed(false);
    played.current = false;
    started.current = false;
    completed.current = false;

    // The fresh board is stored straight away, so a reload does not resurrect
    // the word that was just retired.
    void savePuzzleState({ id: WORD_PUZZLE_ID, seed, board: "", solved: false });
    focusBoard();
  }, [boardCount, focusBoard]);

  if (!puzzle) {
    return (
      <p role="status" data-testid="word-loading" className="text-[0.85rem] text-muted">
        Setting up the board…
      </p>
    );
  }

  const draftRow = guesses.length;

  return (
    <div data-testid="word-puzzle" className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <p className="eyebrow">Word · 5 letters</p>
          <h3 className="mt-1 font-serif text-[1.15rem] leading-tight font-semibold">
            Five in six
          </h3>
        </div>
        <p data-testid="word-guesses" className="text-[0.75rem] font-medium tabular-nums text-muted">
          {guesses.length} of {MAX_GUESSES} guesses
        </p>
      </div>

      <div
        ref={boardRef}
        role="group"
        aria-label="Word board"
        tabIndex={-1}
        data-testid="word-board"
        className="grid w-full gap-1.5 outline-none sm:gap-2"
        style={{
          gridTemplateColumns: `repeat(${WORD_LENGTH}, minmax(0, 1fr))`,
          gridTemplateRows: `repeat(${MAX_GUESSES}, minmax(0, 1fr))`,
        }}
      >
        {Array.from({ length: MAX_GUESSES * WORD_LENGTH }, (_, index) => {
          const row = Math.floor(index / WORD_LENGTH);
          const column = index % WORD_LENGTH;
          const scored = rows[row];
          const letter = scored ? scored.word[column] : row === draftRow ? (draft[column] ?? "") : "";
          const state: LetterState | "empty" = scored ? (scored.marks[column] ?? "empty") : "empty";

          return (
            <div
              key={index}
              data-testid={`word-cell-${row}-${column}`}
              data-state={state}
              data-letter={letter}
              role="img"
              aria-label={
                letter
                  ? `${letter.toUpperCase()}, ${state === "empty" ? "not submitted" : state}`
                  : `Row ${row + 1}, column ${column + 1}, empty`
              }
              className={`relative grid aspect-square min-h-11 min-w-0 place-items-center rounded-md text-[1.05rem] font-semibold uppercase transition-colors ${TILE_TONE[state]}`}
            >
              {letter}
              {state !== "empty" && (
                <span
                  aria-hidden
                  className="absolute right-1 bottom-0.5 text-[0.75rem] leading-none font-bold"
                >
                  {MARKER[state]}
                </span>
              )}
            </div>
          );
        })}
      </div>

      <div role="group" aria-label="Word keyboard" className="space-y-1.5">
        {KEY_ROWS.map((row, rowIndex) => (
          <div key={row} className="flex justify-center gap-1 sm:gap-1.5">
            {rowIndex === 2 && (
              <button
                type="button"
                data-testid="word-key-enter"
                onClick={() => {
                  submit();
                  focusBoard();
                }}
                aria-label="Submit guess"
                className="inline-flex min-h-11 min-w-11 flex-[1.6] items-center justify-center gap-1 rounded-md border border-line bg-surface-2 px-1 text-[0.75rem] font-semibold text-ink transition-colors hover:bg-chip focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <CornerDownLeft className="size-4" aria-hidden />
                <span className="hidden sm:inline">Enter</span>
              </button>
            )}

            {row.split("").map((letter) => {
              const state = keyStateOf(keyStates, letter);

              return (
                <button
                  key={letter}
                  type="button"
                  data-testid={`word-key-${letter}`}
                  data-state={state}
                  aria-label={`Letter ${letter.toUpperCase()}${
                    state === "empty" ? "" : `, ${state}`
                  }`}
                  onClick={() => {
                    append(letter);
                    focusBoard();
                  }}
                  className={`grid min-h-11 min-w-0 flex-1 place-items-center rounded-md text-[0.82rem] font-semibold uppercase transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${KEY_TONE[state]}`}
                >
                  {letter}
                </button>
              );
            })}

            {rowIndex === 2 && (
              <button
                type="button"
                data-testid="word-key-backspace"
                onClick={() => {
                  backspace();
                  focusBoard();
                }}
                aria-label="Delete last letter"
                className="inline-flex min-h-11 min-w-11 flex-[1.6] items-center justify-center rounded-md border border-line bg-surface-2 px-1 text-ink transition-colors hover:bg-chip focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <Delete className="size-4" aria-hidden />
              </button>
            )}
          </div>
        ))}
      </div>

      <p
        role="status"
        aria-live="polite"
        data-testid="word-message"
        className={`min-h-5 text-[0.78rem] leading-relaxed ${
          message ? "font-medium text-ink" : "text-muted"
        }`}
      >
        {message ??
          (status === "playing"
            ? "Type five letters, then Enter."
            : "The board is closed — New word starts another.")}
      </p>

      {status === "won" && (
        <p
          role="status"
          data-testid="word-solved"
          className="rounded-xl border border-accent/40 bg-accent/10 px-4 py-3 text-[0.85rem] leading-relaxed font-medium text-ink"
        >
          Solved in {guesses.length} {guesses.length === 1 ? "guess" : "guesses"} — nicely
          done.
        </p>
      )}

      {status === "lost" && (
        <p
          role="status"
          data-testid="word-lost"
          className="rounded-xl border border-line bg-surface-2 px-4 py-3 text-[0.85rem] leading-relaxed text-ink"
        >
          Six guesses spent — the word was{" "}
          <strong className="font-semibold uppercase">{puzzle.answer}</strong>. New word
          whenever you like.
        </p>
      )}

      {resumed && guesses.length > 0 && status === "playing" && (
        <p data-testid="word-resumed" className="text-[0.75rem] leading-relaxed text-muted">
          Your guesses were saved on this device — carry on where you left off.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="word-new-board"
          onClick={handleNewWord}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-surface px-4 text-[0.8rem] font-semibold text-ink transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <Shuffle className="size-4" aria-hidden />
          New word
        </button>

        {/* The marks never rely on colour alone: the glyph is named here too. */}
        <ul className="flex flex-wrap items-center gap-3 text-[0.75rem] leading-none text-muted">
          <li className="flex items-center gap-1">
            <span aria-hidden className="font-bold text-ink">
              ✓
            </span>
            right place
          </li>
          <li className="flex items-center gap-1">
            <span aria-hidden className="font-bold text-ink">
              ~
            </span>
            in the word
          </li>
          <li className="flex items-center gap-1">
            <span aria-hidden className="font-bold text-ink">
              ×
            </span>
            not there
          </li>
        </ul>
      </div>

      <ul className="space-y-1 border-t border-line pt-3 text-[0.75rem] leading-relaxed text-muted">
        {WORD_RULES.map((rule) => (
          <li key={rule}>{rule}</li>
        ))}
      </ul>
    </div>
  );
}

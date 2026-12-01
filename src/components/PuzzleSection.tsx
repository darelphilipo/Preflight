import { Suspense, lazy, useState, type ReactNode } from "react";
import { ChevronDown, Puzzle } from "lucide-react";
import TangoPuzzle from "./puzzles/TangoPuzzle";
import QueensPuzzle from "./puzzles/QueensPuzzle";

// The Word board carries the 13 KB five-letter dictionary, and a flight may never
// open it. Loading it on demand keeps that weight out of the reading bundle while
// Workbox still precaches the chunk, so it opens in airplane mode too.
const WordPuzzle = lazy(() => import("./puzzles/WordPuzzle"));

/**
 * T10a-b / T10b-b / T10c-b — the back-of-the-magazine Puzzles spread.
 *
 * Quiet cards at the very end of the edition, below the photo spread, each with
 * one tap to open its board. They are deliberately not gated on unread stories:
 * a finished edition (or the End of Edition colophon) still gets its puzzle, the
 * same way a print magazine keeps its crossword at the back.
 *
 * A board is mounted only after the traveller asks for it, so the edition never
 * pays for a puzzle generator on first paint.
 */

function PuzzleCard({
  title,
  blurb,
  playLabel,
  openTestId,
  closeTestId,
  children,
}: {
  title: string;
  blurb: string;
  playLabel: string;
  openTestId: string;
  closeTestId: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div className="rounded-2xl border border-line bg-surface p-4">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-serif text-[1rem] leading-tight font-semibold">{title}</p>
          <p className="mt-1 text-[0.8rem] leading-relaxed text-muted">{blurb}</p>
        </div>
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-surface-2 text-accent">
          <Puzzle className="size-5" aria-hidden />
        </span>
      </div>

      <button
        type="button"
        data-testid={open ? closeTestId : openTestId}
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className="mt-3 inline-flex min-h-11 w-full items-center justify-between gap-2 rounded-full border border-line bg-surface-2 px-4 text-[0.82rem] font-semibold text-ink transition-colors hover:bg-chip focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        {open ? "Close the board" : playLabel}
        <ChevronDown
          className={`size-4 transition-transform ${open ? "rotate-180" : ""}`}
          aria-hidden
        />
      </button>

      {open && <div className="mt-4 border-t border-line pt-4">{children}</div>}
    </div>
  );
}

export default function PuzzleSection() {
  return (
    <section aria-labelledby="puzzles-heading" data-testid="puzzle-section" className="space-y-3">
      <div>
        <p className="eyebrow">Back of the magazine</p>
        <h2
          id="puzzles-heading"
          className="mt-1.5 font-serif text-lg font-semibold tracking-tight"
        >
          Puzzles
        </h2>
      </div>

      <div className="space-y-3">
        <PuzzleCard
          title="Tango"
          blurb="A calm 6 × 6 Sun & Moon logic puzzle. No timer, no sound — just the grid, saved on this device for the next quiet stretch."
          playLabel="Play Tango"
          openTestId="open-puzzle"
          closeTestId="close-puzzle"
        >
          <TangoPuzzle />
        </PuzzleCard>

        <PuzzleCard
          title="Queens"
          blurb="One crown in every row, column and coloured region — and no two crowns touching. 6 × 6 by default, with a 7 × 7 board if you want a longer think."
          playLabel="Play Queens"
          openTestId="open-queens"
          closeTestId="close-queens"
        >
          <QueensPuzzle />
        </PuzzleCard>

        <PuzzleCard
          title="Word"
          blurb="Five letters, six guesses, no timer. Guess any five-letter word and the tiles tell you what landed — right place, in the word, or not there at all."
          playLabel="Play Word"
          openTestId="open-word"
          closeTestId="close-word"
        >
          <Suspense
            fallback={
              <p role="status" data-testid="word-chunk-loading" className="text-[0.85rem] text-muted">
                Opening the word…
              </p>
            }
          >
            <WordPuzzle />
          </Suspense>
        </PuzzleCard>
      </div>
    </section>
  );
}

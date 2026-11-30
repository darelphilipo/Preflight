import { useState } from "react";
import { ChevronDown, Puzzle } from "lucide-react";
import TangoPuzzle from "./puzzles/TangoPuzzle";

/**
 * T10a-b — the back-of-the-magazine Puzzles spread.
 *
 * A quiet card at the very end of the edition, below the photo spread, with one
 * tap to open the board. It is deliberately not gated on unread stories: a
 * finished edition (or the End of Edition colophon) still gets its puzzle, the
 * same way a print magazine keeps its crossword at the back.
 *
 * The board itself is loaded only after the traveller asks for it, so the
 * edition never pays for a puzzle generator on first paint.
 */
export default function PuzzleSection() {
  const [open, setOpen] = useState(false);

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

      <div className="rounded-2xl border border-line bg-surface p-4">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <p className="font-serif text-[1rem] leading-tight font-semibold">Tango</p>
            <p className="mt-1 text-[0.8rem] leading-relaxed text-muted">
              A calm 6 × 6 Sun &amp; Moon logic puzzle. No timer, no sound — just the grid, saved
              on this device for the next quiet stretch.
            </p>
          </div>
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-surface-2 text-accent">
            <Puzzle className="size-5" aria-hidden />
          </span>
        </div>

        <button
          type="button"
          data-testid={open ? "close-puzzle" : "open-puzzle"}
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
          className="mt-3 inline-flex min-h-11 w-full items-center justify-between gap-2 rounded-full border border-line bg-surface-2 px-4 text-[0.82rem] font-semibold text-ink transition-colors hover:bg-chip focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          {open ? "Close the board" : "Play Tango"}
          <ChevronDown
            className={`size-4 transition-transform ${open ? "rotate-180" : ""}`}
            aria-hidden
          />
        </button>

        {open && (
          <div className="mt-4 border-t border-line pt-4">
            <TangoPuzzle />
          </div>
        )}
      </div>
    </section>
  );
}

import { Minus, Plus } from "lucide-react";
import type { FontFamily, ReaderLineSpacing } from "../db/preflightDb";

/**
 * T16a+c-a — the cabin reader's `Aa` popover.
 *
 * The bar used to carry three controls (`-` / `20` / `+`) permanently, which
 * squeezed the 375px bar and left no room for the reading-time pill. Type is a
 * set-once choice on a flight, so it now lives one tap away: font size,
 * typeface and line spacing, all applied to `reader-body` immediately.
 *
 * The popover is deliberately stateless — the reader owns the values and the
 * persistence, so the bar and the body can never disagree.
 */

export const TYPEFACE_OPTIONS: { id: FontFamily; label: string }[] = [
  { id: "serif", label: "Serif" },
  { id: "sans", label: "Sans" },
];

export const LINE_SPACING_OPTIONS: { id: ReaderLineSpacing; label: string }[] = [
  { id: "compact", label: "Compact" },
  { id: "calm", label: "Calm" },
  { id: "airy", label: "Airy" },
];

/** Applied as an inline `line-height` on the story body (CSS default is 1.6). */
export const LINE_SPACING_HEIGHT: Record<ReaderLineSpacing, number> = {
  compact: 1.45,
  calm: 1.6,
  airy: 1.9,
};

type ReaderTypographyProps = {
  fontSize: number;
  minFontSize: number;
  maxFontSize: number;
  onFontSizeDelta: (delta: number) => void;
  fontFamily: FontFamily;
  onFontFamily: (family: FontFamily) => void;
  lineSpacing: ReaderLineSpacing;
  onLineSpacing: (spacing: ReaderLineSpacing) => void;
};

/** One 44px segmented choice. Selected state is carried by `aria-pressed`. */
function Segment({
  label,
  testId,
  selected,
  onClick,
}: {
  label: string;
  testId: string;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-pressed={selected}
      onClick={onClick}
      className={`min-h-11 min-w-0 flex-1 rounded-lg border px-2 text-[0.78rem] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
        selected
          ? "border-accent bg-accent text-accent-ink"
          : "border-line bg-surface text-muted hover:text-ink"
      }`}
    >
      {label}
    </button>
  );
}

function SectionLabel({ children }: { children: string }) {
  return (
    <p className="text-[0.75rem] font-semibold uppercase tracking-[0.12em] text-muted">
      {children}
    </p>
  );
}

export default function ReaderTypography({
  fontSize,
  minFontSize,
  maxFontSize,
  onFontSizeDelta,
  fontFamily,
  onFontFamily,
  lineSpacing,
  onLineSpacing,
}: ReaderTypographyProps) {
  return (
    <div
      role="group"
      aria-label="Text settings"
      id="reader-typography-popover"
      data-testid="reader-typography-popover"
      className="absolute inset-x-0 bottom-full z-30 px-3 pb-2"
    >
      <div className="mx-auto flex w-full max-w-[22rem] flex-col gap-3 rounded-2xl border border-line bg-surface p-3 text-ink shadow-2xl">
        <div className="flex items-center justify-between gap-2">
          <SectionLabel>Font size</SectionLabel>
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="Smaller text"
              data-testid="reader-font-down"
              onClick={() => onFontSizeDelta(-1)}
              disabled={fontSize <= minFontSize}
              className="grid size-11 shrink-0 touch-manipulation place-items-center rounded-lg border border-line text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-35"
            >
              <Minus className="size-4" aria-hidden />
            </button>
            <span
              data-testid="reader-font-size"
              aria-live="polite"
              className="min-w-7 text-center text-[0.85rem] font-semibold tabular-nums"
            >
              {fontSize}
            </span>
            <button
              type="button"
              aria-label="Larger text"
              data-testid="reader-font-up"
              onClick={() => onFontSizeDelta(1)}
              disabled={fontSize >= maxFontSize}
              className="grid size-11 shrink-0 touch-manipulation place-items-center rounded-lg border border-line text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-35"
            >
              <Plus className="size-4" aria-hidden />
            </button>
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <SectionLabel>Font</SectionLabel>
          <div className="flex gap-1.5">
            {TYPEFACE_OPTIONS.map((option) => (
              <Segment
                key={option.id}
                label={option.label}
                testId={`reader-typeface-${option.id}`}
                selected={fontFamily === option.id}
                onClick={() => onFontFamily(option.id)}
              />
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <SectionLabel>Line spacing</SectionLabel>
          <div className="flex gap-1.5">
            {LINE_SPACING_OPTIONS.map((option) => (
              <Segment
                key={option.id}
                label={option.label}
                testId={`reader-spacing-${option.id}`}
                selected={lineSpacing === option.id}
                onClick={() => onLineSpacing(option.id)}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

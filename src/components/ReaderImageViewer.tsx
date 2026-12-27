import { useEffect, useRef } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { ChevronLeft, ChevronRight, X, ZoomIn, ZoomOut } from "lucide-react";
import { useViewportLock } from "../lib/useViewportLock";

/**
 * T16b — the cabin reader's tap-to-zoom picture viewer.
 *
 * Science diagrams and webcomics are the two things a phone column genuinely
 * cannot show at a readable size, so tapping any picture inside `reader-body`
 * lifts it onto its own screen:
 *
 *  - always the OLED night surface, whatever the reader's theme is — a bright
 *    page behind a diagram is exactly what you do not want in a dark cabin;
 *  - the picture's `alt` and its `<figcaption>` sit underneath, so the meaning
 *    survives even when the image is too small to parse;
 *  - one 44px control flips between `1x` (fit) and `2x` (scrollable), and the
 *    close `X` is the same size as every other reader control.
 *
 * Dismissal (Escape, browser/Android Back, the `X`) is owned by
 * `ArticleReader`, which registers this as an overlay in history — the viewer
 * itself stays a stateless set of props. `ArticleReader` owns the zoom flag
 * too, and puts it back to `1x` whenever another picture opens.
 *
 * T19b-d-b — a story with several pictures no longer needs the viewer closed
 * and reopened: a horizontal swipe, the arrow keys, or either 44px chevron
 * steps to the previous/next picture in place. At `2x` the stage is a pannable
 * scroll surface, so swipe is left to panning; the chevrons and arrow keys
 * still move between pictures.
 */

export type ViewedImage = {
  src: string;
  alt: string;
  caption: string | null;
};

/** How far a finger must travel sideways before it counts as a swipe. */
const SWIPE_THRESHOLD_PX = 56;

export default function ReaderImageViewer({
  image,
  zoomed,
  index,
  total,
  onPrevious,
  onNext,
  onToggleZoom,
  onClose,
}: {
  image: ViewedImage;
  /** The zoom lives above the viewer, which resets it for each picture. */
  zoomed: boolean;
  /** T19b-d-b: where this picture sits in the story, and how many there are. */
  index: number;
  total: number;
  onPrevious: () => void;
  onNext: () => void;
  onToggleZoom: () => void;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const swipeStart = useRef<{ x: number; y: number } | null>(null);

  const hasMultiple = total > 1;
  const canPrevious = hasMultiple && index > 0;
  const canNext = hasMultiple && index < total - 1;

  // Issue fix — the black picture stage owns the whole viewport, including the
  // root's reserved scrollbar gutter, so no light strip shows in Light/Sepia.
  useViewportLock();

  // Focus the close control so a keyboard/screen-reader traveller lands inside
  // the viewer rather than on the story behind it.
  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  // T19b-d-b — the arrow keys step through the story's pictures. Escape stays
  // with `ArticleReader`'s layered handler, which closes this viewer.
  useEffect(() => {
    if (!hasMultiple) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        onPrevious();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        onNext();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hasMultiple, onPrevious, onNext]);

  // A drag that is mostly sideways and long enough steps one picture. Starting
  // inside the top bar's buttons is ignored so taps stay taps.
  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (zoomed || !hasMultiple) return;
    swipeStart.current = { x: event.clientX, y: event.clientY };
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = swipeStart.current;
    swipeStart.current = null;
    if (!start || zoomed) return;

    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.abs(dx) < SWIPE_THRESHOLD_PX) return;
    if (Math.abs(dx) < Math.abs(dy) * 1.5) return;

    if (dx < 0) onNext();
    else onPrevious();
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={image.alt || "Picture from the story"}
      data-testid="reader-image-viewer"
      data-zoom={zoomed ? "2" : "1"}
      data-index={index}
      data-total={total}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      // Desktop Chromium starts a native image drag on the picture, and that
      // drag cancels the pointer stream (`pointercancel`) before `pointerup`,
      // so a right-to-left drag would silently do nothing on a laptop. Killing
      // the drag keeps every swipe a swipe; taps and clicks still fire.
      onDragStart={(event) => event.preventDefault()}
      onPointerCancel={() => {
        swipeStart.current = null;
      }}
      className="picture-viewer fixed inset-0 z-[60] flex flex-col touch-pan-y bg-black text-white"
    >
      <div className="flex items-center justify-between gap-3 px-3 pt-[calc(env(safe-area-inset-top,0px)+0.5rem)] pb-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-[0.75rem] font-semibold uppercase tracking-[0.14em] text-white/70">
            Picture
          </span>
          {hasMultiple && (
            <span
              data-testid="reader-image-counter"
              aria-live="polite"
              className="text-[0.75rem] font-semibold text-white/50"
            >
              {index + 1} / {total}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="reader-image-zoom"
            aria-pressed={zoomed}
            aria-label={zoomed ? "Zoom out to 1x" : "Zoom in to 2x"}
            title={zoomed ? "Zoom out to 1x" : "Zoom in to 2x"}
            onClick={onToggleZoom}
            className="flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-full border border-white/25 px-3 text-[0.8rem] font-semibold text-white transition-colors hover:border-white/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          >
            {zoomed ? (
              <ZoomOut className="size-4" aria-hidden />
            ) : (
              <ZoomIn className="size-4" aria-hidden />
            )}
            {zoomed ? "2x" : "1x"}
          </button>
          <button
            ref={closeRef}
            type="button"
            data-testid="reader-image-close"
            aria-label="Close picture"
            title="Close picture"
            onClick={onClose}
            className="flex min-h-11 min-w-11 items-center justify-center rounded-full border border-white/25 text-white transition-colors hover:border-white/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          >
            <X className="size-5" aria-hidden />
          </button>
        </div>
      </div>

      <div className="relative min-h-0 flex-1">
        <div
          data-testid="reader-image-stage"
          className="h-full w-full overflow-auto overscroll-contain"
        >
          <div
            className={
              zoomed
                ? "flex min-h-full min-w-full items-start justify-start"
                : "flex h-full w-full items-center justify-center"
            }
          >
            <img
              data-testid="reader-image-full"
              src={image.src}
              alt={image.alt}
              draggable={false}
              // 2x widens the picture past the viewport so the stage scrolls;
              // 1x fits it inside the available box without cropping.
              style={
                zoomed
                  ? { width: "200%", maxWidth: "none", height: "auto" }
                  : { maxWidth: "100%", maxHeight: "100%", width: "auto", height: "auto" }
              }
              // A flex child would shrink the 2x picture straight back to the
              // column width, which is exactly what zooming must not do.
              className={zoomed ? "block shrink-0 select-none" : "block select-none"}
            />
          </div>
        </div>

        {canPrevious && (
          <button
            type="button"
            data-testid="reader-image-prev"
            aria-label="Previous picture"
            title="Previous picture"
            onClick={onPrevious}
            className="absolute top-1/2 left-2 z-10 flex min-h-11 min-w-11 -translate-y-1/2 items-center justify-center rounded-full border border-white/25 bg-black/40 text-white transition-colors hover:border-white/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          >
            <ChevronLeft className="size-5" aria-hidden />
          </button>
        )}

        {canNext && (
          <button
            type="button"
            data-testid="reader-image-next"
            aria-label="Next picture"
            title="Next picture"
            onClick={onNext}
            className="absolute top-1/2 right-2 z-10 flex min-h-11 min-w-11 -translate-y-1/2 items-center justify-center rounded-full border border-white/25 bg-black/40 text-white transition-colors hover:border-white/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
          >
            <ChevronRight className="size-5" aria-hidden />
          </button>
        )}
      </div>

      {(image.alt || image.caption) && (
        <div className="max-h-[30vh] shrink-0 overflow-y-auto border-t border-white/15 px-4 pt-3 pb-[calc(env(safe-area-inset-bottom,0px)+1rem)]">
          {image.alt && (
            <p
              data-testid="reader-image-alt"
              className="text-[0.85rem] leading-snug font-medium text-white"
            >
              {image.alt}
            </p>
          )}
          {image.caption && (
            <p
              data-testid="reader-image-caption"
              className="mt-1 text-[0.78rem] leading-relaxed text-white/70"
            >
              {image.caption}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

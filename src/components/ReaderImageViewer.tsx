import { useEffect, useRef } from "react";
import { X, ZoomIn } from "lucide-react";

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
 * itself stays a stateless set of props. T19b-d-a moved the zoom flag up into
 * `ArticleReader` too, so the level a traveller picked is remembered for the
 * next picture instead of snapping back to `1x`.
 */

export type ViewedImage = {
  src: string;
  alt: string;
  caption: string | null;
};

export default function ReaderImageViewer({
  image,
  zoomed,
  onToggleZoom,
  onClose,
}: {
  image: ViewedImage;
  /** T19b-d-a: the zoom lives above the viewer so it survives a close. */
  zoomed: boolean;
  onToggleZoom: () => void;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement | null>(null);

  // Focus the close control so a keyboard/screen-reader traveller lands inside
  // the viewer rather than on the story behind it.
  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={image.alt || "Picture from the story"}
      data-testid="reader-image-viewer"
      data-zoom={zoomed ? "2" : "1"}
      className="picture-viewer fixed inset-0 z-[60] flex flex-col bg-black text-white"
    >
      <div className="flex items-center justify-between gap-3 px-3 pt-[calc(env(safe-area-inset-top,0px)+0.5rem)] pb-1">
        <span className="text-[0.75rem] font-semibold uppercase tracking-[0.14em] text-white/70">
          Picture
        </span>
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
            <ZoomIn className="size-4" aria-hidden />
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

      <div
        data-testid="reader-image-stage"
        className="min-h-0 flex-1 overflow-auto overscroll-contain"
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
            // 2x widens the picture past the viewport so the stage scrolls;
            // 1x fits it inside the available box without cropping.
            style={
              zoomed
                ? { width: "200%", maxWidth: "none", height: "auto" }
                : { maxWidth: "100%", maxHeight: "100%", width: "auto", height: "auto" }
            }
            // A flex child would shrink the 2x picture straight back to the
            // column width, which is exactly what zooming must not do.
            className={zoomed ? "block shrink-0" : "block"}
          />
        </div>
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

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ExternalLink, Images, X } from "lucide-react";
import { trackEvent } from "../lib/analytics";
import { resolveCatalogUrl } from "../lib/flightPacker";
import {
  formatGalleryDate,
  galleryAspectRatio,
  galleryCaption,
  galleryCredit,
  type GalleryEntry,
} from "../lib/gallery";
import { useOnlineStatus } from "../lib/useOnlineStatus";

/**
 * T9b — the back of the magazine.
 *
 * The packer (T9a) only records gallery photos whose WebP bytes really reached
 * Cache Storage, so this spread can render the *same* rail in airplane mode: a
 * horizontal, snap-scrolling strip of freely licensed Wikimedia Commons
 * photographs with a calm full-screen viewer behind each tap.
 *
 * T9d — the rail is the *combined* back of the magazine: the Wikimedia photos
 * arrive first, then the flight's packed memes and comics (already mapped to
 * `GalleryEntry` by `mergeGalleryEntries()`). When the combined list is empty
 * the whole section is hidden, so an Image-lite flight never shows a dead box.
 *
 * It deliberately owns no storage writes and no network: the entries arrive on
 * the edition row, and the only thing reported is how many photos were shown
 * and which position the traveller was looking at (never a title, artist or
 * Commons URL).
 */
export default function PhotoGallery({ photos }: { photos: GalleryEntry[] }) {
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const online = useOnlineStatus();
  const viewerRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  // "Opened" describes the spread, not every photo: one tap on the first photo
  // is the moment the traveller chose to look, and later taps are navigation.
  const reportedOpen = useRef(false);

  // Counts only, so the event can say how much of the spread was editorial
  // photography versus the flight's memes/comics without naming a source.
  const wikimediaCount = useMemo(
    () => photos.filter((entry) => !entry.source).length,
    [photos]
  );
  const visualsCount = photos.length - wikimediaCount;

  const preview = openIndex === null ? null : (photos[openIndex] ?? null);

  const openPhoto = useCallback(
    (index: number) => {
      const entry = photos[index];
      if (!entry) return;

      const active = document.activeElement;
      triggerRef.current = active instanceof HTMLElement ? active : null;
      setOpenIndex(index);

      if (!reportedOpen.current) {
        reportedOpen.current = true;
        void trackEvent("photo_gallery_opened", {
          photos: photos.length,
          wikimedia: wikimediaCount,
          visuals: visualsCount,
        });
      }
      void trackEvent("photo_viewed", { index: index + 1, total: photos.length });
    },
    [photos, wikimediaCount, visualsCount]
  );

  const closeViewer = useCallback(() => {
    setOpenIndex(null);

    const trigger = triggerRef.current;
    triggerRef.current = null;
    if (trigger) requestAnimationFrame(() => trigger.focus());
  }, []);

  const step = useCallback(
    (delta: number) => {
      setOpenIndex((current) => {
        if (current === null) return current;
        const next = current + delta;
        if (next < 0 || next >= photos.length) return current;
        void trackEvent("photo_viewed", { index: next + 1, total: photos.length });
        return next;
      });
    },
    [photos.length]
  );

  // Escape closes the viewer, arrows move between photos. Both are window-level
  // so the controls work before the traveller has tabbed into the overlay.
  useEffect(() => {
    if (openIndex === null) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeViewer();
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        step(-1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        step(1);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openIndex, closeViewer, step]);

  // The viewer is a full-screen layer over a scrollable document, so the page
  // behind it must not scroll — and the restored values must be the previous
  // inline ones, never "" (a host style would be lost).
  useEffect(() => {
    if (openIndex === null) return;

    const body = document.body;
    const previousOverflow = body.style.overflow;
    const previousPadding = body.style.paddingRight;
    const scrollbar = window.innerWidth - document.documentElement.clientWidth;

    body.style.overflow = "hidden";
    if (scrollbar > 0) body.style.paddingRight = `${scrollbar}px`;

    closeRef.current?.focus();

    return () => {
      body.style.overflow = previousOverflow;
      body.style.paddingRight = previousPadding;
    };
  }, [openIndex]);

  // T9d — an empty spread is not a section. Hiding it (instead of rendering a
  // "no photos" placeholder) keeps Image-lite flights from ending in a dead box.
  if (photos.length === 0) return null;

  return (
    <section aria-labelledby="gallery-heading" data-testid="photo-gallery" className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <p className="eyebrow">Back of the magazine</p>
          <h2
            id="gallery-heading"
            className="mt-1.5 font-serif text-lg font-semibold tracking-tight"
          >
            Photo gallery
          </h2>
        </div>
        <p data-testid="gallery-count" className="text-[0.72rem] font-medium text-muted">
          {photos.length} {photos.length === 1 ? "photo" : "photos"}
        </p>
      </div>

      <ul
        data-testid="gallery-rail"
        className="-mx-5 flex snap-x snap-mandatory gap-3 overflow-x-auto px-5 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {photos.map((entry, index) => (
          <li key={entry.id} className="shrink-0 snap-start">
            <button
              type="button"
              data-testid={`gallery-photo-${entry.id}`}
              aria-label={`Open photo: ${entry.title}`}
              onClick={() => openPhoto(index)}
              className="group block w-[15rem] text-left focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent sm:w-[17rem]"
            >
              <span
                className="block overflow-hidden rounded-xl border border-line bg-surface-2"
                style={{ aspectRatio: String(galleryAspectRatio(entry)) }}
              >
                <img
                  src={resolveCatalogUrl(entry.src)}
                  alt=""
                  data-testid={`gallery-thumb-${entry.id}`}
                  decoding="async"
                  loading="lazy"
                  className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                />
              </span>
              <span className="mt-2 block text-[0.62rem] font-semibold uppercase tracking-[0.14em] text-muted">
                {formatGalleryDate(entry.date)}
              </span>
              <span className="mt-0.5 block font-serif text-[0.95rem] leading-snug font-semibold underline-offset-4 group-hover:underline">
                {entry.title}
              </span>
            </button>
          </li>
        ))}
      </ul>

      {preview && openIndex !== null && (
        <div
          ref={viewerRef}
          role="dialog"
          aria-modal="true"
          aria-label="Photo gallery viewer"
          data-testid="gallery-viewer"
          className="fixed inset-0 z-50 flex flex-col bg-canvas"
        >
          <div className="flex items-center justify-between gap-3 px-4 py-3">
            <p className="text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-muted">
              <Images className="mr-1.5 inline size-3.5 align-[-2px] text-accent" aria-hidden />
              <span data-testid="gallery-position">
                {openIndex + 1} of {photos.length}
              </span>
            </p>
            <button
              ref={closeRef}
              type="button"
              data-testid="gallery-close"
              aria-label="Close photo gallery"
              onClick={closeViewer}
              className="inline-flex size-11 items-center justify-center rounded-full border border-line bg-surface text-ink transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <X className="size-4" aria-hidden />
            </button>
          </div>

          <div className="flex min-h-0 flex-1 items-center justify-center px-3">
            <img
              src={resolveCatalogUrl(preview.src)}
              alt={preview.title}
              data-testid="gallery-viewer-image"
              decoding="async"
              className="max-h-full max-w-full rounded-lg object-contain"
            />
          </div>

          <div className="space-y-2 px-5 pt-3 pb-6">
            <p
              data-testid="gallery-viewer-title"
              className="font-serif text-[1.15rem] leading-tight font-semibold text-balance"
            >
              {preview.title}
            </p>
            <p
              data-testid="gallery-viewer-caption"
              className="text-[0.85rem] leading-relaxed text-muted"
            >
              {galleryCaption(preview)}
            </p>
            <p data-testid="gallery-viewer-credit" className="text-[0.72rem] leading-relaxed text-muted">
              {galleryCredit(preview)}
              {preview.date ? ` · ${formatGalleryDate(preview.date)}` : ""}
            </p>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="gallery-prev"
                  aria-label="Previous photo"
                  onClick={() => step(-1)}
                  disabled={openIndex === 0}
                  className="inline-flex size-11 items-center justify-center rounded-full border border-line bg-surface text-ink transition-colors enabled:hover:bg-surface-2 disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  <ChevronLeft className="size-4" aria-hidden />
                </button>
                <button
                  type="button"
                  data-testid="gallery-next"
                  aria-label="Next photo"
                  onClick={() => step(1)}
                  disabled={openIndex >= photos.length - 1}
                  className="inline-flex size-11 items-center justify-center rounded-full border border-line bg-surface text-ink transition-colors enabled:hover:bg-surface-2 disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  <ChevronRight className="size-4" aria-hidden />
                </button>
              </div>

              {/* Only offered where it can actually work: an offline tap would
                  otherwise leave the magazine for a browser error page. The
                  label names the real source, so a meme is never credited to
                  Wikimedia Commons. */}
              {preview.filePage && online && (
                <a
                  data-testid="gallery-source-link"
                  href={preview.filePage}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3.5 py-2 text-[0.75rem] font-semibold text-ink transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  {preview.source?.trim() || "Wikimedia Commons"}
                  <ExternalLink className="size-3.5" aria-hidden />
                </a>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

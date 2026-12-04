import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ExternalLink, Images, X } from "lucide-react";
import { trackEvent } from "../lib/analytics";
import { resolveCatalogUrl } from "../lib/flightPacker";
import {
  formatGalleryDate,
  galleryCaption,
  galleryCredit,
  gallerySourceLabel,
  type GalleryEntry,
} from "../lib/gallery";
import { useOnlineStatus } from "../lib/useOnlineStatus";
import { useOverlayHistory } from "../lib/useOverlayHistory";

/**
 * T9e — how many tiles the collapsed spread shows before asking.
 *
 * A phone gets two columns, so six tiles is three calm rows; a wide screen gets
 * three columns and eight tiles. The spread is a bonus at the back of the
 * magazine, not a second story list, so it never opens at full height.
 */
const COLLAPSED_TILES_MOBILE = 6;
const COLLAPSED_TILES_DESKTOP = 8;

/**
 * T14b — one caption treatment for the tile and the lightbox.
 *
 * The tile title used to underline on hover while the viewer title never did,
 * so the same photo's title read as two different things depending on where it
 * was painted. Both now share this single rule: serif, semibold, tight tracking
 * and — deliberately — no `text-decoration`, because neither title is a link
 * (the whole tile is the button). The hover affordance is the image's own
 * scale, not an underline that appears on only one of the two surfaces.
 */
const GALLERY_TITLE_CLASS = "font-serif font-semibold tracking-tight";

/** The `source · date` / credit line, shared by the tile and the viewer. */
const GALLERY_META_CLASS = "text-[0.75rem] font-semibold uppercase tracking-[0.14em] text-muted";

/**
 * Issue #47 — the viewer's own meta line.
 *
 * The lightbox is an OLED-black surface in every theme (matching the in-article
 * picture viewer), so it cannot inherit the page's muted ink. A fixed light grey
 * (12.3:1 on black) is used instead of an alpha token so the contrast maths stays
 * parseable and the line is legible in every cabin light.
 */
const GALLERY_VIEWER_META_CLASS =
  "text-[0.75rem] font-semibold uppercase tracking-[0.14em] text-[#c8c8c8]";

/** The viewer's caption / credit ink on the dark room. */
const GALLERY_VIEWER_BODY_CLASS = "text-[#c8c8c8]";

/** The dark-surface control shell shared by the viewer's round buttons. */
const GALLERY_VIEWER_CONTROL_CLASS =
  "inline-flex size-11 items-center justify-center rounded-full border border-white/25 bg-white/10 text-white transition-colors enabled:hover:bg-white/20 disabled:opacity-35 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";


/** The breakpoint `columns-2 md:columns-3` switches on. */
const WIDE_QUERY = "(min-width: 768px)";

/** `matchMedia` as a subscription, so a rotation re-caps the collapsed spread. */
function useWideViewport(): boolean {
  const [wide, setWide] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(WIDE_QUERY).matches
      : false
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;

    const query = window.matchMedia(WIDE_QUERY);
    const onChange = () => setWide(query.matches);

    onChange();
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  return wide;
}

/**
 * T9b — the back of the magazine.
 *
 * The packer (T9a) only records gallery photos whose WebP bytes really reached
 * Cache Storage, so this spread can render the *same* grid in airplane mode: a
 * vertical masonry wall of freely licensed Wikimedia Commons photographs with a
 * calm full-screen viewer behind each tap.
 *
 * T9e — the wall replaces the old horizontal rail: two columns on a phone and
 * three on a wide screen, every tile at its own natural aspect ratio (so a
 * panorama, a portrait and a square meme never share a forced landscape crop),
 * only ultra-tall strips capped, and a quiet **Show all N photos** toggle for a
 * flight that carried more than the collapsed cap.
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
export default function PhotoGallery({
  photos,
  variant = "spread",
}: {
  photos: GalleryEntry[];
  /**
   * T19-p1 — `spread` is the calm back-of-the-magazine wall (collapsed cap +
   * **Show all N photos**); `chapter` is the `Photos (N)` chapter, which shows
   * every packed picture at once because the traveller explicitly asked for
   * photography rather than scrolling into it.
   */
  variant?: "spread" | "chapter";
}) {
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(false);
  const wide = useWideViewport();
  const triggerRef = useRef<HTMLElement | null>(null);
  // Which photo to reopen if the browser navigates forward into the viewer entry.
  const lastIndexRef = useRef(0);
  // "Opened" describes the spread, not every photo: one tap on the first photo
  // is the moment the traveller chose to look, and later taps are navigation.
  const reportedOpen = useRef(false);

  // A wide screen has one more column, so it can hold a couple more tiles before
  // the spread asks to be expanded.
  const collapsedCap = wide ? COLLAPSED_TILES_DESKTOP : COLLAPSED_TILES_MOBILE;
  const needsExpand = variant === "spread" && photos.length > collapsedCap;
  const visible =
    variant === "chapter" || expanded || !needsExpand ? photos : photos.slice(0, collapsedCap);

  // Counts only, so the event can say how much of the spread was editorial
  // photography versus the flight's memes/comics without naming a source.
  const wikimediaCount = useMemo(
    () => photos.filter((entry) => !entry.source).length,
    [photos]
  );
  const visualsCount = photos.length - wikimediaCount;

  const preview = openIndex === null ? null : (photos[openIndex] ?? null);

  // Counts only: how many pictures the flight carried and how many are showing.
  const toggleExpanded = useCallback(() => {
    setExpanded((current) => {
      const next = !current;
      void trackEvent("gallery_expanded", {
        expanded: next,
        photos: photos.length,
        shown: next ? photos.length : Math.min(photos.length, collapsedCap),
      });
      return next;
    });
  }, [photos.length, collapsedCap]);

  const openPhoto = useCallback(
    (index: number) => {
      const entry = photos[index];
      if (!entry) return;

      const active = document.activeElement;
      triggerRef.current = active instanceof HTMLElement ? active : null;
      lastIndexRef.current = index;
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

  /**
   * T19-p2 — one place to move between pictures, shared with the extracted
   * `GalleryViewer` (the interlude weaves into the story list and reuses it).
   * Bounds are clamped here, so a key held at either end never reports a photo
   * the traveller did not actually reach.
   */
  const changePhoto = useCallback(
    (next: number) => {
      setOpenIndex((current) => {
        if (current === null) return current;
        const bounded = Math.min(Math.max(next, 0), Math.max(photos.length - 1, 0));
        if (bounded === current) return current;
        void trackEvent("photo_viewed", { index: bounded + 1, total: photos.length });
        return bounded;
      });
    },
    [photos.length]
  );

  // Issue fix — the viewer owns one browser history entry: Android/browser Back
  // closes the lightbox and stays on `#edition` instead of leaving the tab (or
  // the site), and the X control consumes that entry so the next Back leaves the
  // Edition rather than bouncing back into the viewer.
  const reopenViewer = useCallback(() => {
    const index = Math.min(Math.max(lastIndexRef.current, 0), Math.max(photos.length - 1, 0));
    setOpenIndex(index);
  }, [photos.length]);

  useOverlayHistory({
    open: openIndex !== null,
    stateKey: "preflightGallery",
    onOpen: reopenViewer,
    onClose: closeViewer,
  });

  // T9d — an empty spread is not a section. Hiding it (instead of rendering a
  // "no photos" placeholder) keeps Image-lite flights from ending in a dead box.
  if (photos.length === 0) return null;

  return (
    <section
      aria-labelledby="gallery-heading"
      data-testid="photo-gallery"
      data-variant={variant}
      className="space-y-3"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <p className="eyebrow">{variant === "chapter" ? "Photos" : "Back of the magazine"}</p>
          <h2
            id="gallery-heading"
            className="mt-1.5 font-serif text-lg font-semibold tracking-tight"
          >
            Photo gallery
          </h2>
        </div>
        <p data-testid="gallery-count" className="text-[0.75rem] font-medium text-muted">
          {photos.length} {photos.length === 1 ? "photo" : "photos"}
        </p>
      </div>

      <div data-testid="gallery-grid" className="columns-2 gap-x-3 md:columns-3">
        {visible.map((entry, index) => (
          <div key={entry.id} className="mb-3 break-inside-avoid">
            <button
              type="button"
              data-testid={`gallery-photo-${entry.id}`}
              aria-label={`Open photo: ${entry.title}`}
              onClick={() => openPhoto(index)}
              className="group block w-full text-left focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
            >
              <span className="block overflow-hidden rounded-xl border border-line bg-surface-2">
                <img
                  src={resolveCatalogUrl(entry.src)}
                  alt=""
                  data-testid={`gallery-thumb-${entry.id}`}
                  // The declared dimensions reserve the tile before the WebP
                  // decodes; `h-auto w-full` then trusts the real ratio, so a
                  // panorama, a portrait and a square meme each keep their own
                  // shape instead of a forced landscape crop.
                  width={entry.width}
                  height={entry.height}
                  decoding="async"
                  loading="lazy"
                  className="block h-auto max-h-[420px] w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                />
              </span>
              <span
                data-testid={`gallery-meta-${entry.id}`}
                className={`mt-2 block ${GALLERY_META_CLASS}`}
              >
                {/* T19b-c — the timeless tile label: where it came from, not the
                    day it was featured. The full date and credit stay in the
                    lightbox (see `galleryCredit`). */}
                {gallerySourceLabel(entry)}
              </span>
              <span
                data-testid={`gallery-title-${entry.id}`}
                className={`mt-0.5 line-clamp-2 block text-[0.95rem] leading-snug ${GALLERY_TITLE_CLASS}`}
              >
                {entry.title}
              </span>
            </button>
          </div>
        ))}
      </div>

      {/* T9e — progressive expand: the wall shows a calm first screen of tiles
          and offers the rest in one tap. Only rendered when there really is
          more to see, so a two-photo flight never grows a pointless control. */}
      {needsExpand && (
        <div className="flex justify-center pt-1">
          <button
            type="button"
            data-testid="gallery-expand"
            aria-expanded={expanded}
            onClick={toggleExpanded}
            className="inline-flex min-h-11 items-center justify-center rounded-full border border-line bg-surface px-4 text-[0.78rem] font-semibold text-ink transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            {expanded ? "Show fewer" : `Show all ${photos.length} photos`}
          </button>
        </div>
      )}

      {preview && openIndex !== null && (
        <GalleryViewer
          photos={photos}
          index={openIndex}
          onChange={changePhoto}
          onClose={closeViewer}
        />
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/*  T19-p2 — the shared full-screen viewer.                                    */
/* -------------------------------------------------------------------------- */

/**
 * The one photo viewer, extracted from the back-of-the-magazine spread so the
 * visual interludes woven into the story list open the *same* overlay at the
 * same absolute index. It owns the dialog markup, Escape/arrow keys, the body
 * scroll lock and focus on the close control; the caller owns which photo is
 * open (and therefore the browser-history entry and the `photo_viewed` count).
 */
export function GalleryViewer({
  photos,
  index,
  onChange,
  onClose,
}: {
  photos: GalleryEntry[];
  index: number;
  onChange: (next: number) => void;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const online = useOnlineStatus();
  const preview = photos[index] ?? null;

  // Escape closes the viewer, arrows move between photos. Both are window-level
  // so the controls work before the traveller has tabbed into the overlay.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        onChange(index - 1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        onChange(index + 1);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [index, onChange, onClose]);

  // The viewer is a full-screen layer over a scrollable document, so the page
  // behind it must not scroll — and the restored values must be the previous
  // inline ones, never "" (a host style would be lost).
  useEffect(() => {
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
  }, []);

  if (!preview) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      // T14c: name the dialog after the picture on screen and describe it
      // with the caption, instead of a generic "photo gallery viewer" that
      // tells a screen reader nothing about what just opened.
      aria-labelledby="gallery-viewer-title"
      aria-describedby="gallery-viewer-caption"
      data-testid="gallery-viewer"
      // Issue #47 — the photo lightbox is a dark room in every theme, exactly
      // like the in-article picture viewer. The explicit `color-scheme` keeps
      // Chromium from painting a light scrollbar/focus ring into it.
      style={{ colorScheme: "dark" }}
      className="fixed inset-0 z-50 flex flex-col bg-black text-white"
    >
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <p className={GALLERY_VIEWER_META_CLASS}>
          <Images className="mr-1.5 inline size-3.5 align-[-2px] text-white/60" aria-hidden />
          <span data-testid="gallery-position">
            {index + 1} of {photos.length}
          </span>
        </p>
        <button
          ref={closeRef}
          type="button"
          data-testid="gallery-close"
          aria-label="Close photo gallery"
          onClick={onClose}
          className={GALLERY_VIEWER_CONTROL_CLASS}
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
        <h2
          id="gallery-viewer-title"
          data-testid="gallery-viewer-title"
          className={`text-[1.15rem] leading-tight text-balance ${GALLERY_TITLE_CLASS}`}
        >
          {preview.title}
        </h2>
        <p
          id="gallery-viewer-caption"
          data-testid="gallery-viewer-caption"
          className={`text-[0.85rem] leading-relaxed ${GALLERY_VIEWER_BODY_CLASS}`}
        >
          {galleryCaption(preview)}
        </p>
        <p
          data-testid="gallery-viewer-credit"
          className={`text-[0.75rem] leading-relaxed ${GALLERY_VIEWER_BODY_CLASS}`}
        >
          {galleryCredit(preview)}
          {preview.date ? ` · ${formatGalleryDate(preview.date)}` : ""}
        </p>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="gallery-prev"
              aria-label="Previous photo"
              onClick={() => onChange(index - 1)}
              disabled={index === 0}
              className={GALLERY_VIEWER_CONTROL_CLASS}
            >
              <ChevronLeft className="size-4" aria-hidden />
            </button>
            <button
              type="button"
              data-testid="gallery-next"
              aria-label="Next photo"
              onClick={() => onChange(index + 1)}
              disabled={index >= photos.length - 1}
              className={GALLERY_VIEWER_CONTROL_CLASS}
            >
              <ChevronRight className="size-4" aria-hidden />
            </button>
          </div>

          {/* Only offered where it can actually work: an offline tap would
              otherwise leave the magazine for a browser error page. The label
              names the real source, so a meme is never credited to Wikimedia
              Commons. */}
          {preview.filePage && online && (
            <a
              data-testid="gallery-source-link"
              href={preview.filePage}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-white/25 bg-white/10 px-3.5 py-2 text-[0.75rem] font-semibold text-white transition-colors hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              {preview.source?.trim() || "Wikimedia Commons"}
              <ExternalLink className="size-3.5" aria-hidden />
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  T19-p2 — visual interludes between story cards.                            */
/* -------------------------------------------------------------------------- */

/** The quiet source line under an interlude picture. */
const INTERLUDE_META_CLASS =
  "mt-1.5 block text-[0.75rem] font-semibold uppercase tracking-[0.12em] text-muted";

/**
 * T19-p2 — two photographs that interrupt a long story list.
 *
 * A long flight should not read as an unbroken column of headlines, so every
 * sixth card gives way to a calm pair of packed pictures at their natural
 * aspect ratios. The pair is drawn from the same merged gallery the `Photos`
 * chapter shows, and a tap opens that photo's exact index in the shared
 * `GalleryViewer` — the interlude is a window onto the real gallery, never a
 * second, disconnected set of images. A quiet **All N photos →** hands the
 * traveller over to the chapter itself.
 */
export function PhotoInterlude({
  photos,
  start,
  onOpen,
  onShowAll,
}: {
  photos: GalleryEntry[];
  /** Absolute gallery index of the first picture in this pair. */
  start: number;
  onOpen: (index: number) => void;
  onShowAll: () => void;
}) {
  // Issue #27 — a picture whose bytes are missing must never leave an empty tan
  // frame. Track it and render the remaining tile (or nothing) instead.
  const [failed, setFailed] = useState<Set<string>>(() => new Set());

  if (photos.length === 0) return null;

  // Each interlude is a fresh, non-overlapping window onto the gallery. The
  // caller stops inserting pauses once `start` reaches the end, so this clamp
  // is only a guard (never a modulo that would re-show the first pictures).
  const firstIndex = Math.min(Math.max(start, 0), photos.length - 1);
  const pair =
    firstIndex + 1 < photos.length
      ? [
          { entry: photos[firstIndex], absolute: firstIndex },
          { entry: photos[firstIndex + 1], absolute: firstIndex + 1 },
        ]
      : [{ entry: photos[firstIndex], absolute: firstIndex }];
  const visiblePair = pair.filter(
    ({ entry }) => Boolean(entry?.src?.trim()) && !failed.has(entry.id)
  );

  // Nothing legible left to show: hide the whole pause rather than a dead box.
  if (visiblePair.length === 0) return null;

  return (
    <section
      data-testid="photo-interlude"
      data-interlude-start={firstIndex}
      aria-label="A visual pause in the stories"
      className="rounded-card border border-line bg-surface p-4"
    >
      <p className="eyebrow">Visual interlude</p>

      <div
        data-testid="interlude-pair"
        className={`mt-2 grid items-start gap-3 ${
          visiblePair.length === 1 ? "grid-cols-1" : "grid-cols-2"
        }`}
      >
        {visiblePair.map(({ entry, absolute }) => {
          return (
            <button
              key={entry.id}
              type="button"
              data-testid={`interlude-photo-${entry.id}`}
              aria-label={`Open photo: ${entry.title}`}
              onClick={() => onOpen(absolute)}
              className="group block w-full text-left focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
            >
              <span className="block overflow-hidden rounded-lg border border-line bg-surface-2">
                <img
                  src={resolveCatalogUrl(entry.src)}
                  alt=""
                  data-testid={`interlude-thumb-${entry.id}`}
                  // Same rule as the wall: the declared dimensions reserve the
                  // frame, then the real ratio decides the shape (a tall strip
                  // is only capped, never force-cropped into a landscape).
                  width={entry.width}
                  height={entry.height}
                  decoding="async"
                  loading="lazy"
                  onError={() =>
                    setFailed((current) => {
                      if (current.has(entry.id)) return current;
                      const next = new Set(current);
                      next.add(entry.id);
                      return next;
                    })
                  }
                  className="block h-auto max-h-[260px] w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
                />
              </span>
              <span className={INTERLUDE_META_CLASS}>
                {gallerySourceLabel(entry)}
              </span>
              <span className="mt-0.5 line-clamp-2 block font-serif text-[0.85rem] leading-snug font-semibold tracking-tight">
                {entry.title}
              </span>
            </button>
          );
        })}
      </div>

      <button
        type="button"
        data-testid="interlude-show-all"
        onClick={onShowAll}
        className="mt-2 inline-flex min-h-11 items-center gap-1.5 text-[0.78rem] font-semibold text-accent underline decoration-line underline-offset-4 transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        <Images className="size-3.5" aria-hidden />
        All {photos.length} photos →
      </button>
    </section>
  );
}

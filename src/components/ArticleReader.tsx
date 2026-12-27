import type { ReadingAnchor } from "../db/preflightDb";
import { resolveTab } from "../lib/historyRouting";
import {
  anchorScrollTop,
  forgetOpenStory,
  readAnchor,
  rememberOpenStory,
  resumePosition,
  type ReadingPosition,
} from "../lib/readingPosition";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  ReactNode,
} from "react";
import DOMPurify from "dompurify";
import {
  ArrowLeft,
  ArrowRight,
  Bookmark,
  ChevronDown,
  Coffee,
  Highlighter,
  MoonStar,
  ExternalLink,
  PlaneTakeoff,
  Share2,
  Sun,
  type LucideIcon,
} from "lucide-react";
import {
  getPreference,
  setPreference,
  type FontFamily,
  type ReaderLineSpacing,
  type ReaderProgressMode,
  type ReaderImageZoom,
} from "../db/preflightDb";
import { trackEvent } from "../lib/analytics";
import {
  isArticleFiltered,
  muteSource,
  normalizeSourceKey,
  readContentFilters,
  unmuteSource,
  useContentFilters,
} from "../lib/contentFilters";
import { overlayKeysFromHash } from "../lib/historyRouting";
import { holdOpenStory } from "../lib/openStory";
import { makeZoomable, parkPendingPhotos, showSavedPhotos } from "../lib/pendingPhotos";
import { subscribePhotosSaved } from "../lib/photoBackfill";
import { db } from "../db/preflightDb";
import { plural } from "../lib/format";
import { usePhotoBackfill } from "./PhotoBackfillLine";
import ReaderImageViewer, { type ViewedImage } from "./ReaderImageViewer";
import ReaderTypography, { LINE_SPACING_HEIGHT } from "./ReaderTypography";
import SourceSheet from "./SourceSheet";
import {
  MAX_HIGHLIGHT_NOTE_CHARS,
  addHighlight,
  normalizeHighlightText,
} from "../lib/highlights";
import {
  queueLink,
  saveReadingPosition,
  setArticleBookmarked,
  setArticleRead,
  type EditionStory,
} from "../lib/edition";
import { isConnected, useOnlineStatus } from "../lib/useOnlineStatus";
import { resolveCatalogUrl } from "../lib/flightPacker";
import { useOverlayHistory } from "../lib/useOverlayHistory";
import { useTheme } from "../lib/useTheme";
import { MY_FEEDS_TOPIC_ID } from "../lib/customFeedFetcher";
import {
  SHARE_COPIED_MESSAGE,
  SHARE_FAILED_MESSAGE,
  shareStory,
  type StoryShareSurface,
} from "../lib/share";
import { webUrl } from "../lib/sharedStory";
import { recordReadingPace } from "../lib/readingPace";
import {
  createReadingSession,
  shouldReportAbandonment,
  tickReadingSession,
  type ReadingSession,
} from "../lib/readingSpeed";
import type { Theme } from "../lib/theme";

/**
 * T5 — the zero-chrome cabin reader.
 *
 * A packed story opens as a full-screen column of type: no tabs, no header, no
 * cards. The only chrome is a 2px reading-progress hairline and a bottom bar
 * that hides itself while you read and returns the moment you scroll back up.
 *
 * Everything here must survive airplane mode, which means:
 *  - the body is already in IndexedDB (`articleContent.html`, sanitized at build
 *    time by `scripts/build-feeds.mjs`), never re-fetched;
 *  - scroll position is saved to Dexie (debounced) and resumed on the next open;
 *  - an external link tapped offline is queued for after landing instead of
 *    dead-ending in the browser's error page.
 */

/** How long the reader waits after the last scroll event before persisting. */
const SCROLL_SAVE_MS = 400;
/** Past this fraction the story counts as finished (the last line is in view). */
const COMPLETE_AT = 0.9;
const MIN_FONT_SIZE = 16;
const MAX_FONT_SIZE = 22;
const TOAST_MS = 4_000;
/** Mobile selection handles settle a beat after the finger lifts. */
const SELECTION_SETTLE_MS = 120;
/** T13a: how often the active-reading clock is sampled. */
const SESSION_TICK_MS = 5_000;

const THEME_CYCLE: { id: Theme; label: string; short: string; icon: LucideIcon }[] = [
  { id: "light", label: "Light", short: "Light", icon: Sun },
  { id: "sepia", label: "Sepia", short: "Sepia", icon: Coffee },
  // Issue fix — Settings calls the third theme `Dark`, so the reader says the
  // same word instead of the old `Dim` abbreviation.
  { id: "oled", label: "Dark", short: "Dark", icon: MoonStar },
];

/** Everything a keyboard user can land on inside the dialog. */
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export type StoryPatch = {
  isRead?: boolean;
  isBookmarked?: boolean;
  scrollProgress?: number;
  scrollAnchor?: ReadingAnchor;
  lastReadAt?: number;
};

type ArticleReaderProps = {
  story: EditionStory;
  /** The whole edition, newest first — used for the quiet "Next story →" link. */
  stories: EditionStory[];
  /** Stories "Next story" must pass over (skipped or filtered in the edition). */
  isStoryHidden?: (story: EditionStory) => boolean;
  onClose: () => void;
  onNavigate: (story: EditionStory) => void;
  onStoryPatch: (articleId: string, patch: StoryPatch) => void;
  /**
   * T13a-b-b — reports the pace a finished story just calibrated, so the
   * edition behind the reader can re-price itself without a second DB read.
   */
  onPaceMeasured?: (personalWpm: number) => void;
  /**
   * Issue — "Peek inside before packing". A sample story is read exactly like a
   * packed one (theme, `Aa`, scroll progress) but nothing is saved: no read
   * flag, no bookmark, no highlight, no scroll position. The footer instead
   * offers the one next step — a real flight download.
   */
  preview?: boolean;
  /** This preview came from a friend's link: credit the publisher up front. */
  shared?: boolean;
  /** Preview footer CTA: close the sample and start packing. */
  onDownloadForFlight?: () => void;
};

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "unknown";
  }
}

/**
 * Issue #47 — is the packed hero already the first picture in the body?
 *
 * `heroImage` is normally `imageUrls[0]`, which can be the article's own lead
 * photo. Rendering it again above the column would print the same frame twice,
 * so the paths are compared without `./`, query strings or hosts.
 */
function samePackedImage(a: string, b: string): boolean {
  const normalize = (value: string) =>
    value.trim().split(/[?#]/)[0].replace(/^\.?\//, "");
  return normalize(a) === normalize(b);
}

/** One icon button in the auto-hiding bar. */
function BarButton({
  label,
  shortLabel,
  testId,
  onClick,
  pressed,
  disabled,
  children,
}: {
  label: string;
  /** T16a+c-b: the on-screen word when the full label would crowd the bar. */
  shortLabel?: string;
  testId: string;
  onClick: () => void;
  pressed?: boolean;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      data-testid={testId}
      onClick={onClick}
      disabled={disabled}
      className={`flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-35 ${
        pressed ? "text-accent" : "text-muted hover:text-ink"
      }`}
    >
      {children}
      <span aria-hidden className="text-[0.75rem] font-semibold uppercase tracking-[0.08em]">
        {shortLabel ?? label}
      </span>
    </button>
  );
}

export default function ArticleReader({
  story,
  stories,
  isStoryHidden,
  onClose,
  onNavigate,
  onStoryPatch,
  onPaceMeasured,
  preview = false,
  shared = false,
  onDownloadForFlight,
}: ArticleReaderProps) {
  const content = story.content;
  const { theme, setTheme } = useTheme();
  const contentFilters = useContentFilters();

  /**
   * Issue #45 — defence in depth for the one place the app renders stored HTML.
   *
   * `scripts/build-feeds.mjs` already sanitizes every body with DOMPurify before
   * it is packed, but IndexedDB is a mutable surface on the device itself: a
   * hand-edited row, a restored backup or a future packing bug must never become
   * executable markup. Memoized on the body so scrolling never re-sanitizes a
   * 40 KB story, and `RETURN_DOM`-free (a plain string) so React still owns it.
   */
  const [parked] = useState<ReadonlySet<string>>(
    () => new Set(preview ? [] : (story.article.pendingImages ?? []))
  );
  const safeHtml = useMemo(
    () => (content ? parkPendingPhotos(DOMPurify.sanitize(content.html), parked) : ""),
    [content, parked]
  );
  /** Photos of this story that are not on the device yet. */
  const [photosLeft, setPhotosLeft] = useState(parked.size);
  const [photosMissing, setPhotosMissing] = useState(0);
  const photos = usePhotoBackfill();
  const online = useOnlineStatus();

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  const lastTop = useRef(0);
  const progressRef = useRef(0);
  const saveTimer = useRef<number | null>(null);
  const toastTimer = useRef<number | null>(null);
  /** Read once, before this visit writes anything of its own. */
  const [resume] = useState(() => (preview ? story.article : resumePosition(story.article)));
  const lastPosition = useRef<ReadingPosition>(resume);
  const restored = useRef(false);
  /** The place being held while photos above it load; `null` once the reader moves. */
  const holding = useRef<ReadingAnchor | null>(null);
  const anchorRef = useRef<ReadingAnchor | null>(null);
  /** Scrolled since the last save. */
  const moved = useRef(false);
  const completed = useRef(false);
  const opened = useRef<string | null>(null);
  const selectionTimer = useRef<number | null>(null);
  const noteRef = useRef<HTMLTextAreaElement | null>(null);
  // T13a: how long this story has *really* been read, and when it was last touched.
  const sessionRef = useRef<ReadingSession>(createReadingSession(Date.now()));
  const lastInteractionRef = useRef(Date.now());

  const [fontSize, setFontSize] = useState(18);
  const [fontFamily, setFontFamily] = useState<FontFamily>("serif");
  const [lineSpacing, setLineSpacing] = useState<ReaderLineSpacing>("calm");
  const [typographyOpen, setTypographyOpen] = useState(false);
  // v2.2c — the source badge opens a source browse + quick-mute sheet.
  const [sourceSheetOpen, setSourceSheetOpen] = useState(false);
  const [pendingSourceJump, setPendingSourceJump] = useState<EditionStory | null>(null);
  const sourceBadgeRef = useRef<HTMLButtonElement | null>(null);
  const sourceSheetWasOpen = useRef(false);
  const [progressMode, setProgressMode] = useState<ReaderProgressMode>("remaining");
  // T19b-d-a — the picture viewer's zoom survives a close, a story and a reload.
  const [imageZoom, setImageZoom] = useState<ReaderImageZoom>(1);
  const [progress, setProgress] = useState(0);
  const [barHidden, setBarHidden] = useState(false);
  const [bookmarked, setBookmarked] = useState(story.article.isBookmarked);
  const [toast, setToast] = useState<string | null>(null);
  // Issue #47 — the verified hero photo may fail to decode on a partial pack;
  // the column then simply opens without a frame instead of a broken one.
  const [heroFailed, setHeroFailed] = useState(false);
  // T6b: the passage currently selected inside the story body, if any.
  const [pendingHighlight, setPendingHighlight] = useState<string | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [note, setNote] = useState("");
  const [savingHighlight, setSavingHighlight] = useState(false);
  // T16b — the picture currently lifted onto its own screen, if any.
  const [viewedImage, setViewedImage] = useState<ViewedImage | null>(null);
  const lastViewedImage = useRef<ViewedImage | null>(null);
  // T19b-d-b — every packed picture in this story, in reading order, plus the
  // one on screen, so a swipe/arrow key can step through them in place.
  const [storyImages, setStoryImages] = useState<ViewedImage[]>([]);
  const [imageIndex, setImageIndex] = useState(0);
  const lastViewedIndex = useRef(0);

  const articleId = story.article.id;
  const topicId = content?.topicId ?? story.article.topicId;
  // v2.2c — the publisher is matched by normalized display name, exactly like
  // the content-filter store, so casing/spacing drift cannot split a source.
  const sourceKey = normalizeSourceKey(content?.sourceName ?? "");
  const sourceMuted = Boolean(
    sourceKey && contentFilters.mutedSources.includes(sourceKey)
  );
  const sourceStories = useMemo(
    () =>
      !sourceKey
        ? []
        : stories.filter((entry) => {
            if (entry.article.id === articleId || !entry.content) return false;
            return normalizeSourceKey(entry.content.sourceName) === sourceKey;
          }),
    [stories, articleId, sourceKey]
  );
  // T13a-b-b — the edition prices this story at the traveller's measured pace;
  // a bare Saved-library pair falls back to the packed estimate.
  const readMinutes =
    story.readMinutes ?? content?.readMinutes ?? story.article.readMinutes ?? 0;

  // Issue #47 — the packer's verified hero, rendered once at the top of the
  // story unless the body already opens with that exact picture.
  const heroSource = content?.heroImage ?? null;
  const firstBodyImage =
    content?.html?.match(/<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i)?.[1] ?? null;
  const heroImage =
    heroSource && !heroFailed && !(firstBodyImage && samePackedImage(firstBodyImage, heroSource))
      ? resolveCatalogUrl(heroSource)
      : null;

  // The traveller's own type preference, read once per open.
  useEffect(() => {
    let cancelled = false;

    void (async () => {
      const [size, family, spacing, mode, zoom] = await Promise.all([
        getPreference("fontSize"),
        getPreference("fontFamily"),
        getPreference("readerLineSpacing"),
        getPreference("readerProgressMode"),
        getPreference("readerImageZoom"),
      ]);
      if (cancelled) return;
      setFontSize(Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, size)));
      setFontFamily(family);
      setLineSpacing(spacing);
      setProgressMode(mode === "percent" ? "percent" : "remaining");
      setImageZoom(zoom === 2 ? 2 : 1);
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  // One `article_opened` per story visit — anonymous counts only.
  useEffect(() => {
    if (!content || opened.current === articleId) return;
    opened.current = articleId;
    void trackEvent("article_opened", {
      topicId,
      sourceId: content.sourceId ?? "unknown",
      hasHeroImage: Boolean(content.heroImage),
      readMinutes,
      resumed: story.article.scrollProgress > 0.02,
    });
  }, [
    content,
    articleId,
    topicId,
    readMinutes,
    story.article.scrollProgress,
  ]);

  const savePosition = useCallback(() => {
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = null;
    // A sample preview never writes reading state: the story is not on this
    // device, so a saved scroll position would have nothing to resume.
    if (preview || !moved.current) return;
    moved.current = false;
    const position = {
      scrollProgress: progressRef.current,
      scrollAnchor: anchorRef.current ?? undefined,
      lastReadAt: Date.now(),
    };
    lastPosition.current = position;
    onStoryPatch(articleId, position);
    void saveReadingPosition(articleId, position);
  }, [articleId, onStoryPatch, preview]);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), TOAST_MS);
  }, []);

  const originalUrl = webUrl(content?.url);
  const share = useCallback(
    (surface: StoryShareSurface) => {
      if (!content) return;
      void shareStory(
        {
          id: articleId,
          title: content.title,
          sourceName: content.sourceName,
          url: content.url,
          fromMyFeeds: topicId === MY_FEEDS_TOPIC_ID,
          packedAt: story.article.packedAt,
        },
        surface
      ).then((outcome) => {
        if (outcome === "clipboard") showToast(SHARE_COPIED_MESSAGE);
        else if (outcome === "failed") showToast(SHARE_FAILED_MESSAGE);
      });
    },
    [articleId, content, showToast, story.article.packedAt, topicId]
  );

  useEffect(() => {
    return () => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
    };
  }, []);

  /**
   * T6b — capture the passage under the traveller's selection.
   *
   * Only a selection fully inside the sanitized story body counts: dragging the
   * finger across the toolbar or the headline must never offer to "highlight"
   * chrome. Whitespace normalisation lives in `src/lib/highlights.ts`, so the
   * pill preview and the stored row always agree.
   */
  const readSelection = useCallback((): string | null => {
    const root = bodyRef.current;
    const selection = window.getSelection();
    if (!root || !selection || selection.isCollapsed) return null;

    const { anchorNode, focusNode } = selection;
    if (
      !anchorNode ||
      !focusNode ||
      !root.contains(anchorNode) ||
      !root.contains(focusNode)
    ) {
      return null;
    }

    return normalizeHighlightText(selection.toString()) || null;
  }, []);

  const captureSelection = useCallback(() => {
    const text = readSelection();
    if (!text) return;
    setPendingHighlight((current) => (current === text ? current : text));
  }, [readSelection]);

  // `selectionchange` covers long-press handles on touch and Shift+arrows on a
  // keyboard. It fires many times while a selection settles, so it is debounced
  // — and it only ever *adds* a pending highlight, because tapping the pill
  // collapses the selection but must not remove the passage that was captured.
  useEffect(() => {
    // Highlights belong to a packed story; a sample has no row to attach to.
    if (preview) return;

    const onSelectionChange = () => {
      if (selectionTimer.current) window.clearTimeout(selectionTimer.current);
      selectionTimer.current = window.setTimeout(captureSelection, SELECTION_SETTLE_MS);
    };

    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      document.removeEventListener("selectionchange", onSelectionChange);
      if (selectionTimer.current) window.clearTimeout(selectionTimer.current);
    };
  }, [captureSelection, preview]);

  useEffect(() => {
    if (composerOpen) noteRef.current?.focus();
  }, [composerOpen]);

  const closeComposer = useCallback(() => {
    setComposerOpen(false);
    setNote("");
  }, []);

  // Issue fix — the sheet owns one browser history entry, so Android/browser
  // Back dismisses it without leaving the story: `#article/<id>` stays
  // underneath. Cancel/Save consume that entry like every other overlay, so the
  // next Back still closes the reader instead of "pressing twice".
  useOverlayHistory({
    open: composerOpen,
    stateKey: "preflightHighlight",
    onOpen: () => {
      // A forward navigation can only restore a sheet there is a passage for.
      if (pendingHighlight) setComposerOpen(true);
    },
    onClose: closeComposer,
  });

  // T16a+c-a — the `Aa` popover is an overlay too: Browser/Android Back closes
  // it and leaves the story underneath exactly where it was.
  useOverlayHistory({
    open: typographyOpen,
    stateKey: "preflightTypography",
    onOpen: () => setTypographyOpen(true),
    onClose: () => setTypographyOpen(false),
  });

  // T16b — the picture viewer stacks above the whole reader. Back closes the
  // viewer only; the story stays exactly where it was. A forward navigation can
  // restore the same picture, so the last one viewed is remembered.
  useOverlayHistory({
    open: Boolean(viewedImage),
    stateKey: "preflightImageViewer",
    onOpen: () => {
      if (lastViewedImage.current) setViewedImage(lastViewedImage.current);
      setImageIndex(lastViewedIndex.current);
    },
    onClose: () => setViewedImage(null),
  });

  // v2.2c — the Source sheet stacks above the reader on its own history entry,
  // so browser/Android Back closes the sheet and leaves the story on screen.
  useOverlayHistory({
    open: sourceSheetOpen,
    stateKey: "preflightSourceSheet",
    onOpen: () => setSourceSheetOpen(true),
    onClose: () => setSourceSheetOpen(false),
  });

  // Put focus back on the source badge after the sheet closes without leaving
  // the story (a story jump unmounts this reader instead).
  useEffect(() => {
    if (sourceSheetOpen) {
      sourceSheetWasOpen.current = true;
      return;
    }
    if (!sourceSheetWasOpen.current) return;
    sourceSheetWasOpen.current = false;
    sourceBadgeRef.current?.focus({ preventScroll: true });
  }, [sourceSheetOpen]);

  // A story jump must consume the sheet's history entry *before* the new story
  // pushes its own reader entry; otherwise Back would walk through a stale
  // source-sheet stop. Wait for the popstate/hashchange from `useOverlayHistory`.
  useEffect(() => {
    if (!pendingSourceJump || sourceSheetOpen) return;

    let finished = false;
    const hasSheetEntry = () =>
      overlayKeysFromHash(window.location.hash).includes("preflightSourceSheet");

    const finish = () => {
      if (finished || hasSheetEntry()) return;
      finished = true;
      const target = pendingSourceJump;
      setPendingSourceJump(null);
      onNavigate(target);
    };

    if (!hasSheetEntry()) {
      finish();
      return;
    }

    window.addEventListener("popstate", finish);
    window.addEventListener("hashchange", finish);
    return () => {
      window.removeEventListener("popstate", finish);
      window.removeEventListener("hashchange", finish);
    };
  }, [pendingSourceJump, sourceSheetOpen, onNavigate]);

  // The popover belongs to the bar, so a bar that slides away takes it along.
  useEffect(() => {
    if (barHidden && typographyOpen) setTypographyOpen(false);
  }, [barHidden, typographyOpen]);

  // A tap anywhere outside the popover (and its trigger) dismisses it.
  useEffect(() => {
    if (!typographyOpen) return;

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target?.closest) return;
      if (target.closest('[data-testid="reader-typography-popover"]')) return;
      if (target.closest('[data-testid="reader-typography"]')) return;
      setTypographyOpen(false);
    };

    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [typographyOpen]);

  const saveHighlight = useCallback(async () => {
    if (!pendingHighlight || savingHighlight) return;

    setSavingHighlight(true);
    const saved = await addHighlight({
      articleId,
      text: pendingHighlight,
      note,
      storyTitle: content?.title,
      storySource: content?.sourceName,
    });
    setSavingHighlight(false);

    if (!saved) {
      showToast("This device could not save that highlight.");
      return;
    }

    setComposerOpen(false);
    setNote("");
    setPendingHighlight(null);
    window.getSelection()?.removeAllRanges();
    showToast("Highlight saved");
    // Length and presence of a note only — the quoted text never leaves the device.
    void trackEvent("highlight_created", {
      topicId,
      sourceId: content?.sourceId ?? "unknown",
      textLength: saved.text.length,
      hasNote: Boolean(saved.note),
    });
  }, [pendingHighlight, savingHighlight, articleId, note, showToast, topicId, content]);

  /**
   * P0 — lock the page behind the overlay.
   *
   * The reader is its own scroll container, but the document underneath is still
   * scrollable, so Chromium paints a second (light grey) scrollbar on the right —
   * painfully visible in Cabin dim, where the page scrollbar ignores the theme.
   * Locking `body` overflow while the reader is mounted leaves exactly one
   * scrollbar. The padding compensation keeps the cover from shifting sideways
   * when the page scrollbar disappears.
   */
  useEffect(() => {
    const body = document.body;
    const previousOverflow = body.style.overflow;
    const previousPaddingRight = body.style.paddingRight;
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;

    body.style.overflow = "hidden";
    if (scrollbarWidth > 0) body.style.paddingRight = `${scrollbarWidth}px`;

    return () => {
      body.style.overflow = previousOverflow;
      body.style.paddingRight = previousPaddingRight;
    };
  }, []);

  /** Put the held paragraph back on the reading line; `false` if nothing is held. */
  const holdPlace = useCallback((): boolean => {
    const el = scrollRef.current;
    const body = bodyRef.current;
    if (!el || !body || !holding.current) return false;
    const top = anchorScrollTop(el, body, holding.current);
    if (top === null) {
      holding.current = null;
      return false;
    }
    if (Math.abs(el.scrollTop - top) > 1) el.scrollTop = top;
    lastTop.current = el.scrollTop;
    return true;
  }, []);

  // Resume where the reader left off. A layout effect measures the real height
  // before paint, and one animation frame later re-checks it in case an image
  // changed the column height.
  useLayoutEffect(() => {
    if (!content || restored.current) return;
    const el = scrollRef.current;
    if (!el) return;

    restored.current = true;
    const saved = resume.scrollProgress;
    // A finished (or barely begun) story starts from the top.
    holding.current = (saved > 0.02 && saved < 0.98 && resume.scrollAnchor) || null;
    anchorRef.current = resume.scrollAnchor ?? null;

    const measure = () => {
      const max = el.scrollHeight - el.clientHeight;

      if (max <= 0) {
        // A story short enough to fit on one screen is already fully read.
        progressRef.current = 1;
        moved.current = true;
        setProgress(1);
        return;
      }

      if (saved > 0.02 && saved < 0.98) {
        if (holdPlace()) {
          progressRef.current = saved;
          setProgress(saved);
          return;
        }
        el.scrollTop = saved * max;
        lastTop.current = el.scrollTop;
        progressRef.current = saved;
        setProgress(saved);
      }
    };

    measure();
    const frame = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(frame);
  }, [content, resume, holdPlace]);

  // The copy was newer, so the database missed that write: repeat it now.
  useEffect(() => {
    if (resume === story.article || preview || resume.lastReadAt === story.article.lastReadAt) return;
    onStoryPatch(articleId, resume);
    void saveReadingPosition(articleId, resume);
    // Once per opening; later changes to the row come from this reader.
  }, [resume]);

  // Photos take up no room until they load, so the page keeps growing after it
  // opens. Stay on the same paragraph through that, until the reader takes over.
  useEffect(() => {
    const el = scrollRef.current;
    const page = el?.firstElementChild;
    if (!el || !page) return;
    const observer = new ResizeObserver(() => holdPlace());
    observer.observe(page);
    const release = () => {
      holding.current = null;
    };
    const touches = ["pointerdown", "touchstart", "wheel", "keydown"] as const;
    for (const name of touches) window.addEventListener(name, release, { capture: true, passive: true });
    return () => {
      observer.disconnect();
      for (const name of touches) window.removeEventListener(name, release, { capture: true });
    };
  }, [content, holdPlace]);

  // Show each parked photo once it is on the device.
  useEffect(() => {
    if (parked.size === 0) return;
    let closed = false;
    setPhotosMissing(0);
    const refresh = async () => {
      const row = await db.articles.get(articleId).catch(() => undefined);
      if (closed) return;
      const pending = new Set(row?.pendingImages ?? []);
      if (bodyRef.current && scrollRef.current) {
        void showSavedPhotos(bodyRef.current, scrollRef.current, pending).then((missing) => {
          if (!closed && missing > 0) setPhotosMissing((count) => count + missing);
        });
      }
      setPhotosLeft(pending.size);
    };
    void refresh();
    const unsubscribe = subscribePhotosSaved(() => void refresh());
    return () => {
      closed = true;
      unsubscribe();
    };
  }, [articleId, parked, safeHtml]);

  // Keep the external-link targets safe for the online case.
  useEffect(() => {
    const root = bodyRef.current;
    if (!root) return;

    root.querySelectorAll("a[href]").forEach((anchor) => {
      anchor.setAttribute("target", "_blank");
      anchor.setAttribute("rel", "noopener noreferrer");
    });

    root.querySelectorAll("img[src]").forEach(makeZoomable);

    // Issue — a sample preview's pictures ride the live network, so one can 404
    // or fail to decode. Drop a failed picture (and its lone figure) instead of
    // leaving an empty frame; a packed story keeps its own verified bytes.
    if (preview) {
      root.querySelectorAll<HTMLImageElement>("img").forEach((image) => {
        const drop = () => {
          const figure = image.closest("figure");
          if (figure && figure.querySelectorAll("img").length <= 1) figure.remove();
          else image.remove();
        };

        if (image.complete && image.naturalWidth === 0) drop();
        else image.addEventListener("error", drop, { once: true });
      });
    } else {
      // A photo that never made it onto the device leaves no broken frame. It is
      // hidden, not removed, so saved reading places still count the same blocks.
      root.querySelectorAll<HTMLImageElement>("img").forEach((image) => {
        const hide = () => {
          const figure = image.closest("figure");
          const frame = figure && figure.querySelectorAll("img").length <= 1 ? figure : image;
          frame.style.display = "none";
        };
        if (image.getAttribute("src") && image.complete && image.naturalWidth === 0) hide();
        else image.addEventListener("error", hide, { once: true });
      });
    }
  }, [content, preview]);

  /** Work out the paragraph on the reading line, if the reader has moved. */
  const noteAnchor = useCallback(() => {
    if (!moved.current || !scrollRef.current || !bodyRef.current) return;
    if (scrollRef.current.clientHeight === 0) return;
    anchorRef.current = readAnchor(scrollRef.current, bodyRef.current);
  }, []);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;

    if (holding.current && bodyRef.current) {
      // Our own correction, not reading: keep the saved place as it is. Assistive
      // tech can scroll without touching anything, so a real move still counts.
      const held = anchorScrollTop(el, bodyRef.current, holding.current);
      if (held !== null && Math.abs(el.scrollTop - held) < 24) return;
      holding.current = null;
    }

    const max = el.scrollHeight - el.clientHeight;
    const next = max > 0 ? Math.min(1, Math.max(0, el.scrollTop / max)) : 1;

    progressRef.current = next;
    setProgress(next);

    // Downward reading hides the bar; scrolling back up brings it home.
    const delta = el.scrollTop - lastTop.current;
    if (Math.abs(delta) > 6) {
      setBarHidden(delta > 0 && el.scrollTop > 64);
      lastTop.current = el.scrollTop;
    }

    moved.current = true;
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      noteAnchor();
      savePosition();
    }, SCROLL_SAVE_MS);
  }, [noteAnchor, savePosition]);

  // Save at once when the reader leaves: by closing the story, or by switching
  // app or tab, since a phone may close a page in the background without notice.
  useLayoutEffect(() => {
    if (preview) return;
    const tab = resolveTab() === "saved" ? "saved" : "edition";
    const remember = () => {
      const { scrollProgress, scrollAnchor, lastReadAt } = lastPosition.current;
      rememberOpenStory(articleId, tab, { scrollProgress, scrollAnchor, lastReadAt });
    };
    remember();
    const save = () => {
      noteAnchor();
      savePosition();
    };
    const leave = () => {
      save();
      remember();
    };
    const onHide = () => {
      if (document.visibilityState === "hidden") leave();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", leave);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", leave);
      save();
      forgetOpenStory();
    };
  }, [articleId, preview, noteAnchor, savePosition]);

  // A background download keeps the story that is open (see `openStory.ts`).
  useEffect(() => (preview ? undefined : holdOpenStory(articleId)), [articleId, preview]);

  /**
   * T13a — measure the story's *active* reading time.
   *
   * A story left open on a tray table, or a phone face-down in a pocket, is not
   * being read: `tickReadingSession()` credits an interval only while the page
   * is visible **and** the traveller touched it inside the idle window. The
   * flush in the cleanup closes the last partial interval, so closing a story
   * does not silently lose the seconds since the previous tick.
   */
  useEffect(() => {
    if (!content) return;

    const noteInteraction = () => {
      lastInteractionRef.current = Date.now();
    };

    const tick = () => {
      sessionRef.current = tickReadingSession(sessionRef.current, {
        now: Date.now(),
        visible: document.visibilityState === "visible",
        lastInteractionAt: lastInteractionRef.current,
      });
    };

    const timer = window.setInterval(tick, SESSION_TICK_MS);
    document.addEventListener("visibilitychange", tick);
    // Capture catches the reader column's own scroll, not just the window's.
    window.addEventListener("scroll", noteInteraction, { capture: true, passive: true });
    window.addEventListener("pointerdown", noteInteraction, { passive: true });
    window.addEventListener("keydown", noteInteraction);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      window.removeEventListener("scroll", noteInteraction, true);
      window.removeEventListener("pointerdown", noteInteraction);
      window.removeEventListener("keydown", noteInteraction);

      // A sample preview is not a packed story, so leaving it early says
      // nothing about the feed and nothing about the traveller's pace.
      if (preview) return;

      // Close the interval that was still open when the story was dismissed.
      tick();
      const activeMs = sessionRef.current.activeMs;

      // A skim is a signal about the feed, so it is recorded — but only when the
      // traveller really spent time on the story and then left early.
      if (
        !shouldReportAbandonment({
          activeMs,
          progress: progressRef.current,
          completed: completed.current,
          alreadyRead: story.article.isRead,
        })
      ) {
        return;
      }

      void trackEvent("article_abandoned", {
        topicId,
        sourceId: content?.sourceId ?? "unknown",
        activeSeconds: Math.round(activeMs / 1000),
        scrollPercent: Math.round(progressRef.current * 100),
      });
    };
  }, [content, topicId, story.article.isRead, preview]);

  // Finishing a story takes its minutes off the edition's clock, and — when the
  // sample was long enough to trust — teaches the device how fast this traveller
  // reads, so a later flight can be priced honestly.
  useEffect(() => {
    // A sample story is never "finished" for the edition: marking it read would
    // write a row for something that was never downloaded, and the sample's
    // pace is not a real reading session.
    if (preview) return;
    if (progress < COMPLETE_AT || completed.current) return;
    completed.current = true;

    if (story.article.isRead) return;

    onStoryPatch(articleId, { isRead: true });
    void setArticleRead(articleId, true);

    const activeMs = sessionRef.current.activeMs;

    void (async () => {
      const pace = await recordReadingPace({
        words: content?.wordCount ?? 0,
        activeMs,
      });

      // T13a-b-b — the edition is already on screen behind the reader; re-price
      // it now, so "42m left" becomes this traveller's real time when they close
      // the story rather than after a reload.
      if (pace) onPaceMeasured?.(pace.personalWpm);

      // Counts and a bucket only: the pace, the words and the title never reach
      // the analytics queue.
      await trackEvent("article_completed", {
        topicId,
        sourceId: content?.sourceId ?? "unknown",
        readMinutes,
        activeSeconds: Math.round(activeMs / 1000),
        ...(pace ? { wpmBucket: pace.bucket } : {}),
      });
    })();
  }, [
    progress,
    articleId,
    topicId,
    readMinutes,
    onStoryPatch,
    onPaceMeasured,
    story.article.isRead,
    content,
    preview,
  ]);

  // Focus the dialog itself on open: screen readers announce it, and the first
  // Tab starts inside the story instead of on the page behind the overlay.
  useLayoutEffect(() => {
    dialogRef.current?.focus();
  }, []);

  /**
   * Keep Tab inside the modal. The reader covers the whole screen, so letting
   * focus wander onto the cover behind it would be a keyboard dead end.
   */
  const handleDialogKeyDown = useCallback((event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key !== "Tab") return;

    const node = dialogRef.current;
    if (!node) return;

    // `[inert]` is skipped: the auto-hidden toolbar must never be tabbable.
    const focusable = Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
      (element) => element.closest("[inert]") === null && element.getClientRects().length > 0
    );

    if (focusable.length === 0) {
      event.preventDefault();
      return;
    }

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;

    if (event.shiftKey) {
      if (active === first || active === node) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last) {
      event.preventDefault();
      first.focus();
    }
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;

      // v2.2c — the Source sheet is the topmost layer when it is open.
      if (sourceSheetOpen) {
        setSourceSheetOpen(false);
        return;
      }

      // Issue fix: the sheet owns Escape while it is open. Dismissing the sheet
      // must never close the story underneath it — and because Back now leaves
      // the sheet's own history entry in place, closing the reader here would
      // strand that entry.
      if (composerOpen) {
        closeComposer();
        return;
      }

      // T16a+c-a — Escape peels off one layer at a time.
      if (typographyOpen) {
        setTypographyOpen(false);
        return;
      }

      // T16b — the picture viewer sits above the story; Escape closes it first.
      if (viewedImage) {
        setViewedImage(null);
        return;
      }

      onClose();
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    onClose,
    composerOpen,
    closeComposer,
    typographyOpen,
    viewedImage,
    sourceSheetOpen,
  ]);

  const toggleBookmark = useCallback(() => {
    const next = !bookmarked;
    setBookmarked(next);
    onStoryPatch(articleId, { isBookmarked: next });
    void setArticleBookmarked(articleId, next);
    void trackEvent("article_bookmarked", {
      bookmarked: next,
      topicId,
      sourceId: content?.sourceId ?? "unknown",
    });
  }, [bookmarked, articleId, topicId, onStoryPatch, content?.sourceId]);

  /** v2.2c — open the Source sheet and count only its shape. */
  const openSourceSheet = useCallback(() => {
    if (!content) return;
    setSourceSheetOpen(true);
    void trackEvent("source_sheet_opened", {
      stories: sourceStories.length,
      muted: sourceMuted,
      preview,
    });
  }, [content, sourceStories.length, sourceMuted, preview]);

  /** v2.2c — jump to another story from the same publisher in this pack. */
  const jumpToSourceStory = useCallback(
    (target: EditionStory) => {
      if (preview) return;
      const index = sourceStories.findIndex(
        (entry) => entry.article.id === target.article.id
      );
      void trackEvent("source_story_opened", {
        position: index >= 0 ? index + 1 : 1,
        total: sourceStories.length,
      });
      setPendingSourceJump(target);
      setSourceSheetOpen(false);
    },
    [preview, sourceStories]
  );

  /** v2.2c — quick-mute/unmute this publisher from inside the reader. */
  const toggleSourceMute = useCallback(() => {
    if (preview || !content || !sourceKey) return;
    const changed = sourceMuted
      ? unmuteSource(content.sourceName)
      : muteSource(content.sourceName);
    if (!changed) return;

    const next = readContentFilters();
    void trackEvent("content_filter_changed", {
      action: sourceMuted ? "source_unmuted" : "source_muted",
      blockedWords: next.blockedWords.length,
      mutedSources: next.mutedSources.length,
      hidden: stories.filter((entry) => isArticleFiltered(entry.content, next)).length,
    });
  }, [preview, content, sourceKey, sourceMuted, stories]);

  const changeFontSize = useCallback(
    (delta: number) => {
      const next = Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, fontSize + delta));
      if (next === fontSize) return;

      setFontSize(next);
      void setPreference("fontSize", next);
      // The size bucket only — never the rendered text or the story it came from.
      void trackEvent("font_size_changed", { fontSize: next });
    },
    [fontSize]
  );

  // T16a+c-a — typeface and spacing report their slugs only, never the text.
  const changeTypeface = useCallback(
    (next: FontFamily) => {
      if (next === fontFamily) return;
      setFontFamily(next);
      void setPreference("fontFamily", next);
      void trackEvent("typography_changed", { typeface: next, spacing: lineSpacing });
    },
    [fontFamily, lineSpacing]
  );

  const changeLineSpacing = useCallback(
    (next: ReaderLineSpacing) => {
      if (next === lineSpacing) return;
      setLineSpacing(next);
      void setPreference("readerLineSpacing", next);
      void trackEvent("typography_changed", { typeface: fontFamily, spacing: next });
    },
    [fontFamily, lineSpacing]
  );

  // T16a+c-b — one tap flips the pill between "~12m left" and "48% read". The
  // choice is a preference that follows the traveller to the next story, and
  // only the mode slug is counted.
  const toggleProgressMode = useCallback(() => {
    const next: ReaderProgressMode = progressMode === "percent" ? "remaining" : "percent";
    setProgressMode(next);
    void setPreference("readerProgressMode", next);
    void trackEvent("reader_progress_mode_changed", { mode: next });
  }, [progressMode]);

  const cycleTheme = useCallback(() => {
    const index = THEME_CYCLE.findIndex((entry) => entry.id === theme);
    const next = THEME_CYCLE[(index + 1) % THEME_CYCLE.length];
    setTheme(next.id);
    void trackEvent("theme_changed", { theme: next.id, previousTheme: theme });
  }, [theme, setTheme]);

  /**
   * T19b-d-b — every packed `<img>` the story actually rendered, in reading
   * order. Reading the live DOM (rather than the HTML string) means a picture
   * hidden by the sanitiser or missing its `src` simply is not in the list, so
   * a swipe can never land on an empty frame.
   */
  const collectStoryImages = useCallback((): ViewedImage[] => {
    const root = bodyRef.current;
    if (!root) return [];

    return Array.from(root.querySelectorAll("img")).flatMap((image) => {
      const src = image.currentSrc || image.getAttribute("src") || "";
      if (!src) return [];
      return [
        {
          src,
          alt: image.getAttribute("alt")?.trim() ?? "",
          caption:
            image.closest("figure")?.querySelector("figcaption")?.textContent?.trim() || null,
        },
      ];
    });
  }, []);

  /**
   * T16b — lift one packed picture onto the full-screen viewer.
   *
   * The `alt` and the nearest `figcaption` travel with it, so a diagram that is
   * too small to read in the column still has its explanation on screen. Only
   * the chapter id is counted; neither the image URL nor its text leaves the
   * device.
   */
  const openImage = useCallback(
    (image: HTMLImageElement) => {
      const src = image.currentSrc || image.getAttribute("src") || "";
      if (!src) return;

      const alt = image.getAttribute("alt")?.trim() ?? "";
      const caption =
        image.closest("figure")?.querySelector("figcaption")?.textContent?.trim() || null;

      const next = { src, alt, caption };
      const images = collectStoryImages();
      const index = Math.max(
        0,
        images.findIndex((entry) => entry.src === src)
      );

      setStoryImages(images);
      setImageIndex(index);
      lastViewedIndex.current = index;
      lastViewedImage.current = next;
      setViewedImage(next);
      void trackEvent("article_image_zoomed", { topicId });
    },
    [topicId, collectStoryImages]
  );

  /**
   * T19b-d-b — step to the previous/next picture without closing the viewer.
   *
   * A swipe or arrow key at either end simply stops; it never wraps around, and
   * it never dismisses the viewer. Only the direction is counted, never the
   * picture, its URL or its text.
   */
  const navigateImage = useCallback(
    (delta: -1 | 1) => {
      const total = storyImages.length;
      if (total < 2) return;

      const nextIndex = Math.min(total - 1, Math.max(0, imageIndex + delta));
      if (nextIndex === imageIndex) return;

      const next = storyImages[nextIndex];
      if (!next) return;

      setImageIndex(nextIndex);
      lastViewedIndex.current = nextIndex;
      lastViewedImage.current = next;
      setViewedImage(next);
      void trackEvent("article_image_navigated", { direction: delta > 0 ? "next" : "prev" });
    },
    [imageIndex, storyImages]
  );

  /**
   * T19b-d-a — flip the picture viewer between fit (`1x`) and zoom (`2x`) and
   * remember the choice. The next picture opens at the level this traveller
   * last chose, which is the whole point on a phone full of diagrams; only the
   * level itself is counted.
   */
  const toggleImageZoom = useCallback(() => {
    const next: ReaderImageZoom = imageZoom === 2 ? 1 : 2;
    setImageZoom(next);
    void setPreference("readerImageZoom", next);
    void trackEvent("reader_image_zoom_changed", { zoom: next });
  }, [imageZoom]);

  /**
   * Offline links must not dead-end. With the radios off, the tap is captured and
   * the URL is queued for "Read After Landing"; online, the browser opens it in a
   * new tab as usual. A tapped picture zooms instead, even when a feed wrapped
   * it in a link.
   */
  const handleBodyClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const image = (event.target as HTMLElement | null)?.closest?.("img");
      if (image) {
        event.preventDefault();
        openImage(image as HTMLImageElement);
        return;
      }

      const anchor = (event.target as HTMLElement | null)?.closest?.("a");
      if (!anchor) return;

      const href = anchor.getAttribute("href") ?? "";
      if (!/^https?:\/\//i.test(href)) return;
      if (isConnected()) return;

      event.preventDefault();
      event.stopPropagation();

      const title = anchor.textContent?.trim() || href;
      void queueLink({
        url: href,
        title,
        fromArticleId: articleId,
        fromTitle: content?.title,
      }).then((saved) => {
        showToast(
          saved === "saved"
            ? "Saved for later"
            : saved === "already"
              ? "Already saved for later"
              : "This device could not save that link."
        );
      });
      void trackEvent("offline_link_queued", { host: hostOf(href) });
    },
    [articleId, content?.title, showToast, openImage]
  );

  /** T16b — Enter/Space on a focused picture opens the same viewer as a tap. */
  const handleBodyKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key !== "Enter" && event.key !== " ") return;

      const image = (event.target as HTMLElement | null)?.closest?.("img");
      if (!image) return;

      event.preventDefault();
      openImage(image as HTMLImageElement);
    },
    [openImage]
  );

  const index = stories.findIndex((entry) => entry.article.id === articleId);
  const nextStory =
    index >= 0
      ? (stories.slice(index + 1).find((entry) => !isStoryHidden?.(entry)) ?? null)
      : null;
  const themeEntry = THEME_CYCLE.find((entry) => entry.id === theme) ?? THEME_CYCLE[0];
  const ThemeIcon = themeEntry.icon;

  // T16a+c-b — the bar's live readout. "Done" lands at the same 90% that marks
  // the story finished, so the pill never promises time that is already gone.
  const pillFinished = progress >= COMPLETE_AT;
  const minutesLeft = Math.max(1, Math.ceil((1 - progress) * readMinutes));
  const percentRead = Math.min(100, Math.max(0, Math.round(progress * 100)));
  // A story packed without an estimate can only be honest about the percentage.
  const pillShowsPercent = progressMode === "percent" || readMinutes <= 0;
  const pillValue = pillFinished
    ? "Done"
    : pillShowsPercent
      ? `${percentRead}%`
      : `~${minutesLeft}m`;
  const pillLabel = pillFinished ? "End" : pillShowsPercent ? "Read" : "Left";
  const pillDescription = pillFinished
    ? "Story finished"
    : pillShowsPercent
      ? `${percentRead}% read. Show time left`
      : `About ${minutesLeft} minute${minutesLeft === 1 ? "" : "s"} left. Show percent read`;

  if (!content) {
    return (
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Story unavailable"
        tabIndex={-1}
        onKeyDown={handleDialogKeyDown}
        data-testid="article-reader"
        className="fixed inset-0 z-50 m-0 flex flex-col items-center justify-center gap-4 bg-canvas px-6 text-center"
      >
        <p className="font-serif text-xl font-semibold">This story has no saved text.</p>
        <p className="max-w-[32ch] text-[0.9rem] leading-relaxed text-muted">
          Download it again on Wi-Fi once and the full article will be readable offline.
        </p>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex min-h-11 items-center rounded-full border border-line bg-surface px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          Back to reading list
        </button>
      </section>
    );
  }

  return (
    <section
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={`Reading ${content.title}`}
      tabIndex={-1}
      onKeyDown={handleDialogKeyDown}
      data-testid="article-reader"
      className="fixed inset-0 z-50 m-0 flex flex-col bg-canvas text-ink"
      // Issue fix — the reader is its own scroll container, so it needs the
      // active theme's `color-scheme`; otherwise Chromium can paint a light
      // scrollbar against Cabin Dim's black page.
      style={{ colorScheme: theme === "oled" ? "dark" : "light" }}
    >
      {/* 2px reading-progress hairline. The track is decorative, but the bar
          itself must stay in the accessibility tree so progress is announced. */}
      <div className="absolute inset-x-0 top-0 z-20 h-0.5 bg-line/50">
        <div
          data-testid="reader-progress"
          data-progress={progress.toFixed(3)}
          role="progressbar"
          aria-label="Reading progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
          className="h-full bg-accent transition-[width] duration-150 ease-out"
          style={{ width: `${Math.round(progress * 1000) / 10}%` }}
        />
      </div>

      <div
        ref={scrollRef}
        onScroll={handleScroll}
        data-testid="reader-scroll"
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
      >
        <article className="mx-auto w-full max-w-[40rem] px-5 pt-[calc(env(safe-area-inset-top,0px)+1.5rem)] pb-44">
          <p className="flex flex-wrap items-center gap-x-2 text-[0.75rem] font-semibold uppercase tracking-[0.14em] text-muted">
            <span>{content.topicName}</span>
            <span aria-hidden>·</span>
            <button
              ref={sourceBadgeRef}
              type="button"
              data-testid="reader-source-badge"
              aria-haspopup="dialog"
              aria-expanded={sourceSheetOpen}
              aria-controls={sourceSheetOpen ? "source-sheet" : undefined}
              onClick={openSourceSheet}
              className="inline-flex min-h-11 max-w-full items-center gap-1 rounded-full border border-line bg-surface px-2.5 text-[0.75rem] font-semibold normal-case tracking-normal text-ink transition-colors hover:border-accent/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <span className="truncate">{content.sourceName}</span>
              <ChevronDown className="size-3.5 shrink-0 text-muted" aria-hidden />
            </button>
          </p>

          <h1
            data-testid="reader-title"
            className="mt-2 font-serif text-[1.85rem] leading-[1.12] font-semibold tracking-tight text-balance"
          >
            {content.title}
          </h1>

          <p className="mt-2 flex flex-wrap items-center gap-x-2 text-[0.78rem] font-medium text-muted">
            {content.byline && <span>{content.byline}</span>}
            {content.byline && <span aria-hidden>·</span>}
            <span>{readMinutes} min read</span>
            {preview && (
              <>
                <span aria-hidden>·</span>
                <span
                  data-testid="reader-sample-pill"
                  className="rounded-full border border-accent/40 px-2 py-0.5 text-[0.75rem] font-semibold uppercase tracking-[0.12em] text-accent"
                >
                  {shared ? "Shared story" : "Sample preview"}
                </span>
              </>
            )}
            {story.article.isRead && (
              <>
                <span aria-hidden>·</span>
                <span data-testid="reader-finished" className="text-accent">
                  Finished
                </span>
              </>
            )}
          </p>

          {shared && originalUrl && (
            <a
              href={originalUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="reader-original"
              className="mt-1 inline-flex min-h-11 max-w-full items-center gap-1.5 text-[0.85rem] font-semibold text-accent underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <span className="truncate">
                Read the original at {content.sourceName || hostOf(originalUrl)}
              </span>
              <ExternalLink className="size-3.5 shrink-0" aria-hidden />
            </a>
          )}

          {/* Issue #47 — the story's verified hero, printed once above the
              column. A picture the body already opens with is not repeated. */}
          {heroImage && (
            <figure
              data-testid="reader-hero"
              className="mt-5 overflow-hidden rounded-xl border border-line bg-surface-2"
            >
              <img
                src={heroImage}
                alt=""
                decoding="async"
                data-testid="reader-hero-image"
                onError={() => setHeroFailed(true)}
                className="block h-auto w-full object-cover"
              />
            </figure>
          )}

          {parked.size > 0 && (
            <p data-testid="reader-photos-left" className="mt-4 text-[0.78rem] text-muted">
              {photosLeft === 0
                ? photosMissing > 0
                  ? `${photosMissing} ${plural(photosMissing, "photo", "photos")} in this story couldn’t be saved`
                  : "Photos saved"
                : photos.phase === "idle"
                  ? `${photosLeft} ${plural(photosLeft, "photo isn’t", "photos aren’t")} on this device`
                  : online && photos.trouble
                    ? `${photosLeft} ${plural(photosLeft, "photo", "photos")} still to come, will retry`
                  : online
                    ? `Saving ${photosLeft} more ${plural(photosLeft, "photo", "photos")}…`
                    : `${photosLeft} more ${plural(photosLeft, "photo", "photos")} will download when you’re online`}
            </p>
          )}

          <hr className="mt-5 border-line" />

          {/* Sanitized at build time AND again here (Issue #45): the reader
              never trusts stored markup, even from its own IndexedDB. */}
          <div
            ref={bodyRef}
            data-testid="reader-body"
            onClick={handleBodyClick}
            onKeyDown={handleBodyKeyDown}
            onPointerUp={captureSelection}
            className="reader-body mt-5"
            style={{
              fontSize: `${fontSize}px`,
              fontFamily: fontFamily === "serif" ? "var(--font-serif)" : "var(--font-sans)",
              lineHeight: LINE_SPACING_HEIGHT[lineSpacing],
            }}
            dangerouslySetInnerHTML={{ __html: safeHtml }}
          />

          <footer className="mt-10 border-t border-line pt-6">
            <p className="text-[0.75rem] font-semibold uppercase tracking-[0.14em] text-muted">
              End of story
            </p>

            <button
              type="button"
              data-testid="reader-share-end"
              onClick={() => share("story_end")}
              className="mt-3 flex min-h-11 w-full items-center justify-center gap-2 rounded-2xl border border-line bg-surface px-4 py-3 text-sm font-semibold transition-colors hover:border-accent/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <Share2 className="size-4 shrink-0 text-accent" aria-hidden />
              Share this story
            </button>

            {nextStory?.content ? (
              <button
                type="button"
                data-testid="reader-next"
                onClick={() => onNavigate(nextStory)}
                className="mt-3 flex w-full items-center justify-between gap-3 rounded-2xl border border-line bg-surface px-4 py-3 text-left transition-colors hover:border-accent/50"
              >
                <span className="min-w-0">
                  <span className="block text-[0.75rem] font-semibold uppercase tracking-[0.14em] text-muted">
                    Next story
                  </span>
                  <span className="mt-1 block truncate font-serif text-[1.05rem] font-semibold">
                    {nextStory.content.title}
                  </span>
                </span>
                <ArrowRight className="size-4 shrink-0 text-accent" aria-hidden />
              </button>
            ) : (
              <button
                type="button"
                data-testid="reader-finish-edition"
                onClick={onClose}
                className="mt-3 flex w-full items-center justify-between gap-3 rounded-2xl border border-dashed border-line px-4 py-3 text-left text-sm font-semibold text-muted transition-colors hover:text-ink"
              >
                {preview
                  ? "Back to boarding pass"
                  : "That is the last story — back to the cover"}
                <ArrowLeft className="size-4 shrink-0" aria-hidden />
              </button>
            )}
          </footer>
        </article>
      </div>

      {toast && (
        <p
          role="status"
          data-testid="reader-toast"
          className="pointer-events-none absolute inset-x-4 bottom-[calc(env(safe-area-inset-bottom,0px)+5.5rem)] z-30 mx-auto max-w-sm rounded-full border border-line bg-ink px-4 py-2 text-center text-[0.78rem] font-medium text-canvas shadow-lg"
        >
          {toast}
        </p>
      )}

      {/* T6b — a kept passage. The pill appears only while text inside the story
          body is selected, and it stays tappable after the browser collapses
          that selection underneath it. */}
      {pendingHighlight && !composerOpen && (
        <button
          type="button"
          data-testid="highlight-pill"
          onClick={() => setComposerOpen(true)}
          className="absolute inset-x-4 bottom-[calc(env(safe-area-inset-bottom,0px)+5.25rem)] z-30 mx-auto flex max-w-sm items-center gap-2 rounded-full border border-line bg-ink px-4 py-2.5 text-left text-canvas shadow-lg"
        >
          <Highlighter className="size-4 shrink-0 text-accent" aria-hidden />
          <span className="min-w-0 flex-1 truncate text-[0.8rem] font-medium">
            {pendingHighlight}
          </span>
          <span className="shrink-0 text-[0.75rem] font-semibold uppercase tracking-[0.12em] text-canvas/70">
            Highlight
          </span>
        </button>
      )}

      {/* The composer belongs to the reader, so Escape here must only close it. */}
      {pendingHighlight && composerOpen && (
        <div
          role="group"
          aria-label="Save highlight"
          data-testid="highlight-composer"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              closeComposer();
            }
          }}
          className="absolute inset-x-0 bottom-0 z-40 border-t border-line bg-surface px-4 pt-3 pb-[calc(env(safe-area-inset-bottom,0px)+0.75rem)] shadow-2xl"
        >
          <div className="mx-auto w-full max-w-[40rem]">
            <p className="text-[0.75rem] font-semibold uppercase tracking-[0.14em] text-muted">
              Save highlight
            </p>
            <blockquote
              data-testid="highlight-preview"
              className="mt-2 max-h-24 overflow-y-auto border-l-2 border-accent pl-3 font-serif text-[0.92rem] leading-relaxed text-ink"
            >
              {pendingHighlight}
            </blockquote>

            <label
              htmlFor="highlight-note"
              className="mt-3 block text-[0.75rem] font-semibold uppercase tracking-[0.12em] text-muted"
            >
              Note (optional)
            </label>
            <textarea
              id="highlight-note"
              ref={noteRef}
              data-testid="highlight-note"
              value={note}
              rows={2}
              maxLength={MAX_HIGHLIGHT_NOTE_CHARS}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Why this stayed with you"
              className="mt-1 w-full resize-none rounded-xl border border-line bg-canvas px-3 py-2 text-[0.9rem] text-ink outline-none focus-visible:ring-2 focus-visible:ring-accent/60"
            />

            <div className="mt-3 flex gap-2">
              <button
                type="button"
                data-testid="cancel-highlight"
                onClick={closeComposer}
                className="min-h-11 flex-1 rounded-xl border border-line px-4 py-2.5 text-sm font-semibold text-muted"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="confirm-highlight"
                onClick={() => void saveHighlight()}
                disabled={savingHighlight}
                className="min-h-11 flex-1 rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-accent-ink transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                Save highlight
              </button>
            </div>
          </div>
        </div>
      )}

      {/* v2.2c — the Source sheet sits above the reader and below the picture
          viewer. Preview samples hide its story list and mute control. */}
      {sourceSheetOpen && (
        <SourceSheet
          sourceName={content.sourceName}
          stories={preview ? [] : sourceStories}
          muted={sourceMuted}
          preview={preview}
          onToggleMute={toggleSourceMute}
          onOpenStory={jumpToSourceStory}
          onClose={() => setSourceSheetOpen(false)}
        />
      )}

      {/* T16b — the picture viewer sits above the bar, the sheet and the story. */}
      {viewedImage && (
        <ReaderImageViewer
          image={viewedImage}
          zoomed={imageZoom === 2}
          index={imageIndex}
          total={storyImages.length}
          onPrevious={() => navigateImage(-1)}
          onNext={() => navigateImage(1)}
          onToggleZoom={toggleImageZoom}
          onClose={() => setViewedImage(null)}
        />
      )}

      {/* Four controls, and nothing else. Hides on the way down the page — and
          leaves the tab order entirely while it is off-screen. A sample preview
          keeps its bar pinned: the download CTA must never scroll away. */}
      <div
        data-testid="reader-bar"
        data-hidden={!preview && barHidden ? "true" : "false"}
        inert={preview ? undefined : barHidden}
        aria-hidden={!preview && barHidden ? true : undefined}
        className={`absolute inset-x-0 bottom-0 z-20 border-t border-line transition-transform duration-200 ease-out ${
          preview ? "bg-surface" : "bg-canvas"
        } ${!preview && barHidden ? "translate-y-full" : "translate-y-0"}`}
      >
        {typographyOpen && (
          <ReaderTypography
            fontSize={fontSize}
            minFontSize={MIN_FONT_SIZE}
            maxFontSize={MAX_FONT_SIZE}
            onFontSizeDelta={changeFontSize}
            fontFamily={fontFamily}
            onFontFamily={changeTypeface}
            lineSpacing={lineSpacing}
            onLineSpacing={changeLineSpacing}
          />
        )}

        {preview ? (
          <div className="mx-auto w-full max-w-[40rem] px-3 pt-3 pb-[calc(env(safe-area-inset-bottom,0px)+0.5rem)]">
            <p className="pb-1.5 text-center text-[0.8rem] font-medium text-muted">
              Like how this reads?
            </p>
            <div className="flex items-stretch gap-2">
              <BarButton label="Back" testId="reader-back" onClick={onClose}>
                <ArrowLeft className="size-5" aria-hidden />
              </BarButton>

              <BarButton
                label={themeEntry.label}
                shortLabel={themeEntry.short}
                testId="reader-theme"
                onClick={cycleTheme}
              >
                <ThemeIcon className="size-5" aria-hidden />
              </BarButton>

              <button
                type="button"
                aria-label="Text settings"
                title="Text settings"
                aria-expanded={typographyOpen}
                aria-controls={typographyOpen ? "reader-typography-popover" : undefined}
                data-testid="reader-typography"
                onClick={() => setTypographyOpen((open) => !open)}
                className={`flex min-h-11 min-w-11 shrink-0 flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                  typographyOpen ? "text-accent" : "text-muted hover:text-ink"
                }`}
              >
                <span aria-hidden className="font-serif text-[1.05rem] leading-5 font-semibold">
                  Aa
                </span>
              </button>

              <button
                type="button"
                data-testid="preview-download"
                onClick={onDownloadForFlight}
                className="flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-accent px-2 text-sm font-semibold whitespace-nowrap text-accent-ink transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                {/* Narrow phones give the space to Back and Theme (44px each). */}
                <PlaneTakeoff
                  className="size-4 shrink-0 -rotate-12 text-accent-ink max-[429px]:hidden"
                  strokeWidth={2.2}
                  aria-hidden
                />
                <span>
                  Download<span className="max-[374px]:sr-only"> to read offline</span>
                </span>
              </button>
            </div>
          </div>
        ) : (
          <div className="mx-auto flex w-full max-w-[40rem] items-stretch gap-1 px-3 pt-1 pb-[calc(env(safe-area-inset-bottom,0px)+0.35rem)]">
          <BarButton label="Back" testId="reader-back" onClick={onClose}>
            <ArrowLeft className="size-5" aria-hidden />
          </BarButton>

          <BarButton
            label={themeEntry.label}
            shortLabel={themeEntry.short}
            testId="reader-theme"
            onClick={cycleTheme}
          >
            <ThemeIcon className="size-5" aria-hidden />
          </BarButton>

          {/* T16a+c-b — the quiet readout that replaced the old `- 20 +` size
              group. It sits mid-bar, updates on every scroll, and one tap flips
              its unit (persisted). */}
          <button
            type="button"
            data-testid="reader-progress-pill"
            data-mode={pillFinished ? "done" : pillShowsPercent ? "percent" : "remaining"}
            data-value={pillFinished ? "done" : String(pillShowsPercent ? percentRead : minutesLeft)}
            aria-label={pillDescription}
            title={pillDescription}
            onClick={toggleProgressMode}
            className="flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1.5 text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <span
              data-testid="reader-progress-value"
              className={`text-[0.85rem] leading-5 font-semibold tabular-nums ${
                pillFinished ? "text-accent" : "text-ink"
              }`}
            >
              {pillValue}
            </span>
            <span aria-hidden className="text-[0.75rem] font-semibold uppercase tracking-[0.08em]">
              {pillLabel}
            </span>
          </button>

          {/* T16a+c-a — one `Aa` replaces the old inline -/size/+ group, so the
              bar stays thumb-sized at 375px and the progress pill has room. */}
          <button
            type="button"
            aria-label="Text settings"
            title="Text settings"
            aria-expanded={typographyOpen}
            aria-controls={typographyOpen ? "reader-typography-popover" : undefined}
            data-testid="reader-typography"
            onClick={() => setTypographyOpen((open) => !open)}
            className={`flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl px-1 py-1.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
              typographyOpen ? "text-accent" : "text-muted hover:text-ink"
            }`}
          >
            <span aria-hidden className="font-serif text-[1.05rem] leading-5 font-semibold">
              Aa
            </span>
            <span aria-hidden className="text-[0.75rem] font-semibold uppercase tracking-[0.08em]">
              Text
            </span>
          </button>

          <BarButton label="Share" testId="reader-share" onClick={() => share("reader_bar")}>
            <Share2 className="size-5" aria-hidden />
          </BarButton>

          <BarButton
            label={bookmarked ? "Saved" : "Save"}
            testId="reader-bookmark"
            onClick={toggleBookmark}
            pressed={bookmarked}
          >
            <Bookmark className="size-5" fill={bookmarked ? "currentColor" : "none"} aria-hidden />
          </BarButton>
        </div>
        )}
      </div>
    </section>
  );
}

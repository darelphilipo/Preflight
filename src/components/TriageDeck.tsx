import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Clock3, ListChecks, Undo2, X } from "lucide-react";
import { trackEvent } from "../lib/analytics";
import { isArticleFiltered, useContentFilters } from "../lib/contentFilters";
import { readMinutesOf, type EditionStory } from "../lib/edition";
import { resolveCatalogUrl } from "../lib/flightPacker";
import { overlayKeysFromHash } from "../lib/historyRouting";
import {
  clearSkipped,
  setArticleTriage,
  undoLastTriage,
  useTriageMap,
  type TriageMap,
  type TriageValue,
} from "../lib/triage";
import { useTheme } from "../lib/useTheme";
import { useViewportLock } from "../lib/useViewportLock";

/**
 * v2.1b — Swipe-to-triage deck.
 *
 * A calm, fully offline sorting pass over the unread stories already packed in
 * the edition. The top card can be swiped right to keep for later or left to
 * skip, with the same actions as thumb-sized buttons underneath. Nothing here
 * touches the network or stores anything beyond the story id and the fixed
 * `"later" | "skipped"` status owned by `src/lib/triage.ts`.
 *
 * A tap opens the real `ArticleReader` (stacked in history by EditionHome), so
 * Back closes the story and returns to the exact same card.
 *
 * v2.1d — the deck owns one fixed-height viewport frame: the card stage takes
 * the flexible middle and the Skip/Later/Undo bar is pinned below it, so card
 * headlines never shift the action buttons. The next real story sits underneath
 * at the same frame size and lifts into place as the top card is dragged away.
 */

/** A horizontal drag past this many CSS pixels commits the card. */
const SWIPE_THRESHOLD_PX = 72;
/** Ignore sub-pixel jitter so a normal tap stays a tap. */
const TAP_SLOP_PX = 8;
/** A brisk flick commits after this much travel even below the full distance. */
const FLICK_MIN_PX = 36;
/** Pointer speed (CSS px / ms) that reads as a deliberate flick. */
const FLICK_VELOCITY_PX_PER_MS = 0.55;
/** Drag tilt: ~14deg at the commit distance, clamped for long drags. */
const TILT_PER_PX = 0.05;
const MAX_TILT_DEG = 14;
/** Keep the throw in sync with the CSS transition below. */
const EXIT_DURATION_MS = 240;
const TOAST_DURATION_MS = 1_600;

type SwipeAxes = {
  x: number;
  y: number;
  pointerId: number;
  axis: "none" | "horizontal" | "vertical";
  lastX: number;
  lastTime: number;
  velocityX: number;
};

type ExitState = {
  status: TriageValue;
  via: "swipe" | "button";
  direction: 1 | -1;
};

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function prefersReducedMotion(): boolean {
  try {
    return (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  } catch {
    return false;
  }
}

/**
 * The stories the deck and the Edition pill both count: unread, carrying a
 * body, and not yet triaged. Kept pure and exported so the two numbers can
 * never disagree.
 */
export function untriagedUnreadStories(
  stories: EditionStory[],
  triageMap: TriageMap
): EditionStory[] {
  return stories.filter(
    (story) =>
      Boolean(story.content) &&
      !story.article.isRead &&
      triageMap[story.article.id] == null
  );
}

/**
 * One card face, shared by the active card and the next-story card underneath,
 * so both always resolve to the exact same height and bottom-anchored metadata.
 */
function TriageCardFace({
  content,
  hero,
  readMinutes,
  onHeroError,
  testIds,
}: {
  content: NonNullable<EditionStory["content"]>;
  hero: string | null;
  readMinutes: number;
  onHeroError?: () => void;
  testIds: {
    hero?: string;
    heroFallback?: string;
    headline?: string;
    excerpt?: string;
    meta?: string;
  };
}) {
  return (
    <>
      {hero ? (
        <img
          src={hero}
          alt=""
          data-testid={testIds.hero}
          decoding="async"
          draggable={false}
          onError={onHeroError}
          className="min-h-40 w-full flex-1 object-cover sm:min-h-48"
        />
      ) : (
        <div
          aria-hidden="true"
          data-testid={testIds.heroFallback}
          className="h-1.5 w-full shrink-0 bg-gradient-to-r from-accent/70 via-accent/25 to-transparent"
        />
      )}

      <div
        className={`flex min-h-0 flex-col p-4 sm:p-5 ${hero ? "" : "flex-1 justify-center"}`}
      >
        {content.topicName && (
          <p className="shrink-0 text-[0.75rem] font-semibold uppercase tracking-[0.14em] text-muted">
            {content.topicName}
          </p>
        )}
        <h2
          data-testid={testIds.headline}
          className="mt-1.5 line-clamp-3 shrink-0 font-serif text-[1.4rem] leading-[1.15] font-semibold tracking-tight text-balance sm:text-[1.55rem]"
        >
          {content.title}
        </h2>
        {content.excerpt && (
          <p
            data-testid={testIds.excerpt}
            className="mt-2 line-clamp-3 text-[0.88rem] leading-relaxed text-muted"
          >
            {content.excerpt}
          </p>
        )}
        <p
          data-testid={testIds.meta}
          className={`${
            hero ? "mt-auto pt-3" : "mt-3"
          } flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 text-[0.75rem] font-semibold uppercase tracking-[0.12em] text-muted`}
        >
          <span>{content.sourceName}</span>
          <span className="inline-flex items-center gap-1">
            <Clock3 className="size-3.5" aria-hidden />
            {readMinutes} min read
          </span>
        </p>
      </div>
    </>
  );
}

/** Set after the first sort; the swipe help is not shown again on this device. */
const SWIPE_HINT_KEY = "preflight:swipeHintSeen";

function swipeHintSeen(): boolean {
  try {
    return localStorage.getItem(SWIPE_HINT_KEY) === "1";
  } catch {
    return false;
  }
}

function rememberSwipeHint(): void {
  try {
    localStorage.setItem(SWIPE_HINT_KEY, "1");
  } catch {
    // Blocked storage: the help simply shows again next time.
  }
}

export default function TriageDeck({
  stories,
  readerOpen,
  onClose,
  onOpenStory,
  onOpenSettings,
}: {
  stories: EditionStory[];
  /** The stacked reader owns Escape/focus while it is open. */
  readerOpen: boolean;
  onClose: () => void;
  onOpenStory: (story: EditionStory) => void;
  /** v2.2b — opens Settings so the traveller can change active filters. */
  onOpenSettings?: () => void;
}) {
  const triageMap = useTriageMap();
  const contentFilters = useContentFilters();
  const { theme } = useTheme();
  const closeRef = useRef<HTMLButtonElement | null>(null);

  // v2.2b — filtered-out stories never enter the deck queue or its counts.
  const filterableStories = useMemo(
    () =>
      stories.filter(
        (story) => !isArticleFiltered(story.content, contentFilters)
      ),
    [stories, contentFilters]
  );
  const hiddenByFiltersCount = stories.length - filterableStories.length;

  const queue = useMemo(
    () => untriagedUnreadStories(filterableStories, triageMap),
    [filterableStories, triageMap]
  );
  const current = queue[0] ?? null;
  const nextStory = queue[1] ?? null;

  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [exiting, setExiting] = useState<ExitState | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const swipeStart = useRef<SwipeAxes | null>(null);
  const exitingRef = useRef(false);
  const exitTimer = useRef<number | null>(null);
  const toastTimer = useRef<number | null>(null);
  const [failedHeroIds, setFailedHeroIds] = useState<ReadonlySet<string>>(
    () => new Set()
  );

  const skippedCount = useMemo(
    () =>
      filterableStories.filter(
        (story) => triageMap[story.article.id] === "skipped"
      ).length,
    [filterableStories, triageMap]
  );
  const allSkipped =
    filterableStories.length > 0 &&
    filterableStories.every((story) => triageMap[story.article.id] === "skipped");
  const allFiltered = stories.length > 0 && filterableStories.length === 0;
  const hasAnyTriage = Object.keys(triageMap).length > 0;
  // Decided once per visit to the deck, so the card never changes height mid-swipe.
  const [showHint] = useState(() => !swipeHintSeen());

  useViewportLock();

  // A new card starts centred and at rest.
  useEffect(() => {
    setDragX(0);
    setDragging(false);
    swipeStart.current = null;
  }, [current?.article.id]);

  useEffect(
    () => () => {
      if (exitTimer.current) window.clearTimeout(exitTimer.current);
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
    },
    []
  );

  // Focus the close control on arrival and whenever the stacked reader leaves.
  useEffect(() => {
    if (readerOpen) return;
    closeRef.current?.focus();
  }, [readerOpen]);

  // Escape dismisses the deck, unless an overlay above it (the reader or the
  // Settings sheet opened from "Change filters") owns the keyboard.
  useEffect(() => {
    if (readerOpen) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (overlayKeysFromHash(window.location.hash).at(-1) !== "preflightTriage") return;
      event.preventDefault();
      onClose();
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, readerOpen]);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => {
      toastTimer.current = null;
      setToast(null);
    }, TOAST_DURATION_MS);
  }, []);

  const commitTriage = useCallback(
    (
      story: EditionStory,
      status: TriageValue,
      via: "swipe" | "button",
      remaining: number
    ) => {
      const changed = setArticleTriage(story.article.id, status);
      exitingRef.current = false;
      setExiting(null);
      swipeStart.current = null;
      setDragX(0);
      setDragging(false);
      if (!changed) return;

      showToast(status === "later" ? "Saved to Later" : "Skipped");
      void trackEvent("triage_story_triaged", {
        action: status,
        via,
        remaining,
      });
    },
    [showToast]
  );

  const startExit = useCallback(
    (status: TriageValue, via: "swipe" | "button") => {
      const story = queue[0];
      if (!story || exitingRef.current) return;
      rememberSwipeHint();

      const remaining = Math.max(0, queue.length - 1);
      swipeStart.current = null;
      setDragging(false);

      if (prefersReducedMotion()) {
        commitTriage(story, status, via, remaining);
        return;
      }

      // Lock the deck while the outgoing card flies away, then persist the
      // choice once it is off-screen. This prevents accidental double-swipes.
      exitingRef.current = true;
      setExiting({
        status,
        via,
        direction: status === "later" ? 1 : -1,
      });
      if (exitTimer.current) window.clearTimeout(exitTimer.current);
      exitTimer.current = window.setTimeout(() => {
        exitTimer.current = null;
        commitTriage(story, status, via, remaining);
      }, EXIT_DURATION_MS);
    },
    [queue, commitTriage]
  );

  const handleUndo = useCallback(() => {
    if (exitingRef.current) return;
    if (!undoLastTriage()) return;
    setDragX(0);
    setDragging(false);
    void trackEvent("triage_undo");
  }, []);

  const handleRestoreSkipped = useCallback(() => {
    if (exitingRef.current) return;
    const cleared = clearSkipped();
    setDragX(0);
    setDragging(false);
    if (cleared > 0) {
      void trackEvent("triage_skipped_cleared", { cleared });
    }
  }, []);

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (!current || readerOpen || exitingRef.current) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;

    swipeStart.current = {
      x: event.clientX,
      y: event.clientY,
      pointerId: event.pointerId,
      axis: "none",
      lastX: event.clientX,
      lastTime: performance.now(),
      velocityX: 0,
    };
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const start = swipeStart.current;
    if (!start || start.pointerId !== event.pointerId || exitingRef.current) return;

    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;

    if (start.axis === "none") {
      if (Math.abs(dx) < TAP_SLOP_PX && Math.abs(dy) < TAP_SLOP_PX) return;

      start.axis = Math.abs(dx) >= Math.abs(dy) ? "horizontal" : "vertical";
      if (start.axis === "vertical") {
        setDragging(false);
        return;
      }

      setDragging(true);
      // Capture only after the gesture has proven horizontal, so vertical
      // scrolling on a phone still belongs to the browser.
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Pointer capture is an enhancement; the move/up handlers still work.
      }
    }

    if (start.axis !== "horizontal") return;
    event.preventDefault();

    const now = performance.now();
    const dt = now - start.lastTime;
    if (dt > 0) {
      start.velocityX = (event.clientX - start.lastX) / dt;
      start.lastX = event.clientX;
      start.lastTime = now;
    }
    setDragX(dx);
  };

  const finishSwipe = (event: ReactPointerEvent<HTMLElement>) => {
    const start = swipeStart.current;
    if (!start || start.pointerId !== event.pointerId) return;
    swipeStart.current = null;
    setDragging(false);

    if (exitingRef.current) return;

    if (start.axis === "none") {
      // A plain tap opens the story in the reader without leaving the deck.
      if (current) onOpenStory(current);
      setDragX(0);
      return;
    }

    if (start.axis === "horizontal" && current) {
      const dx = event.clientX - start.x;
      const isFlick =
        Math.abs(dx) >= FLICK_MIN_PX &&
        Math.abs(start.velocityX) >= FLICK_VELOCITY_PX_PER_MS;

      if (Math.abs(dx) >= SWIPE_THRESHOLD_PX || isFlick) {
        startExit(dx > 0 ? "later" : "skipped", "swipe");
        return;
      }
    }

    // Under the threshold (or a vertical gesture): spring back to centre.
    setDragX(0);
  };

  const onPointerCancel = () => {
    swipeStart.current = null;
    setDragging(false);
    setDragX(0);
  };

  const onCardKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    if (current && !exitingRef.current) onOpenStory(current);
  };

  const content = current?.content ?? null;
  const heroSource = content?.heroImage ?? null;
  const hero =
    heroSource && !failedHeroIds.has(current?.article.id ?? "")
      ? resolveCatalogUrl(heroSource)
      : null;
  const nextContent = nextStory?.content ?? null;
  const nextHeroSource = nextContent?.heroImage ?? null;
  const nextHero =
    nextHeroSource && nextStory && !failedHeroIds.has(nextStory.article.id)
      ? resolveCatalogUrl(nextHeroSource)
      : null;
  const readMinutes = current ? readMinutesOf(current) : 0;

  const markHeroFailed = useCallback((articleId: string) => {
    setFailedHeroIds((previous) => {
      if (previous.has(articleId)) return previous;
      const next = new Set(previous);
      next.add(articleId);
      return next;
    });
  }, []);

  const dragProgress = Math.min(1, Math.abs(dragX) / SWIPE_THRESHOLD_PX);
  const dragRotation = clamp(
    dragX * TILT_PER_PX,
    -MAX_TILT_DEG,
    MAX_TILT_DEG
  );
  const stampOpacity = dragProgress;
  const skipColor =
    theme === "oled" ? "#ff8a80" : theme === "sepia" ? "#b3261e" : "#b91c1c";

  const cardStyle: CSSProperties = exiting
    ? {
        transform: `translateX(${exiting.direction * 120}%) rotate(${exiting.direction * MAX_TILT_DEG}deg)`,
        opacity: 0,
        transition:
          "transform 240ms ease-out, opacity 240ms ease-out",
      }
    : {
        transform: `translateX(${dragX}px) rotate(${dragRotation}deg)`,
        opacity: 1,
        transition: dragging
          ? "none"
          : "transform 320ms cubic-bezier(0.34, 1.56, 0.64, 1)",
      };

  const stackProgress = exiting ? 1 : dragProgress;
  const nextCardStyle: CSSProperties = {
    transform: `translateY(${-20 + 20 * stackProgress}px) scale(${0.96 + 0.04 * stackProgress})`,
    transition:
      dragging && !exiting ? "none" : "transform 240ms ease-out",
  };

  return (
    <section
      role="dialog"
      aria-modal="true"
      aria-label="Triage unread stories"
      aria-hidden={readerOpen || undefined}
      inert={readerOpen || undefined}
      data-testid="triage-deck"
      className="fixed inset-0 z-40 m-0 flex h-[100dvh] flex-col overflow-hidden bg-canvas text-ink"
      style={{ colorScheme: theme === "oled" ? "dark" : "light" }}
    >
      <div
        data-testid="triage-scroll"
        className="mx-auto flex min-h-0 w-full max-w-[40rem] flex-1 flex-col px-5 pt-[calc(env(safe-area-inset-top,0px)+0.85rem)] pb-[calc(env(safe-area-inset-bottom,0px)+1.25rem)] md:px-8"
      >
        <header className="flex shrink-0 items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="eyebrow flex items-center gap-1.5">
              <ListChecks className="size-3.5" aria-hidden />
              Triage
            </p>
            <h1 className="mt-1 font-serif text-[1.55rem] leading-[1.1] font-semibold tracking-tight text-balance">
              {current ? "One story at a time" : "Your sorting pass"}
            </h1>
            <p
              data-testid="triage-count"
              data-count={queue.length}
              className="mt-1 text-[0.75rem] font-medium text-muted"
            >
              {queue.length} {plural(queue.length, "story", "stories")} left to sort
            </p>
            {hiddenByFiltersCount > 0 && (
              <p
                data-testid="triage-hidden-notice"
                className="mt-1 flex flex-wrap items-center gap-x-2 text-[0.75rem] font-medium text-muted"
              >
                <span>{hiddenByFiltersCount} hidden by filters</span>
                {onOpenSettings && (
                  <button
                    type="button"
                    data-testid="triage-open-content-filters"
                    onClick={onOpenSettings}
                    className="inline-flex min-h-11 items-center font-semibold text-accent underline decoration-line underline-offset-4 transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  >
                    Change filters
                  </button>
                )}
              </p>
            )}
          </div>
          <button
            ref={closeRef}
            type="button"
            data-testid="triage-close"
            aria-label="Close triage"
            title="Close triage"
            onClick={onClose}
            className="grid size-11 shrink-0 place-items-center rounded-full border border-line bg-surface text-muted transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <X className="size-4" aria-hidden />
          </button>
        </header>

        {current && content ? (
          <>
            <div className="mt-2 flex h-8 shrink-0 items-center justify-center">
              {toast && (
                <div
                  role="status"
                  aria-live="polite"
                  data-testid="triage-toast"
                  className="pointer-events-none rounded-full border border-line bg-surface px-4 py-1 text-[0.8rem] font-semibold text-ink shadow-sm"
                >
                  {toast}
                </div>
              )}
            </div>
            <div className="relative min-h-0 flex-1">
              {nextStory && nextContent && (
                <article
                  key={nextStory.article.id}
                  aria-hidden="true"
                  data-testid="triage-next-card"
                  data-story-id={nextStory.article.id}
                  style={nextCardStyle}
                  className="pointer-events-none absolute inset-0 z-0 flex h-full min-h-0 w-full flex-col overflow-hidden rounded-card border border-line bg-surface text-left select-none"
                >
                  <TriageCardFace
                    content={nextContent}
                    hero={nextHero}
                    readMinutes={readMinutesOf(nextStory)}
                    onHeroError={() => markHeroFailed(nextStory.article.id)}
                    testIds={{
                      hero: "triage-next-hero",
                      heroFallback: "triage-next-hero-fallback",
                    }}
                  />
                </article>
              )}

              <article
                key={current.article.id}
                data-testid="triage-card"
                data-story-id={current.article.id}
                role="button"
                tabIndex={0}
                aria-label={`Open ${content.title}`}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={finishSwipe}
                onPointerCancel={onPointerCancel}
                onKeyDown={onCardKeyDown}
                onDragStart={(event) => event.preventDefault()}
                style={cardStyle}
                className="relative z-10 flex h-full min-h-0 w-full touch-pan-y cursor-grab flex-col overflow-hidden rounded-card border border-line bg-surface text-left shadow-[0_18px_45px_-28px_rgba(0,0,0,0.45)] select-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent active:cursor-grabbing"
              >
                <span
                  aria-hidden="true"
                  data-testid="triage-stamp-later"
                  style={{
                    opacity: dragX > 0 ? stampOpacity : 0,
                    transform: `rotate(-10deg) scale(${0.9 + 0.1 * stampOpacity})`,
                  }}
                  className="pointer-events-none absolute top-4 left-4 z-20 rounded-md border-2 border-accent bg-surface px-3 py-1 text-[0.8rem] font-bold uppercase tracking-[0.14em] text-accent shadow-sm"
                >
                  Later
                </span>
                <span
                  aria-hidden="true"
                  data-testid="triage-stamp-skip"
                  style={{
                    opacity: dragX < 0 ? stampOpacity : 0,
                    transform: `rotate(10deg) scale(${0.9 + 0.1 * stampOpacity})`,
                    color: skipColor,
                    borderColor: skipColor,
                  }}
                  className="pointer-events-none absolute top-4 right-4 z-20 rounded-md border-2 bg-surface px-3 py-1 text-[0.8rem] font-bold uppercase tracking-[0.14em] shadow-sm"
                >
                  Skip
                </span>

                <TriageCardFace
                  content={content}
                  hero={hero}
                  readMinutes={readMinutes}
                  onHeroError={() => markHeroFailed(current.article.id)}
                  testIds={{
                    hero: "triage-hero",
                    heroFallback: "triage-hero-fallback",
                    headline: "triage-headline",
                    excerpt: "triage-excerpt",
                    meta: "triage-meta",
                  }}
                />
              </article>

            </div>

            <div className="mt-4 shrink-0">
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  data-testid="triage-skip"
                  disabled={Boolean(exiting)}
                  onClick={() => startExit("skipped", "button")}
                  className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full border border-line bg-surface px-3 text-[0.78rem] font-semibold text-ink transition-colors hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  <X className="size-3.5 text-muted" aria-hidden />
                  Skip
                </button>
                <button
                  type="button"
                  data-testid="triage-later"
                  disabled={Boolean(exiting)}
                  onClick={() => startExit("later", "button")}
                  className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full border border-accent/50 bg-accent/10 px-3 text-[0.78rem] font-semibold text-accent transition-colors hover:bg-accent/15 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  <Clock3 className="size-3.5" aria-hidden />
                  Later
                </button>
                <button
                  type="button"
                  data-testid="triage-undo"
                  disabled={!hasAnyTriage || Boolean(exiting)}
                  onClick={handleUndo}
                  className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full border border-line bg-surface px-3 text-[0.78rem] font-semibold text-ink transition-colors hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  <Undo2 className="size-3.5" aria-hidden />
                  Undo
                </button>
              </div>
              {showHint && (
                <p
                  data-testid="triage-hint"
                  className="mt-2 text-center text-[0.75rem] leading-relaxed text-muted"
                >
                  Swipe right to keep a story for later, left to skip it. Tap to read.
                </p>
              )}
            </div>
          </>
        ) : (
          <div className="mt-6 min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <div
              data-testid="triage-empty"
              className="rounded-card border border-line bg-surface p-6 text-center"
            >
              <p className="eyebrow">
                {allFiltered ? "Content filters" : allSkipped ? "Clean slate" : "All sorted"}
              </p>
              <h2 className="mt-2 font-serif text-[1.55rem] leading-[1.1] font-semibold tracking-tight text-balance">
                {allFiltered
                  ? "Your filters hid every story."
                  : allSkipped
                    ? "You skipped every story."
                    : "Nothing left to sort."}
              </h2>
              <p className="mx-auto mt-2 max-w-[36ch] text-[0.85rem] leading-relaxed text-muted">
                {allFiltered
                  ? "Nothing was deleted. Change or remove a filter in Settings to sort them again."
                  : allSkipped
                    ? "Nothing was deleted. Bring them back to your reading list whenever you are ready."
                    : "Stories you kept for later are still waiting in your reading list."}
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                {allFiltered && onOpenSettings && (
                  <button
                    type="button"
                    data-testid="triage-empty-open-content-filters"
                    onClick={onOpenSettings}
                    className="inline-flex min-h-11 items-center rounded-full border border-ink bg-ink px-4 text-[0.75rem] font-semibold text-canvas transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  >
                    Change filters
                  </button>
                )}
                {(allSkipped || skippedCount > 0) && (
                  <button
                    type="button"
                    data-testid="triage-restore-skipped"
                    onClick={handleRestoreSkipped}
                    className="inline-flex min-h-11 items-center rounded-full border border-ink bg-ink px-4 text-[0.75rem] font-semibold text-canvas transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  >
                    Bring skipped stories back
                  </button>
                )}
                {hasAnyTriage && (
                  <button
                    type="button"
                    data-testid="triage-undo"
                    onClick={handleUndo}
                    className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-surface px-4 text-[0.75rem] font-semibold text-ink transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  >
                    <Undo2 className="size-3.5" aria-hidden />
                    Undo
                  </button>
                )}
                <button
                  type="button"
                  data-testid="triage-empty-close"
                  onClick={onClose}
                  className="inline-flex min-h-11 items-center rounded-full border border-line bg-surface px-4 text-[0.75rem] font-semibold text-ink transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  Back to reading list
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

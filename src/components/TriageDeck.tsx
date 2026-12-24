import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Clock3, ListChecks, Undo2, X } from "lucide-react";
import { trackEvent } from "../lib/analytics";
import { isArticleFiltered, useContentFilters } from "../lib/contentFilters";
import { readMinutesOf, type EditionStory } from "../lib/edition";
import { resolveCatalogUrl } from "../lib/flightPacker";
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
 */

/** A horizontal drag past this many CSS pixels commits the card. */
const SWIPE_THRESHOLD_PX = 72;
/** Ignore sub-pixel jitter so a normal tap stays a tap. */
const TAP_SLOP_PX = 8;

type SwipeAxes = {
  x: number;
  y: number;
  pointerId: number;
  axis: "none" | "horizontal" | "vertical";
};

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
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

  const [dragX, setDragX] = useState(0);
  const [dragging, setDragging] = useState(false);
  const swipeStart = useRef<SwipeAxes | null>(null);
  const [heroFailedId, setHeroFailedId] = useState<string | null>(null);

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

  useViewportLock();

  // A new card starts centred and at rest.
  useEffect(() => {
    setDragX(0);
    setDragging(false);
    swipeStart.current = null;
  }, [current?.article.id]);

  // Focus the close control on arrival and whenever the stacked reader leaves.
  useEffect(() => {
    if (readerOpen) return;
    closeRef.current?.focus();
  }, [readerOpen]);

  // Escape dismisses the deck, unless the reader above it owns the keyboard.
  useEffect(() => {
    if (readerOpen) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, readerOpen]);

  const applyTriage = useCallback(
    (status: TriageValue, via: "swipe" | "button") => {
      const story = queue[0];
      if (!story) return;

      const changed = setArticleTriage(story.article.id, status);
      swipeStart.current = null;
      setDragX(0);
      setDragging(false);
      if (!changed) return;

      void trackEvent("triage_story_triaged", {
        action: status,
        via,
        remaining: Math.max(0, queue.length - 1),
      });
    },
    [queue]
  );

  const handleUndo = useCallback(() => {
    if (!undoLastTriage()) return;
    setDragX(0);
    setDragging(false);
    void trackEvent("triage_undo");
  }, []);

  const handleRestoreSkipped = useCallback(() => {
    const cleared = clearSkipped();
    setDragX(0);
    setDragging(false);
    if (cleared > 0) {
      void trackEvent("triage_skipped_cleared", { cleared });
    }
  }, []);

  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (!current || readerOpen) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;

    swipeStart.current = {
      x: event.clientX,
      y: event.clientY,
      pointerId: event.pointerId,
      axis: "none",
    };
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const start = swipeStart.current;
    if (!start || start.pointerId !== event.pointerId) return;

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
    setDragX(dx);
  };

  const finishSwipe = (event: ReactPointerEvent<HTMLElement>) => {
    const start = swipeStart.current;
    if (!start || start.pointerId !== event.pointerId) return;
    swipeStart.current = null;
    setDragging(false);

    if (start.axis === "none") {
      // A plain tap opens the story in the reader without leaving the deck.
      if (current) onOpenStory(current);
      setDragX(0);
      return;
    }

    if (start.axis === "horizontal" && current) {
      const dx = event.clientX - start.x;
      if (Math.abs(dx) >= SWIPE_THRESHOLD_PX) {
        applyTriage(dx > 0 ? "later" : "skipped", "swipe");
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
    if (current) onOpenStory(current);
  };

  const content = current?.content ?? null;
  const heroSource = content?.heroImage ?? null;
  const hero =
    heroSource && heroFailedId !== current?.article.id
      ? resolveCatalogUrl(heroSource)
      : null;
  const readMinutes = current ? readMinutesOf(current) : 0;
  const dragRotation = dragX * 0.015;

  const cardStyle = {
    transform: `translateX(${dragX}px) rotate(${dragRotation}deg)`,
    transition: dragging
      ? "none"
      : "transform 320ms cubic-bezier(0.34, 1.56, 0.64, 1)",
  } as const;

  return (
    <section
      role="dialog"
      aria-modal="true"
      aria-label="Triage unread stories"
      aria-hidden={readerOpen || undefined}
      inert={readerOpen || undefined}
      data-testid="triage-deck"
      className="fixed inset-0 z-40 m-0 flex flex-col bg-canvas text-ink"
      style={{ colorScheme: theme === "oled" ? "dark" : "light" }}
    >
      <div
        data-testid="triage-scroll"
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
      >
        <div className="mx-auto flex min-h-full w-full max-w-[40rem] flex-col px-5 pt-[calc(env(safe-area-inset-top,0px)+0.85rem)] pb-[calc(env(safe-area-inset-bottom,0px)+1.5rem)] md:px-8">
          <header className="flex items-start justify-between gap-3">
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
              <div className="relative mt-4 flex-1">
                {queue.length > 2 && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-8 -top-4 h-full rounded-card border border-line bg-surface"
                  />
                )}
                {queue.length > 1 && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-4 -top-2 h-full rounded-card border border-line bg-surface"
                  />
                )}

                <article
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
                  className="relative z-10 touch-pan-y cursor-grab overflow-hidden rounded-card border border-line bg-surface text-left shadow-[0_18px_45px_-28px_rgba(0,0,0,0.45)] select-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent active:cursor-grabbing"
                >
                  {dragX > 24 && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute top-3 left-3 z-20 rounded-full border border-accent/50 bg-surface px-3 py-1 text-[0.75rem] font-semibold text-accent shadow-sm"
                    >
                      Later
                    </span>
                  )}
                  {dragX < -24 && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute top-3 right-3 z-20 rounded-full border border-accent/50 bg-surface px-3 py-1 text-[0.75rem] font-semibold text-accent shadow-sm"
                    >
                      Skip
                    </span>
                  )}

                  {hero ? (
                    <img
                      src={hero}
                      alt=""
                      data-testid="triage-hero"
                      decoding="async"
                      draggable={false}
                      onError={() => setHeroFailedId(current.article.id)}
                      className="h-44 w-full object-cover sm:h-52"
                    />
                  ) : (
                    <div
                      aria-hidden="true"
                      data-testid="triage-hero-fallback"
                      className="cover-skeleton h-36 w-full sm:h-40"
                    />
                  )}

                  <div className="p-4 sm:p-5">
                    {content.topicName && (
                      <p className="text-[0.75rem] font-semibold uppercase tracking-[0.14em] text-muted">
                        {content.topicName}
                      </p>
                    )}
                    <h2
                      data-testid="triage-headline"
                      className="mt-1.5 font-serif text-[1.4rem] leading-[1.15] font-semibold tracking-tight text-balance sm:text-[1.55rem]"
                    >
                      {content.title}
                    </h2>
                    {content.excerpt && (
                      <p
                        data-testid="triage-excerpt"
                        className="mt-2 line-clamp-4 text-[0.88rem] leading-relaxed text-muted"
                      >
                        {content.excerpt}
                      </p>
                    )}
                    <p
                      data-testid="triage-meta"
                      className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.75rem] font-semibold uppercase tracking-[0.12em] text-muted"
                    >
                      <span>{content.sourceName}</span>
                      <span aria-hidden>·</span>
                      <span className="inline-flex items-center gap-1">
                        <Clock3 className="size-3.5" aria-hidden />
                        {readMinutes} min read
                      </span>
                    </p>
                  </div>
                </article>
              </div>

              <div className="mt-4 grid grid-cols-3 gap-2">
                <button
                  type="button"
                  data-testid="triage-skip"
                  onClick={() => applyTriage("skipped", "button")}
                  className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full border border-line bg-surface px-3 text-[0.78rem] font-semibold text-ink transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  <X className="size-3.5 text-muted" aria-hidden />
                  Skip
                </button>
                <button
                  type="button"
                  data-testid="triage-later"
                  onClick={() => applyTriage("later", "button")}
                  className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full border border-accent/50 bg-accent/10 px-3 text-[0.78rem] font-semibold text-accent transition-colors hover:bg-accent/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  <Clock3 className="size-3.5" aria-hidden />
                  Later
                </button>
                <button
                  type="button"
                  data-testid="triage-undo"
                  disabled={!hasAnyTriage}
                  onClick={handleUndo}
                  className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full border border-line bg-surface px-3 text-[0.78rem] font-semibold text-ink transition-colors hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  <Undo2 className="size-3.5" aria-hidden />
                  Undo
                </button>
              </div>
              <p className="mt-2 text-center text-[0.75rem] leading-relaxed text-muted">
                Swipe right to keep for later · swipe left to skip. Tap the card to read.
              </p>
            </>
          ) : (
            <div
              data-testid="triage-empty"
              className="mt-6 rounded-card border border-line bg-surface p-6 text-center"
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
          )}
        </div>
      </div>
    </section>
  );
}

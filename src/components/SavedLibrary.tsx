import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Bookmark,
  Check,
  ChevronRight,
  Clock3,
  Copy,
  Download,
  Highlighter,
  Link2,
  RotateCcw,
  Trash2,
} from "lucide-react";
import ArticleReader, { type StoryPatch } from "./ArticleReader";
import IosInstallTip from "./IosInstallTip";
import type { EditionStory } from "../lib/edition";
import { trackEvent } from "../lib/analytics";
import { subscribeEditionReplaced } from "../lib/flightPacker";
import { subscribeStorageCleared } from "../lib/localData";
import { emptyInsights } from "../lib/readingInsights";
import { consumeSavedHighlightsRequest } from "../lib/savedNavigation";
import { clearSkipped, setArticleTriage } from "../lib/triage";
import { useTrailingScrollHint } from "../lib/scrollAffordance";
import { useOnlineStatus } from "../lib/useOnlineStatus";
import { useReaderHistory } from "../lib/useReaderHistory";
import {
  buildSavedMarkdown,
  clearQueuedLinks,
  getSavedLibrary,
  hostOf,
  removeBookmark,
  removeHighlight,
  removeQueuedLink,
  safeHttpUrl,
  type SavedLibraryView,
  type SavedStory,
} from "../lib/saved";

/**
 * T6a — The Saved library.
 *
 * The traveller's own record of what they kept: bookmarked stories they can
 * reopen in the cabin reader, the "Read After Landing" link queue, and an
 * on-device reading-moments card. Nothing here touches the network; the
 * analytics switch now lives in the ⚙ sheet (T18b-b).
 */

function formatMinutes(minutes: number): string {
  return minutes > 0 ? `${minutes} min read` : "Quick read";
}

type SavedFilter =
  | "all"
  | "later"
  | "bookmarks"
  | "highlights"
  | "links"
  | "read"
  | "skipped";

const SAVED_FILTERS: { id: SavedFilter; label: string }[] = [
  { id: "all", label: "All Saved" },
  { id: "later", label: "Later" },
  { id: "bookmarks", label: "Bookmarks" },
  { id: "highlights", label: "Highlights" },
  { id: "links", label: "Links" },
  { id: "read", label: "Read" },
  { id: "skipped", label: "Skipped" },
];

/** v2.1d — live counts for the filter pills (hidden while zero). */
function savedFilterCounts(view: SavedLibraryView): Record<SavedFilter, number> {
  // Exactly what "All Saved" lists: a story kept both ways counts once.
  const stories = new Set([...view.bookmarks, ...view.later].map((story) => story.article.id));
  return {
    all: stories.size + view.highlights.length + view.links.length,
    later: view.later.length,
    bookmarks: view.bookmarks.length,
    highlights: view.highlights.length,
    links: view.links.length,
    read: view.read.length,
    skipped: view.skipped.length,
  };
}

function LibraryEmpty({
  testId,
  icon,
  children,
}: {
  testId: string;
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      data-testid={testId}
      className="rounded-card border border-dashed border-line bg-surface/60 px-6 py-6 text-center"
    >
      <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-surface-2 text-muted">
        {icon}
      </span>
      <p className="mx-auto mt-3 max-w-[36ch] text-[0.85rem] leading-relaxed text-muted">
        {children}
      </p>
    </div>
  );
}

/** v2.1c — one row for Later / Read / Skipped, opened in the same cabin reader. */
function SavedListRow({
  story,
  kind,
  onOpen,
  action,
}: {
  story: SavedStory;
  kind: "later" | "read" | "skipped";
  onOpen: (story: EditionStory) => void;
  action?: ReactNode;
}) {
  const title = story.content?.title ?? "Untitled story";
  const source = story.content?.sourceName ?? story.article.topicId;
  const minutes =
    story.readMinutes ?? story.content?.readMinutes ?? story.article.readMinutes;

  return (
    <li
      data-testid={`saved-${kind}-story-${story.article.id}`}
      className="flex items-center gap-3 px-4 py-3.5"
    >
      <button
        type="button"
        data-testid={`open-saved-${kind}-${story.article.id}`}
        onClick={() => onOpen(story)}
        className="flex min-w-0 flex-1 items-center gap-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        <span className="min-w-0 flex-1">
          <span className="block font-serif text-[1.02rem] leading-snug font-semibold text-balance">
            {title}
          </span>
          <span className="mt-1 block text-[0.75rem] text-muted">
            {source} · {formatMinutes(minutes)}
          </span>
        </span>
        <ChevronRight
          className="size-4 shrink-0 text-muted"
          aria-hidden="true"
          data-testid={`saved-${kind}-chevron-${story.article.id}`}
        />
      </button>
      {action}
    </li>
  );
}

function StatTile({
  label,
  value,
  testId,
  lines = 1,
}: {
  label: string;
  value: string;
  testId: string;
  /** 2 lets a chapter name wrap instead of being cut off on a phone. */
  lines?: 1 | 2;
}) {
  return (
    <div className="min-w-0 rounded-2xl border border-line bg-surface px-3 py-3">
      <p
        data-testid={testId}
        title={value}
        className={
          lines === 2
            ? "line-clamp-2 font-serif text-base leading-snug font-semibold"
            : "truncate font-serif text-xl leading-none font-semibold"
        }
      >
        {value}
      </p>
      <p className="mt-1.5 text-[0.75rem] font-semibold uppercase tracking-[0.12em] text-muted">
        {label}
      </p>
    </div>
  );
}

export default function SavedLibrary({
  initialArticleId = null,
  adoptEntry = null,
  onInitialArticleResolved,
}: {
  /** The story that was open here when the page reloaded. */
  initialArticleId?: string | null;
  adoptEntry?: { id: string; depth: number } | null;
  onInitialArticleResolved?: () => void;
} = {}) {
  const [view, setView] = useState<SavedLibraryView | null>(null);
  const [reading, setReading] = useState<EditionStory | null>(null);
  // A storage rejection must never leave the traveller on a loading line forever.
  const [loadError, setLoadError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  // "Clear all" is destructive and un-undoable, so it takes a second tap.
  const [confirmingClear, setConfirmingClear] = useState(false);
  // v2.1c — library filter pills; `all` keeps every existing section visible.
  const [filter, setFilter] = useState<SavedFilter>("all");
  const [confirmingClearSkipped, setConfirmingClearSkipped] = useState(false);
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const [passageMessage, setPassageMessage] = useState<string | null>(null);
  // A saved link tapped in the air must answer instead of looking dead.
  const [linkMessage, setLinkMessage] = useState<string | null>(null);
  const isOnline = useOnlineStatus();
  const openedTracked = useRef(false);
  const confirmTimer = useRef<number | null>(null);
  const clearSkippedTimer = useRef<number | null>(null);
  // A transient "Copied…" receipt should not sit there for the rest of the visit.
  const exportTimer = useRef<number | null>(null);
  // The button that opened the reader, so focus can come home on close.
  const readingTrigger = useRef<HTMLElement | null>(null);

  const refresh = useCallback(async () => {
    const next = await getSavedLibrary();
    setView(next);
    // An emptied queue must also disarm the confirm prompt.
    if (next.links.length === 0) setConfirmingClear(false);
    if (next.skipped.length === 0) {
      if (clearSkippedTimer.current) window.clearTimeout(clearSkippedTimer.current);
      clearSkippedTimer.current = null;
      setConfirmingClearSkipped(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoadError(false);

    void (async () => {
      try {
        // E2E seam: `e2e/a11y-resilience.spec.ts` forces this rejection to prove
        // the retryable error state. A real traveller never sets this global.
        if (window.__PREFLIGHT_FORCE_STORAGE_ERROR__) {
          throw new Error("storage unavailable");
        }

        const library = await getSavedLibrary();
        if (cancelled) return;
        setView(library);
      } catch {
        if (!cancelled) setLoadError(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  useEffect(() => {
    return () => {
      if (confirmTimer.current) window.clearTimeout(confirmTimer.current);
      if (clearSkippedTimer.current) window.clearTimeout(clearSkippedTimer.current);
      if (exportTimer.current) window.clearTimeout(exportTimer.current);
    };
  }, []);

  // Back on the ground, the "still in the air" answer is no longer true.
  useEffect(() => {
    if (isOnline) setLinkMessage(null);
  }, [isOnline]);

  /** Show a short-lived export receipt, replacing any older one. */
  const showExportNotice = useCallback((text: string) => {
    setExportMessage(text);
    if (exportTimer.current) window.clearTimeout(exportTimer.current);
    exportTimer.current = window.setTimeout(() => setExportMessage(null), 4_000);
  }, []);

  const retryLoad = useCallback(() => {
    void trackEvent("load_retried", { surface: "saved" });
    setReloadKey((current) => current + 1);
  }, []);

  const disarmClear = useCallback(() => {
    if (confirmTimer.current) window.clearTimeout(confirmTimer.current);
    confirmTimer.current = null;
    setConfirmingClear(false);
  }, []);

  const armClear = useCallback(() => {
    setConfirmingClear(true);
    if (confirmTimer.current) window.clearTimeout(confirmTimer.current);
    // A confirm prompt that waits forever is its own hazard: disarm after 5s.
    confirmTimer.current = window.setTimeout(() => setConfirmingClear(false), 5_000);
  }, []);

  const disarmClearSkipped = useCallback(() => {
    if (clearSkippedTimer.current) window.clearTimeout(clearSkippedTimer.current);
    clearSkippedTimer.current = null;
    setConfirmingClearSkipped(false);
  }, []);

  const armClearSkipped = useCallback(() => {
    setConfirmingClearSkipped(true);
    if (clearSkippedTimer.current) window.clearTimeout(clearSkippedTimer.current);
    clearSkippedTimer.current = window.setTimeout(() => setConfirmingClearSkipped(false), 5_000);
  }, []);

  const selectFilter = useCallback(
    (next: SavedFilter) => {
      disarmClearSkipped();
      setFilter(next);
      void trackEvent("saved_filter_changed", { filter: next });
    },
    [disarmClearSkipped]
  );

  const restoreSkipped = useCallback(
    async (story: EditionStory) => {
      disarmClearSkipped();
      if (!setArticleTriage(story.article.id, null)) return;
      void trackEvent("saved_skipped_restored", {
        topicId: story.content?.topicId ?? story.article.topicId,
      });
      await refresh();
    },
    [disarmClearSkipped, refresh]
  );

  const clearAllSkipped = useCallback(async () => {
    disarmClearSkipped();
    const cleared = clearSkipped();
    if (cleared > 0) void trackEvent("triage_skipped_cleared", { cleared });
    await refresh();
  }, [disarmClearSkipped, refresh]);

  /**
   * T18c-b — the destructive reset moved into the ⚙ sheet, but this tab stays
   * mounted behind it, so follow the device instead of a cached library view.
   */
  useEffect(
    () =>
      subscribeStorageCleared(() => {
        setReading(null);
        setLinkMessage(null);
        void refresh();
      }),
    [refresh]
  );

  // A download that finishes while this tab is open changes what is kept.
  useEffect(() => subscribeEditionReplaced(() => void refresh()), [refresh]);

  const openSavedStory = useCallback((story: EditionStory) => {
    const active = document.activeElement;
    readingTrigger.current = active instanceof HTMLElement ? active : null;
    setReading(story);
  }, []);

  const closeReader = useCallback(
    (via: "control" | "history" = "control") => {
      setReading(null);

      const trigger = readingTrigger.current;
      readingTrigger.current = null;
      if (trigger) requestAnimationFrame(() => trigger.focus());

      void trackEvent("reader_closed", { via });
      void refresh();
    },
    [refresh]
  );

  // T5b — browser/Android Back closes a saved story too, instead of leaving.
  const openSavedFromHistory = useCallback(
    (articleId: string) => {
      if (!view) return;
      const story = [
        ...view.bookmarks,
        ...view.later,
        ...view.read,
        ...view.skipped,
      ].find((entry) => entry.article.id === articleId);
      if (story) setReading(story);
    },
    [view]
  );

  const closeReaderFromHistory = useCallback(() => closeReader("history"), [closeReader]);

  useReaderHistory(
    reading?.article.id ?? null,
    openSavedFromHistory,
    closeReaderFromHistory,
    adoptEntry
  );

  // Once the library has loaded, return to the story that was open here.
  useEffect(() => {
    if (!initialArticleId || !view) return;
    openSavedFromHistory(initialArticleId);
    onInitialArticleResolved?.();
  }, [initialArticleId, view, openSavedFromHistory, onInitialArticleResolved]);

  // One anonymous event per visit: how much is actually being kept. Counts only.
  useEffect(() => {
    if (!view || openedTracked.current) return;
    openedTracked.current = true;
    void trackEvent("saved_opened", {
      bookmarks: view.bookmarks.length,
      links: view.links.length,
      highlights: view.highlights.length,
    });
    // T13b-a — the insights card reports its own shape, never its content:
    // counts, minutes and a calibrated flag, no chapter name and no pace number.
    void trackEvent("reading_insights_viewed", {
      storiesOpened: view.insights.storiesOpened,
      storiesFinished: view.insights.storiesFinished,
      readingMinutes: view.insights.readingMinutes,
      offlineMinutes: view.insights.offlineMinutes,
      calibrated: view.insights.calibrated,
    });
  }, [view]);

  /**
   * T8b-c — the End of Edition colophon asks for the kept passages directly.
   *
   * The request is consumed only once the library has rendered, so the heading
   * really exists; a plain visit to Saved never scrolls anywhere.
   */
  useEffect(() => {
    if (!view) return;
    if (!consumeSavedHighlightsRequest()) return;

    document
      .getElementById("highlights-heading")
      ?.scrollIntoView({ block: "start", behavior: "auto" });
  }, [view]);

  const unbookmark = useCallback(
    async (story: EditionStory) => {
      await removeBookmark(story.article.id);
      void trackEvent("saved_bookmark_removed", {
        topicId: story.content?.topicId ?? story.article.topicId,
      });
      await refresh();
    },
    [refresh]
  );

  const dropLink = useCallback(
    async (id: number | undefined, url: string) => {
      if (id == null) return;
      await removeQueuedLink(id);
      void trackEvent("queued_link_removed", { host: hostOf(url) });
      await refresh();
    },
    [refresh]
  );

  const dropAllLinks = useCallback(async () => {
    disarmClear();
    const removed = await clearQueuedLinks();
    void trackEvent("queued_links_cleared", { count: removed });
    await refresh();
  }, [refresh, disarmClear]);

  /** Forget one kept passage. The row disappearing is the receipt. */
  const dropHighlight = useCallback(
    async (id: number | undefined, topicId: string) => {
      if (id == null) return;
      const removed = await removeHighlight(id);
      if (!removed) {
        setPassageMessage("This device could not remove that passage — try again.");
        return;
      }
      setPassageMessage(null);
      void trackEvent("highlight_removed", { topicId });
      await refresh();
    },
    [refresh]
  );

  /**
   * T6b-b — everything the traveller kept, in one plain Markdown document.
   *
   * Both paths build the exact same string; only the delivery differs (a real
   * file download or the system clipboard). Nothing is uploaded: the blob and
   * the clipboard never leave the device.
   */
  const exportLibrary = useCallback(
    async (format: "download" | "clipboard") => {
      if (!view) return;

      // Retire the previous receipt before the new one is ready, so "Copied…"
      // can never describe the export that came before it.
      setExportMessage(null);
      if (exportTimer.current) window.clearTimeout(exportTimer.current);

      const markdown = buildSavedMarkdown(view);

      if (format === "download") {
        const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = "preflight-saved.md";
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        // Revoke once the browser has started the download.
        window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
        showExportNotice("Saved to your downloads.");
      } else {
        try {
          await navigator.clipboard.writeText(markdown);
          showExportNotice("Copied to the clipboard.");
        } catch {
          showExportNotice("This browser blocked the clipboard — use Download file instead.");
        }
      }

      void trackEvent("highlights_exported", {
        bookmarks: view.bookmarks.length,
        highlights: view.highlights.length,
        links: view.links.length,
        format,
      });
    },
    [view, showExportNotice]
  );

  const patchStory = useCallback((articleId: string, patch: StoryPatch) => {
    setReading((current) =>
      current && current.article.id === articleId
        ? { ...current, article: { ...current.article, ...patch } }
        : current
    );

    setView((current) => {
      if (!current) return current;
      const apply = (stories: SavedStory[], dropUnbookmarked: boolean) =>
        stories
          .filter(
            (story) =>
              !(dropUnbookmarked && story.article.id === articleId && patch.isBookmarked === false)
          )
          .map((story) =>
            story.article.id === articleId
              ? { ...story, article: { ...story.article, ...patch } }
              : story
          );
      return {
        ...current,
        bookmarks: apply(current.bookmarks, true),
        later: apply(current.later, false),
        read: apply(current.read, false),
        skipped: apply(current.skipped, false),
      };
    });
  }, []);

  const readerStories = useMemo<SavedStory[]>(() => {
    if (!view) return [];
    if (filter === "later") return view.later;
    if (filter === "read") return view.read;
    if (filter === "skipped") return view.skipped;
    return view.bookmarks;
  }, [filter, view]);

  const storiesOpened =
    view?.stats.eventCounts.find((entry) => entry.name === "article_opened")?.count ?? 0;
  const insights = view?.insights ?? emptyInsights();
  const hasAnything =
    view !== null &&
    view.bookmarks.length + view.highlights.length + view.links.length > 0;
  const filterCounts = view ? savedFilterCounts(view) : null;
  const savedFiltersRail = useTrailingScrollHint<HTMLDivElement>(
    filterCounts
      ? `${filter}:${SAVED_FILTERS.map((entry) => `${entry.id}:${filterCounts[entry.id]}`).join(",")}`
      : filter
  );

  return (
    <section aria-labelledby="saved-heading" className="space-y-6 pb-10">
      <div>
        <p className="eyebrow">Saved</p>
        <h1
          id="saved-heading"
          className="mt-2 font-serif text-[2rem] leading-[1.08] font-semibold tracking-tight text-balance"
        >
          Keep what stays with you.
        </h1>
        <p className="mt-3 text-[0.95rem] leading-relaxed text-muted">
          Bookmarks, highlights and saved links live on this device only — no account, no
          sync, no signal required.
        </p>
      </div>

      {/* T6b-c — only renders on iOS Safari outside standalone mode. */}
      <IosInstallTip surface="saved" />

      {view === null ? (
        loadError ? (
          <div className="space-y-3">
            <p
              role="status"
              data-testid="saved-load-error"
              className="text-[0.9rem] leading-relaxed text-muted"
            >
              This device refused to read its local storage, so your library cannot be shown right
              now. Nothing was deleted — try again.
            </p>
            <button
              type="button"
              data-testid="saved-retry"
              onClick={retryLoad}
              className="inline-flex min-h-11 items-center rounded-full border border-ink bg-ink px-4 text-sm font-semibold text-canvas transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              Try again
            </button>
          </div>
        ) : (
          <p
            role="status"
            aria-live="polite"
            data-testid="saved-loading"
            className="text-sm text-muted"
          >
            Reading your library…
          </p>
        )
      ) : (
        <>
          {/* v2.1c — one horizontal rail filters the library without leaving the tab. */}
          <div className="relative">
            <div
              ref={savedFiltersRail.ref}
              role="group"
              aria-label="Filter saved library"
              data-testid="saved-filters"
              className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              {SAVED_FILTERS.map((entry) => {
                const active = filter === entry.id;
                const count = filterCounts?.[entry.id] ?? 0;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    data-testid={`saved-filter-${entry.id}`}
                    data-count={count}
                    aria-pressed={active}
                    data-active={active}
                    onClick={() => selectFilter(entry.id)}
                    className={`inline-flex min-h-11 shrink-0 items-center rounded-full border px-4 text-[0.78rem] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                      active
                        ? "border-ink bg-ink text-canvas"
                        : "border-line bg-surface text-muted hover:text-ink"
                    }`}
                  >
                    {entry.label}
                    {count > 0 ? ` (${count})` : ""}
                  </button>
                );
              })}
            </div>
            {savedFiltersRail.showHint && (
              <div
                aria-hidden="true"
                data-testid="saved-filters-fade"
                className="pointer-events-none absolute inset-y-0 -right-1 w-10 bg-gradient-to-l from-canvas via-canvas/70 to-transparent"
              />
            )}
          </div>

          <div
            className={`space-y-6 ${
              filter === "all" ? "lg:grid lg:grid-cols-2 lg:items-start lg:gap-x-10 lg:gap-y-8 lg:space-y-0" : "lg:max-w-3xl"
            }`}
          >
          {/* v2.1d — Later appears inside All Saved whenever it has stories, so a
              right-swiped keep-for-later can never hide behind its own pill. */}
          {(filter === "later" || (filter === "all" && view.later.length > 0)) && (
            <section aria-labelledby="later-heading" className="space-y-2">
              <div className="flex items-baseline justify-between gap-3">
                <h2
                  id="later-heading"
                  className="text-[0.75rem] font-semibold uppercase tracking-[0.16em] text-muted"
                >
                  Later
                </h2>
                <span className="text-[0.75rem] text-muted">{view.later.length}</span>
              </div>
              {view.later.length === 0 ? (
                <LibraryEmpty
                  testId="saved-later-empty"
                  icon={<Clock3 className="size-5" aria-hidden />}
                >
                  Nothing marked later yet. Swipe right or tap Later in Triage and it waits here.
                </LibraryEmpty>
              ) : (
                <ul
                  data-testid="saved-later"
                  className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface"
                >
                  {view.later.map((story) => (
                    <SavedListRow
                      key={story.article.id}
                      story={story}
                      kind="later"
                      onOpen={openSavedStory}
                    />
                  ))}
                </ul>
              )}
            </section>
          )}

          {/* Bookmarks ------------------------------------------------------ */}
          {(filter === "all" || filter === "bookmarks") && (
          <section aria-labelledby="bookmarks-heading" className="space-y-2">
            <div className="flex items-baseline justify-between gap-3">
              <h2
                id="bookmarks-heading"
                className="text-[0.75rem] font-semibold uppercase tracking-[0.16em] text-muted"
              >
                Bookmarked stories
              </h2>
              <span className="text-[0.75rem] text-muted">{view.bookmarks.length}</span>
            </div>

            {view.bookmarks.length === 0 ? (
              <div
                data-testid="saved-bookmarks-empty"
                className="rounded-card border border-dashed border-line bg-surface/60 px-6 py-8 text-center"
              >
                <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-surface-2 text-muted">
                  <Bookmark className="size-5" aria-hidden />
                </span>
                <p className="mt-4 font-serif text-lg font-semibold">Nothing saved yet</p>
                <p className="mx-auto mt-1 max-w-[34ch] text-[0.85rem] leading-relaxed text-muted">
                  While reading, tap <span className="font-semibold text-ink">Save</span> in the
                  reader bar to pin a story here.
                </p>
              </div>
            ) : (
              <ul data-testid="saved-bookmarks" className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface">
                {view.bookmarks.map((story) => {
                  const title = story.content?.title ?? "Untitled story";
                  const source = story.content?.sourceName ?? story.article.topicId;
                  // Issue fix — `readMinutes` is already priced at the same
                  // measured pace the Read tab uses; never re-derive it here.
                  const minutes =
                    story.readMinutes ??
                    story.content?.readMinutes ??
                    story.article.readMinutes;

                  return (
                    <li
                      key={story.article.id}
                      data-testid={`saved-story-${story.article.id}`}
                      className="flex items-center gap-3 px-4 py-3.5"
                    >
                      <button
                        type="button"
                        data-testid={`open-saved-${story.article.id}`}
                        onClick={() => openSavedStory(story)}
                        className="flex min-w-0 flex-1 items-center gap-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block font-serif text-[1.02rem] leading-snug font-semibold text-balance">
                            {title}
                          </span>
                          <span className="mt-1 block text-[0.75rem] text-muted">
                            {source} · {formatMinutes(minutes)}
                          </span>
                        </span>
                        {/* T5d-b — a saved row opens the reader; say so. */}
                        <ChevronRight
                          className="size-4 shrink-0 text-muted"
                          aria-hidden="true"
                          data-testid={`saved-chevron-${story.article.id}`}
                        />
                      </button>
                      <button
                        type="button"
                        data-testid={`unbookmark-${story.article.id}`}
                        aria-label={`Remove ${title} from saved`}
                        onClick={() => void unbookmark(story)}
                        className="grid size-11 shrink-0 place-items-center rounded-xl text-muted transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
          )}

          {/* Kept passages ------------------------------------------------- */}
          {(filter === "all" || filter === "highlights") && (
          <section
            aria-labelledby="highlights-heading"
            className="scroll-mt-24 space-y-2"
          >
            <div className="flex items-baseline justify-between gap-3">
              <h2
                id="highlights-heading"
                className="text-[0.75rem] font-semibold uppercase tracking-[0.16em] text-muted"
              >
                Highlights
              </h2>
              <span className="text-[0.75rem] text-muted">{view.highlights.length}</span>
            </div>

            {view.highlights.length === 0 ? (
              <div
                data-testid="saved-highlights-empty"
                className="rounded-card border border-dashed border-line bg-surface/60 px-6 py-6 text-center"
              >
                <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-surface-2 text-muted">
                  <Highlighter className="size-5" aria-hidden />
                </span>
                <p className="mt-3 text-[0.85rem] leading-relaxed text-muted">
                  Select a sentence while reading and tap{" "}
                  <span className="font-semibold text-ink">Highlight</span> to keep it here — with
                  an optional note.
                </p>
              </div>
            ) : (
              <ul
                data-testid="saved-highlights"
                className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface"
              >
                {view.highlights.map((entry) => {
                  const id = entry.highlight.id;
                  return (
                    <li
                      key={id ?? `${entry.highlight.articleId}-${entry.highlight.createdAt}`}
                      data-testid={`saved-highlight-${id}`}
                      className="flex items-start gap-3 px-4 py-3.5"
                    >
                      <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-xl bg-surface-2 text-accent">
                        <Highlighter className="size-4" aria-hidden />
                      </span>
                      <div className="min-w-0 flex-1">
                        <blockquote className="border-l-2 border-accent/40 pl-3 font-serif text-[0.96rem] leading-relaxed">
                          {entry.highlight.text}
                        </blockquote>
                        {entry.highlight.note && (
                          <p className="mt-1.5 text-[0.8rem] leading-relaxed text-muted">
                            <span className="font-semibold text-ink">Note:</span>{" "}
                            {entry.highlight.note}
                          </p>
                        )}
                        <p className="mt-1.5 truncate text-[0.75rem] text-muted">
                          From {entry.title} · {entry.sourceName}
                        </p>
                      </div>
                      <button
                        type="button"
                        data-testid={`remove-highlight-${id}`}
                        aria-label={`Remove passage from ${entry.title}`}
                        onClick={() => void dropHighlight(id, entry.topicId)}
                        className="grid size-11 shrink-0 place-items-center rounded-xl text-muted transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}

            {passageMessage && (
              <p
                role="status"
                aria-live="polite"
                data-testid="highlight-status"
                className="text-[0.78rem] leading-relaxed text-muted"
              >
                {passageMessage}
              </p>
            )}
          </section>
          )}

          {/* Read after landing -------------------------------------------- */}
          {(filter === "all" || filter === "links") && (
          <section aria-labelledby="links-heading" className="space-y-2">
            <div className="flex items-baseline justify-between gap-3">
              <h2
                id="links-heading"
                className="text-[0.75rem] font-semibold uppercase tracking-[0.16em] text-muted"
              >
                Links for later
              </h2>
              {view.links.length > 0 &&
                (confirmingClear ? (
                  <span className="flex items-center gap-2">
                    <button
                      type="button"
                      data-testid="clear-links"
                      onClick={() => void dropAllLinks()}
                      className="inline-flex min-h-11 items-center text-[0.75rem] font-semibold text-accent underline decoration-accent/40 underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    >
                      Confirm clear?
                    </button>
                    <button
                      type="button"
                      data-testid="clear-links-cancel"
                      onClick={disarmClear}
                      className="inline-flex min-h-11 items-center text-[0.75rem] font-semibold text-muted underline decoration-line underline-offset-4 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    >
                      Cancel
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    data-testid="clear-links"
                    onClick={armClear}
                    className="inline-flex min-h-11 items-center text-[0.75rem] font-semibold text-muted underline decoration-line underline-offset-4 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  >
                    Clear all
                  </button>
                ))}
            </div>

            {view.links.length === 0 ? (
              <div
                data-testid="queued-links-empty"
                className="rounded-card border border-dashed border-line bg-surface/60 px-6 py-6 text-center"
              >
                <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-surface-2 text-muted">
                  <Link2 className="size-5" aria-hidden />
                </span>
                <p className="mt-3 text-[0.85rem] leading-relaxed text-muted">
                  Nothing saved for later. Links you open while offline wait here.
                </p>
              </div>
            ) : (
              <ul
                data-testid="queued-links"
                className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface"
              >
                {view.links.map((link) => {
                  const target = safeHttpUrl(link.url);
                  const title = link.title || "Saved link";

                  return (
                    <li
                      key={link.id}
                      data-testid={`queued-link-${link.id}`}
                      className="flex items-start gap-3 px-4 py-3.5"
                    >
                      <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-xl bg-surface-2 text-accent">
                        <Link2 className="size-4" aria-hidden />
                      </span>
                      {target ? (
                        /*
                         * A real anchor, not a div with a handler: the queue is
                         * the whole point of "Read After Landing", so a tap on
                         * the ground must navigate in a new tab. `noopener`
                         * keeps the opened page away from this window, and the
                         * only thing that can cancel it is the airplane-mode
                         * answer below.
                         */
                        <a
                          data-testid={`open-link-${link.id}`}
                          href={target}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(event) => {
                            if (!isOnline) {
                              event.preventDefault();
                              setLinkMessage(
                                "You're still in the air — this link opens once you land. It stays here."
                              );
                              return;
                            }
                            void trackEvent("saved_link_opened", { host: hostOf(link.url) });
                          }}
                          className="flex min-h-11 min-w-0 flex-1 flex-col justify-center rounded-lg outline-offset-4 focus-visible:outline-2 focus-visible:outline-accent"
                        >
                          <span className="truncate text-[0.92rem] leading-snug font-semibold underline decoration-line underline-offset-4 hover:decoration-accent">
                            {title}
                          </span>
                          <span className="mt-0.5 truncate text-[0.75rem] text-muted">
                            {hostOf(link.url)}
                          </span>
                          {link.fromTitle && (
                            <span
                              data-testid={`link-from-${link.id}`}
                              className="mt-0.5 line-clamp-2 text-[0.75rem] leading-snug text-muted"
                            >
                              From {link.fromTitle}
                            </span>
                          )}
                        </a>
                      ) : (
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[0.92rem] leading-snug font-semibold">
                            {title}
                          </p>
                          <p className="mt-0.5 truncate text-[0.75rem] text-muted">
                            This saved link has no usable web address.
                          </p>
                        </div>
                      )}
                      <button
                        type="button"
                        data-testid={`remove-link-${link.id}`}
                        aria-label={`Remove ${link.title || "saved link"}`}
                        onClick={() => void dropLink(link.id, link.url)}
                        className="grid size-11 shrink-0 place-items-center rounded-xl text-muted transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}

            {linkMessage && (
              <p
                role="status"
                aria-live="polite"
                data-testid="link-status"
                className="text-[0.78rem] leading-relaxed text-muted"
              >
                {linkMessage}
              </p>
            )}
          </section>
          )}

          {/* v2.1c — Read / Skipped story filters ------------------------- */}
          {filter === "read" && (
            <section aria-labelledby="read-heading" className="space-y-2">
              <div className="flex items-baseline justify-between gap-3">
                <h2
                  id="read-heading"
                  className="text-[0.75rem] font-semibold uppercase tracking-[0.16em] text-muted"
                >
                  Read
                </h2>
                <span className="text-[0.75rem] text-muted">{view.read.length}</span>
              </div>
              {view.read.length === 0 ? (
                <LibraryEmpty
                  testId="saved-read-empty"
                  icon={<Check className="size-5" aria-hidden />}
                >
                  No finished stories yet. Mark a story read and it appears here.
                </LibraryEmpty>
              ) : (
                <ul
                  data-testid="saved-read"
                  className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface"
                >
                  {view.read.map((story) => (
                    <SavedListRow
                      key={story.article.id}
                      story={story}
                      kind="read"
                      onOpen={openSavedStory}
                    />
                  ))}
                </ul>
              )}
            </section>
          )}

          {filter === "skipped" && (
            <section aria-labelledby="skipped-heading" className="space-y-2">
              <div className="flex items-baseline justify-between gap-3">
                <h2
                  id="skipped-heading"
                  className="text-[0.75rem] font-semibold uppercase tracking-[0.16em] text-muted"
                >
                  Skipped
                </h2>
                {view.skipped.length > 0 &&
                  (confirmingClearSkipped ? (
                    <span className="flex items-center gap-2">
                      <button
                        type="button"
                        data-testid="clear-skipped"
                        onClick={() => void clearAllSkipped()}
                        className="inline-flex min-h-11 items-center text-[0.75rem] font-semibold text-accent underline decoration-accent/40 underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                      >
                        Confirm clear?
                      </button>
                      <button
                        type="button"
                        data-testid="clear-skipped-cancel"
                        onClick={disarmClearSkipped}
                        className="inline-flex min-h-11 items-center text-[0.75rem] font-semibold text-muted underline decoration-line underline-offset-4 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                      >
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      data-testid="clear-skipped"
                      onClick={armClearSkipped}
                      className="inline-flex min-h-11 items-center text-[0.75rem] font-semibold text-muted underline decoration-line underline-offset-4 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    >
                      Clear skipped
                    </button>
                  ))}
              </div>
              {view.skipped.length === 0 ? (
                <LibraryEmpty
                  testId="saved-skipped-empty"
                  icon={<RotateCcw className="size-5" aria-hidden />}
                >
                  No skipped stories. Anything you skip in Triage waits here until you restore it.
                </LibraryEmpty>
              ) : (
                <ul
                  data-testid="saved-skipped"
                  className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface"
                >
                  {view.skipped.map((story) => {
                    const title = story.content?.title ?? "Untitled story";
                    return (
                      <SavedListRow
                        key={story.article.id}
                        story={story}
                        kind="skipped"
                        onOpen={openSavedStory}
                        action={
                          <button
                            type="button"
                            data-testid={`restore-skipped-${story.article.id}`}
                            aria-label={`Restore ${title} to your reading list`}
                            onClick={() => void restoreSkipped(story)}
                            className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-[0.75rem] font-semibold text-accent transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                          >
                            <RotateCcw className="size-3.5" aria-hidden />
                            Restore
                          </button>
                        }
                      />
                    );
                  })}
                </ul>
              )}
            </section>
          )}

          {/* Portable copy ------------------------------------------------ */}
          <section aria-labelledby="export-heading" className="space-y-2">
            <h2
              id="export-heading"
              className="text-[0.75rem] font-semibold uppercase tracking-[0.16em] text-muted"
            >
              Take it with you
            </h2>
            <div className="rounded-card border border-line bg-surface p-4">
              <p className="text-sm font-semibold">Save a copy to your phone</p>
              <p className="mt-0.5 text-[0.78rem] leading-relaxed text-muted">
                Downloads your saved stories and highlights as a simple text file.
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="export-markdown"
                  disabled={!hasAnything}
                  onClick={() => void exportLibrary("download")}
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-ink bg-ink px-4 text-[0.78rem] font-semibold text-canvas transition-opacity hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  <Download className="size-3.5" aria-hidden />
                  Download file
                </button>
                <button
                  type="button"
                  data-testid="copy-markdown"
                  disabled={!hasAnything}
                  onClick={() => void exportLibrary("clipboard")}
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-surface px-4 text-[0.78rem] font-semibold text-muted transition-colors hover:bg-surface-2 hover:text-ink disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  <Copy className="size-3.5" aria-hidden />
                  Copy
                </button>
              </div>
              {exportMessage && (
                <p
                  role="status"
                  aria-live="polite"
                  data-testid="export-status"
                  className="mt-2 text-[0.78rem] leading-relaxed text-accent"
                >
                  {exportMessage}
                </p>
              )}
            </div>
          </section>

          {/* Reading moments ----------------------------------------------- */}
          <section aria-labelledby="stats-heading" className="space-y-2">
            <h2
              id="stats-heading"
              className="text-[0.75rem] font-semibold uppercase tracking-[0.16em] text-muted"
            >
              Reading moments
            </h2>
            <div
              data-testid="reading-stats"
              className="rounded-card border border-line bg-surface p-4"
            >
              <div className="grid grid-cols-2 items-stretch gap-2 sm:grid-cols-3">
                <StatTile
                  label={storiesOpened === 1 ? "Story" : "Stories"}
                  value={String(storiesOpened)}
                  testId="stats-stories"
                />
                <StatTile
                  label="Finished"
                  value={String(insights.storiesFinished)}
                  testId="stats-finished"
                />
                <StatTile
                  label="Your pace"
                  value={insights.calibrated ? `${insights.personalWpm} wpm` : "Measuring"}
                  testId="stats-pace"
                />
                <StatTile
                  label={insights.readingMinutes === 1 ? "Minute read" : "Minutes read"}
                  value={String(insights.readingMinutes)}
                  testId="stats-minutes"
                />
                <StatTile
                  label="Offline min"
                  value={String(insights.offlineMinutes)}
                  testId="stats-offline-minutes"
                />
                <StatTile
                  label="Favourite topic"
                  value={insights.favouriteTopicName ?? "—"}
                  testId="stats-topic"
                  lines={2}
                />
              </div>
              <p className="mt-3 text-[0.75rem] leading-relaxed text-muted">
                <span data-testid="stats-days">{view.stats.daysActive}</span>
                {view.stats.daysActive === 1 ? " day" : " days"} active ·{" "}
                <span data-testid="stats-offline">{view.stats.offlineEvents}</span>{" "}
                {view.stats.offlineEvents === 1 ? "moment" : "moments"} offline. Reading
                stats are shared only as anonymous counts, never tied to you. You can turn that
                off in Settings.
              </p>
              <p
                data-testid="stats-pace-hint"
                className="mt-1.5 text-[0.75rem] leading-relaxed text-muted"
              >
                {insights.calibrated
                  ? "Your pace is measured from the stories you finish here."
                  : insights.storiesFinished > 0
                    ? "Read one full story in the reader to calibrate your pace."
                    : "Finish one full story and Preflight learns your pace."}
              </p>
            </div>
          </section>

          </div>

          {/* Privacy and device storage live in the ⚙ sheet (T18b-b / T18c-b) */}
        </>
      )}

      {reading && (
        <ArticleReader
          key={reading.article.id}
          story={reading}
          stories={readerStories}
          onClose={() => closeReader("control")}
          onNavigate={setReading}
          onStoryPatch={patchStory}
        />
      )}
    </section>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  Download,
  Filter,
  HardDrive,
  Loader2,
  MoreVertical,
  Rss,
  Share,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react";
import { isAnalyticsOptOut, setAnalyticsOptOut, trackEvent } from "../lib/analytics";
import { db } from "../db/preflightDb";
import {
  addBlockedWord,
  isArticleFiltered,
  muteSource,
  normalizeSourceKey,
  readContentFilters,
  removeBlockedWord,
  unmuteSource,
  useContentFilters,
  type ContentFilters,
} from "../lib/contentFilters";
import { getEditionView, type EditionStory } from "../lib/edition";
import { formatBytes } from "../lib/format";
import { isPackInFlight, MAX_PACK_BYTES } from "../lib/flightPacker";
import { promptInstall } from "../lib/installPrompt";
import { isStandaloneWebApp, resolveInstallMode } from "../lib/platform";
import {
  REGION_LABELS,
  REGION_PREFERENCE_OPTIONS,
  autoRegionLabel,
  detectUserRegion,
  readRegionPreference,
  writeRegionPreference,
  type RegionPreference,
} from "../lib/region";
import { useInstallPrompt } from "../lib/useInstallPrompt";
import { clearCachedEdition, resetAllLocalData, subscribeStorageCleared } from "../lib/localData";
import {
  isSimulatedOffline,
  setSimulatedOffline,
  useSimulatedOffline,
} from "../lib/useOnlineStatus";
import { useTheme } from "../lib/useTheme";
import { ThemeSwitcher } from "./ThemeSwitcher";
import MyFeedsModal from "./MyFeedsModal";
import SupportCoffeeLink from "./SupportCoffeeLink";
import ToggleRow from "./ToggleRow";

/**
 * T18a — one quiet home for appearance and "what is this app?".
 *
 * The header used to answer every settings question with three theme buttons
 * and nothing else, while the mission statement lived in the README. This sheet
 * is the home for T18: Appearance (the full three-way selector), Privacy (the
 * analytics switch and its explainer, moved out of `#saved`), Test offline mode
 * (the offline preview, moved out of the boarding card), Storage (the meter plus
 * the two two-tap destructive actions, moved out of `#preflight` and `#saved`),
 * and About & Support — so `#preflight` and `#saved` keep their focus without
 * adding a fourth bottom tab.
 */

type SettingsModalProps = {
  onClose: () => void;
};

/** One address for the About credit's "Contact me" link. */
const CONTACT_HREF = "mailto:hello@pre-flight.in";

/**
 * The credit and its contact link share these classes so the two read as one
 * sentence: same accent colour, same underline and the same 44px tap height in
 * every theme. `inline-flex` keeps the link a single unbroken tap target while
 * the surrounding `<p>` still wraps the pair onto a second line on a phone.
 */
const CREDIT_LINK_CLASS =
  "inline-flex min-h-11 items-center font-medium text-accent underline decoration-line underline-offset-4 transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

/** How many stories in the current packed edition the filters would hide. */
function countHiddenStories(
  stories: EditionStory[],
  filters: ContentFilters
): number {
  return stories.filter((story) => isArticleFiltered(story.content, filters)).length;
}

export default function SettingsModal({ onClose }: SettingsModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);
  const simulatedOffline = useSimulatedOffline();
  const { setTheme } = useTheme();
  // v2.2b — the content filters live in localStorage and repaint every screen
  // through `useContentFilters()`. The sheet reads the packed edition once (and
  // on a storage sweep) so its hidden count and source list match what the
  // traveller actually has on the phone, fully offline.
  const contentFilters = useContentFilters();
  const [editionStories, setEditionStories] = useState<EditionStory[] | null>(null);
  const [blockedWordDraft, setBlockedWordDraft] = useState("");
  // v2.3c — the My Feeds sheet stacks above Settings and owns its own history
  // entry, so Back closes it back onto this sheet first.
  const [myFeedsOpen, setMyFeedsOpen] = useState(false);
  // T18b-b: the analytics switch moved here with its explainer, so the Saved
  // tab stays a library and privacy has one discoverable home.
  const [optedOut, setOptedOut] = useState(false);
  // Regional news follows the device's own time zone unless the traveller picks
  // a region. `detectedRegion` is read once so the `Auto (India)` label cannot
  // change while the sheet is open.
  const [regionPreference, setRegionPreference] = useState<RegionPreference>(() =>
    readRegionPreference()
  );
  const detectedRegion = detectUserRegion();
  // T18c-b: the storage meter and both destructive actions live here now, so
  // the boarding card and the Saved tab stay focused on reading.
  // Issue #27 — `null` means "not read yet", so the sheet can never flash a
  // false `0 MB` while the first IndexedDB read is still in flight.
  const [usedBytes, setUsedBytes] = useState<number | null>(null);
  const [clearing, setClearing] = useState(false);
  const [clearMessage, setClearMessage] = useState<string | null>(null);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetMessage, setResetMessage] = useState<string | null>(null);
  const [confirmingReset, setConfirmingReset] = useState(false);
  const clearTimer = useRef<number | null>(null);
  const resetTimer = useRef<number | null>(null);
  // A pack that was already running when the sheet opened must not have the
  // edition pulled out from under it; read once per render (the sheet is modal).
  const packing = isPackInFlight();
  // Issue — one quiet "Install on this phone" row. It follows the same platform
  // signals as the post-pack card: iOS Safari names Share, Android names the ⋮
  // menu, and a captured `beforeinstallprompt` becomes a one-tap button. It is
  // absent once the app is already installed (standalone) or has nothing to
  // offer (e.g. iOS Chrome).
  const { canPrompt, installed } = useInstallPrompt();
  const installMode = resolveInstallMode({
    userAgent: typeof navigator === "undefined" ? "" : navigator.userAgent,
    standalone: isStandaloneWebApp(),
    installed,
    canPrompt,
  });

  const handleInstall = useCallback(async () => {
    const outcome = await promptInstall();
    void trackEvent("install_prompt_clicked", { surface: "settings", outcome });
  }, []);

  const refreshStorage = useCallback(async () => {
    try {
      const edition = await db.editions.orderBy("packedAt").last();
      setUsedBytes(edition?.totalBytes ?? 0);
    } catch {
      setUsedBytes(0);
    }
  }, []);

  const refreshEditionStories = useCallback(async () => {
    try {
      const view = await getEditionView();
      setEditionStories(view ? view.stories : []);
    } catch {
      setEditionStories([]);
    }
  }, []);

  useEffect(() => {
    void refreshStorage();
    void refreshEditionStories();
  }, [refreshStorage, refreshEditionStories]);

  // A clear or reset from this sheet is already reflected in the local state,
  // but another surface (or a later pack) may change the device while it is
  // open; following the bus keeps the meter and filter counts honest.
  useEffect(
    () =>
      subscribeStorageCleared(() => {
        void refreshStorage();
        void refreshEditionStories();
      }),
    [refreshStorage, refreshEditionStories]
  );

  const hiddenByFilters = useMemo(
    () =>
      editionStories === null
        ? null
        : countHiddenStories(editionStories, contentFilters),
    [editionStories, contentFilters]
  );

  const editionSources = useMemo(() => {
    const labels = new Map<string, string>();
    for (const story of editionStories ?? []) {
      const content = story.content;
      if (!content) continue;
      const label = content.sourceName?.trim() || content.sourceId?.trim() || "";
      if (!label) continue;
      const key = normalizeSourceKey(label);
      if (key && !labels.has(key)) labels.set(key, label);
    }
    return [...labels.entries()]
      .map(([key, label]) => ({ key, label }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [editionStories]);

  const mutedSourceLabel = useCallback(
    (key: string) => {
      const direct = editionSources.find((source) => source.key === key);
      if (direct) return direct.label;
      for (const story of editionStories ?? []) {
        const content = story.content;
        if (!content) continue;
        const candidates = [content.sourceName, content.sourceId];
        if (candidates.some((candidate) => normalizeSourceKey(candidate ?? "") === key)) {
          return content.sourceName?.trim() || content.sourceId?.trim() || key;
        }
      }
      return key;
    },
    [editionSources, editionStories]
  );

  const unmutedEditionSources = useMemo(
    () =>
      editionSources.filter(
        (source) => !contentFilters.mutedSources.includes(source.key)
      ),
    [editionSources, contentFilters]
  );

  const reportFilterChange = useCallback(
    (
      action: "word_added" | "word_removed" | "source_muted" | "source_unmuted",
      next: ContentFilters
    ) => {
      // Counts and the fixed action only — never the blocked word or source.
      void trackEvent("content_filter_changed", {
        action,
        blockedWords: next.blockedWords.length,
        mutedSources: next.mutedSources.length,
        hidden: countHiddenStories(editionStories ?? [], next),
      });
    },
    [editionStories]
  );

  const handleAddBlockedWord = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!addBlockedWord(blockedWordDraft)) return;
      setBlockedWordDraft("");
      reportFilterChange("word_added", readContentFilters());
    },
    [blockedWordDraft, reportFilterChange]
  );

  const handleRemoveBlockedWord = useCallback(
    (word: string) => {
      if (!removeBlockedWord(word)) return;
      reportFilterChange("word_removed", readContentFilters());
    },
    [reportFilterChange]
  );

  const handleMuteSource = useCallback(
    (source: string) => {
      if (!muteSource(source)) return;
      reportFilterChange("source_muted", readContentFilters());
    },
    [reportFilterChange]
  );

  const handleUnmuteSource = useCallback(
    (source: string) => {
      if (!unmuteSource(source)) return;
      reportFilterChange("source_unmuted", readContentFilters());
    },
    [reportFilterChange]
  );

  useEffect(() => {
    let cancelled = false;
    void isAnalyticsOptOut().then((value) => {
      if (!cancelled) setOptedOut(value);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * Opting out is absolute, so the event is queued *before* the switch flips
   * (turning tracking on again is queued after, or it would be dropped).
   */
  const toggleOptOut = useCallback(async () => {
    const next = !optedOut;

    if (next) await trackEvent("analytics_optout_changed", { optedOut: true });
    await setAnalyticsOptOut(next);
    if (!next) void trackEvent("analytics_optout_changed", { optedOut: false });

    setOptedOut(next);
  }, [optedOut]);

  /**
   * Regional news is a local preference, so the write is synchronous and the
   * receipt carries only the coarse region code (never a time zone or place).
   */
  const handleRegionChange = useCallback((next: RegionPreference) => {
    setRegionPreference(next);
    writeRegionPreference(next);
    void trackEvent("region_changed", {
      region: next === "auto" ? detectUserRegion() : next,
    });
  }, []);

  /**
   * T18b-c — the simulator moved here from the boarding card.
   *
   * The override is still in memory only (`src/lib/useOnlineStatus.ts`), and the
   * event is queued after the switch flips so it is itself marked offline —
   * exactly how the app records real airplane-mode usage.
   */
  const handleSimulateOffline = useCallback(() => {
    // Read the live override instead of the render closure, so a rapid second
    // tap always flips what is actually on screen (Issue #27).
    const next = !isSimulatedOffline();
    setSimulatedOffline(next);
    void trackEvent("offline_simulated", { enabled: next });
  }, []);

  const disarmClear = useCallback(() => {
    if (clearTimer.current) window.clearTimeout(clearTimer.current);
    clearTimer.current = null;
    setConfirmingClear(false);
  }, []);

  const armClear = useCallback(() => {
    setConfirmingClear(true);
    if (clearTimer.current) window.clearTimeout(clearTimer.current);
    clearTimer.current = window.setTimeout(() => setConfirmingClear(false), 5_000);
  }, []);

  const disarmReset = useCallback(() => {
    if (resetTimer.current) window.clearTimeout(resetTimer.current);
    resetTimer.current = null;
    setConfirmingReset(false);
  }, []);

  const armReset = useCallback(() => {
    setConfirmingReset(true);
    if (resetTimer.current) window.clearTimeout(resetTimer.current);
    resetTimer.current = window.setTimeout(() => setConfirmingReset(false), 5_000);
  }, []);

  useEffect(() => {
    return () => {
      if (clearTimer.current) window.clearTimeout(clearTimer.current);
      if (resetTimer.current) window.clearTimeout(resetTimer.current);
    };
  }, []);

  /** Free the packed edition, keeping bookmarks, highlights and saved links. */
  const handleClearEdition = useCallback(async () => {
    if (clearing || resetting) return;
    disarmClear();
    setClearing(true);
    setResetMessage(null);

    try {
      const { freedBytes, keptBookmarks } = await clearCachedEdition();

      setClearMessage(
        freedBytes > 0
          ? `Freed ${formatBytes(freedBytes)} — ${
              keptBookmarks > 0
                ? `${keptBookmarks} ${keptBookmarks === 1 ? "bookmark" : "bookmarks"} and your saved links kept.`
                : "your saved links are untouched."
            }`
          : "Nothing downloaded to remove."
      );
      await refreshStorage();

      void trackEvent("cache_cleared", {
        scope: "edition",
        freedBytes,
        keptBookmarks,
      });
    } catch {
      setClearMessage("Could not remove the downloaded stories from this phone.");
    } finally {
      setClearing(false);
    }
  }, [clearing, disarmClear, refreshStorage, resetting]);

  /**
   * Erase the device. Two taps, because it also removes bookmarks, highlights
   * and the Read After Landing queue — and it drops the saved theme, so the
   * screen returns to Light in place instead of describing a reset that the
   * traveller can still see did not happen.
   */
  const handleResetAll = useCallback(async () => {
    if (resetting || clearing) return;
    disarmReset();
    setResetting(true);
    setClearMessage(null);

    try {
      const { freedBytes } = await resetAllLocalData();

      setTheme("light");
      setResetMessage(
        freedBytes > 0
          ? `Erased ${formatBytes(freedBytes)} from this phone. The downloaded stories, bookmarks, highlights, links and settings are gone.`
          : "There was nothing saved on this phone to erase."
      );
      await refreshStorage();

      // Emitted after the wipe so the event itself is not deleted with the queue.
      void trackEvent("cache_cleared", { scope: "all", freedBytes, keptBookmarks: 0 });
    } catch {
      setResetMessage("Could not erase this phone's data.");
    } finally {
      setResetting(false);
    }
  }, [clearing, disarmReset, refreshStorage, resetting, setTheme]);

  // Focus enters the sheet and comes home to the ⚙ that opened it, so a
  // keyboard traveller is never dropped at the top of the document.
  useEffect(() => {
    restoreFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();

    return () => restoreFocus.current?.focus?.();
  }, []);

  // Escape closes; Tab stays inside the sheet (same contract as Wind Down).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (myFeedsOpen) return;
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;

      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      );
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, myFeedsOpen]);

  // The sheet sits over a scrollable page; lock the page behind it and restore
  // whatever inline value was there before (a token override may have set it).
  useEffect(() => {
    const body = document.body;
    const previousOverflow = body.style.overflow;
    body.style.overflow = "hidden";
    return () => {
      body.style.overflow = previousOverflow;
    };
  }, []);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      {/* Backdrop: one tap anywhere outside the sheet closes it. */}
      <div
        aria-hidden
        data-testid="settings-backdrop"
        onClick={onClose}
        className="absolute inset-0 bg-ink/40 backdrop-blur-sm"
      />

      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-heading"
        data-testid="settings-modal"
        className="relative max-h-[88dvh] w-full max-w-lg overflow-y-auto [scrollbar-color:var(--pf-line)_transparent] [scrollbar-width:thin] rounded-t-3xl border border-line bg-surface px-5 pt-4 pb-[calc(env(safe-area-inset-bottom,0px)+1.25rem)] shadow-[0_-18px_50px_-24px_rgba(0,0,0,0.55)] sm:mx-6 sm:rounded-card"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="settings-heading" className="font-serif text-[1.25rem] font-semibold">
              Settings &amp; About
            </h2>
            <p className="mt-1 text-[0.78rem] leading-relaxed text-muted">
              Appearance, privacy and the one thing this app is for.
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            data-testid="settings-close"
            aria-label="Close settings"
            onClick={onClose}
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-full border border-line bg-surface text-ink transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>

        {/* Appearance ---------------------------------------------------- */}
        <section aria-labelledby="settings-appearance-heading" className="mt-5">
          <h3
            id="settings-appearance-heading"
            className="text-[0.75rem] font-semibold uppercase tracking-[0.16em] text-muted"
          >
            Appearance
          </h3>
          <div className="mt-2 flex flex-col gap-3 rounded-2xl border border-line bg-surface-2/60 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="text-sm font-semibold">Reading theme</p>
              <p className="mt-0.5 text-[0.78rem] leading-relaxed text-muted">
                Applies instantly on every screen.
              </p>
            </div>
            <ThemeSwitcher />
          </div>
        </section>

        {/* News region ---------------------------------------------------- */}
        <section aria-labelledby="settings-region-heading" className="mt-5">
          <h3
            id="settings-region-heading"
            className="text-[0.75rem] font-semibold uppercase tracking-[0.16em] text-muted"
          >
            News region
          </h3>
          <div className="mt-2 rounded-2xl border border-line bg-surface-2 px-3 py-3">
            <label htmlFor="settings-region" className="text-sm font-semibold">
              Regional headlines &amp; sport
            </label>
            <p className="mt-0.5 text-[0.78rem] leading-relaxed text-muted">
              Detected from this phone&rsquo;s clock — never GPS or a server. Your phone
              suggests {REGION_LABELS[detectedRegion]}.
            </p>
            <select
              id="settings-region"
              data-testid="region-select"
              value={regionPreference}
              onChange={(event) =>
                handleRegionChange(event.target.value as RegionPreference)
              }
              className="mt-2 min-h-11 w-full rounded-xl border border-line bg-surface px-3 text-sm font-medium text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              {REGION_PREFERENCE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.value === "auto"
                    ? autoRegionLabel(detectedRegion)
                    : option.label}
                </option>
              ))}
            </select>
          </div>
        </section>

        {/* Content Filters ----------------------------------------------- */}
        <section
          aria-labelledby="settings-content-filters-heading"
          data-testid="settings-content-filters"
          className="mt-5"
        >
          <h3
            id="settings-content-filters-heading"
            className="text-[0.75rem] font-semibold uppercase tracking-[0.16em] text-muted"
          >
            Content Filters
          </h3>
          <div className="mt-2 rounded-2xl border border-line bg-surface-2 px-3 py-3">
            <div className="flex items-start gap-2">
              <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-surface text-accent">
                <Filter className="size-4" aria-hidden />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold">Blocked words</p>
                <p className="mt-0.5 text-[0.78rem] leading-relaxed text-muted">
                  Hide stories whose headline or summary mentions a word or phrase. Stored
                  on this device only — works offline.
                </p>
              </div>
            </div>

            <form onSubmit={handleAddBlockedWord} className="mt-3 flex items-center gap-2">
              <label htmlFor="settings-blocked-word" className="sr-only">
                Add a blocked word or phrase
              </label>
              <input
                id="settings-blocked-word"
                type="text"
                data-testid="blocked-word-input"
                value={blockedWordDraft}
                onChange={(event) => setBlockedWordDraft(event.target.value)}
                placeholder="Word or phrase"
                className="min-h-11 min-w-0 flex-1 rounded-xl border border-line bg-surface px-3 text-sm text-ink placeholder:text-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              />
              <button
                type="submit"
                data-testid="blocked-word-add"
                disabled={blockedWordDraft.trim().length === 0}
                className="inline-flex min-h-11 shrink-0 items-center rounded-full border border-ink bg-ink px-4 text-[0.75rem] font-semibold text-canvas transition-opacity hover:opacity-85 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                Add
              </button>
            </form>

            {contentFilters.blockedWords.length > 0 ? (
              <ul
                data-testid="blocked-words-list"
                className="mt-2 flex flex-wrap gap-2"
              >
                {contentFilters.blockedWords.map((word) => (
                  <li key={word}>
                    <button
                      type="button"
                      data-testid="blocked-word-chip"
                      data-word={word}
                      aria-label={`Remove ${word}`}
                      onClick={() => handleRemoveBlockedWord(word)}
                      className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-[0.78rem] font-semibold text-ink transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    >
                      <span>{word}</span>
                      <X className="size-3.5 text-muted" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p
                data-testid="blocked-words-empty"
                className="mt-2 text-[0.75rem] leading-relaxed text-muted"
              >
                No blocked words yet.
              </p>
            )}

            <p
              data-testid="filters-hidden-count"
              className="mt-2 text-[0.75rem] font-medium text-muted"
            >
              {hiddenByFilters === null
                ? "Checking this edition…"
                : hiddenByFilters === 0
                  ? "No stories hidden by your filters."
                  : `${hiddenByFilters} ${
                      hiddenByFilters === 1 ? "story" : "stories"
                    } hidden by your filters.`}
            </p>
          </div>

          <div className="mt-2 rounded-2xl border border-line bg-surface p-4">
            <p className="text-sm font-semibold">Muted sources</p>
            <p className="mt-0.5 text-[0.78rem] leading-relaxed text-muted">
              Stories from a muted publisher stay out of your reading list and Triage deck.
            </p>

            {contentFilters.mutedSources.length > 0 ? (
              <ul data-testid="muted-sources-list" className="mt-3 space-y-2">
                {contentFilters.mutedSources.map((key) => {
                  const label = mutedSourceLabel(key);
                  return (
                    <li
                      key={key}
                      data-testid="muted-source-row"
                      data-source={key}
                      className="flex items-center justify-between gap-3 rounded-xl border border-line bg-surface-2 px-3 py-1.5"
                    >
                      <span className="min-w-0 truncate text-[0.82rem] font-medium text-ink">
                        {label}
                      </span>
                      <button
                        type="button"
                        data-testid="unmute-source"
                        aria-label={`Unmute ${label}`}
                        onClick={() => handleUnmuteSource(key)}
                        className="inline-flex min-h-11 shrink-0 items-center rounded-full border border-line bg-surface px-3 text-[0.75rem] font-semibold text-ink transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                      >
                        Unmute
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p
                data-testid="muted-sources-empty"
                className="mt-3 text-[0.75rem] leading-relaxed text-muted"
              >
                No muted sources.
              </p>
            )}

            {unmutedEditionSources.length > 0 && (
              <div className="mt-3 border-t border-line pt-3">
                <p className="text-[0.75rem] font-semibold uppercase tracking-[0.12em] text-muted">
                  Sources in this edition
                </p>
                <ul data-testid="edition-sources-list" className="mt-2 space-y-2">
                  {unmutedEditionSources.map((source) => (
                    <li
                      key={source.key}
                      data-testid="edition-source-row"
                      className="flex items-center justify-between gap-3"
                    >
                      <span className="min-w-0 truncate text-[0.82rem] font-medium text-ink">
                        {source.label}
                      </span>
                      <button
                        type="button"
                        data-testid="mute-source"
                        aria-label={`Mute ${source.label}`}
                        onClick={() => handleMuteSource(source.label)}
                        className="inline-flex min-h-11 shrink-0 items-center rounded-full border border-line bg-surface px-3 text-[0.75rem] font-semibold text-muted transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                      >
                        Mute
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </section>

        {/* My Feeds ------------------------------------------------------- */}
        <section aria-labelledby="settings-my-feeds-heading" className="mt-5">
          <h3
            id="settings-my-feeds-heading"
            className="text-[0.75rem] font-semibold uppercase tracking-[0.16em] text-muted"
          >
            My Feeds
          </h3>
          <div className="mt-2 rounded-2xl border border-line bg-surface-2 px-3 py-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-start gap-2">
                <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-surface text-accent">
                  <Rss className="size-4" aria-hidden />
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-semibold">Your own feeds</p>
                  <p className="mt-0.5 text-[0.78rem] leading-relaxed text-muted">
                    Add RSS or Atom addresses, import OPML and export your list.
                  </p>
                </div>
              </div>
              <button
                type="button"
                data-testid="settings-my-feeds"
                onClick={() => setMyFeedsOpen(true)}
                className="inline-flex min-h-11 shrink-0 items-center rounded-full border border-ink bg-ink px-4 text-[0.75rem] font-semibold text-canvas transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                Manage
              </button>
            </div>
          </div>
        </section>

        {/* Privacy -------------------------------------------------------- */}
        <section aria-labelledby="settings-privacy-heading" className="mt-5">
          <h3
            id="settings-privacy-heading"
            className="text-[0.75rem] font-semibold uppercase tracking-[0.16em] text-muted"
          >
            Privacy
          </h3>
          <div className="mt-2 rounded-2xl border border-line bg-surface p-4">
            <div className="flex items-start gap-3">
              <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-surface-2 text-accent">
                <ShieldCheck className="size-4" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold">Anonymous analytics</p>
                <p className="mt-0.5 text-[0.78rem] leading-relaxed text-muted">
                  Only anonymous counts are shared, never tied to you. Opt out anytime.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={!optedOut}
                aria-label="Anonymous analytics"
                data-testid="analytics-optout"
                onClick={() => void toggleOptOut()}
                className="relative grid size-11 shrink-0 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <span
                  aria-hidden
                  className={`relative h-6 w-11 rounded-full transition-colors ${
                    optedOut ? "bg-line" : "bg-accent"
                  }`}
                >
                  <span
                    className={`absolute top-0.5 size-5 rounded-full bg-canvas transition-transform ${
                      optedOut ? "left-0.5" : "left-[1.375rem]"
                    }`}
                  />
                </span>
              </button>
            </div>

            <div className="mt-3 space-y-2 text-[0.78rem] leading-relaxed text-muted">
              <div data-testid="analytics-sent">
                <p className="font-semibold text-ink">Counted, never quoted</p>
                <p>
                  Topics downloaded, stories opened, minutes read, the websites they come from,
                  and your display settings. These are just basic counts.
                </p>
              </div>
              <div data-testid="analytics-never-sent">
                <p className="font-semibold text-ink">Never recorded</p>
                <p>
                  Story titles and quotes, your highlights and notes, search words, full
                  web addresses, or anything that identifies you or this device.
                </p>
              </div>
              <p>
                The counts are sent anonymously to help improve Preflight. Turn this off and
                nothing new is recorded at all.
              </p>
            </div>
          </div>
        </section>

        {/* Storage -------------------------------------------------------- */}
        <section aria-labelledby="settings-storage-heading" className="mt-5">
          <h3
            id="settings-storage-heading"
            className="text-[0.75rem] font-semibold uppercase tracking-[0.16em] text-muted"
          >
            Storage
          </h3>

          <div
            className="mt-2 rounded-2xl border border-line bg-surface-2 px-3 py-3"
            data-testid="storage-meter"
          >
            <div className="flex items-baseline justify-between gap-3">
              <p className="flex items-center gap-1.5 text-[0.75rem] font-semibold uppercase tracking-[0.14em] text-muted">
                <HardDrive className="size-3.5" aria-hidden />
                Offline storage
              </p>
              <p
                data-testid="storage-meter-value"
                data-loading={usedBytes === null ? "true" : "false"}
                className="text-[0.75rem] font-medium tabular-nums text-muted"
              >
                {usedBytes === null
                  ? "Checking this device…"
                  : `${formatBytes(usedBytes)} of ${formatBytes(MAX_PACK_BYTES)}`}
              </p>
            </div>
            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-surface" aria-hidden>
              <div
                className="h-full rounded-full bg-ink/60 transition-[width] duration-300"
                style={{
                  width: `${Math.min(
                    100,
                    Math.round(((usedBytes ?? 0) / MAX_PACK_BYTES) * 100)
                  )}%`,
                }}
              />
            </div>
          </div>

          <div className="mt-2 rounded-2xl border border-line bg-surface p-4">
            <p className="text-sm font-semibold">Remove downloaded stories</p>
            <p className="mt-0.5 text-[0.78rem] leading-relaxed text-muted">
              Keeps your bookmarks and highlights.
            </p>

            {confirmingClear ? (
              <span className="mt-3 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  data-testid="clear-edition"
                  onClick={() => void handleClearEdition()}
                  disabled={clearing || packing}
                  className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-accent bg-accent px-4 text-[0.78rem] font-semibold text-accent-ink transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  {clearing ? (
                    <Loader2 className="size-3.5 animate-spin" aria-hidden />
                  ) : (
                    <Trash2 className="size-3.5" aria-hidden />
                  )}
                  {clearing ? "Clearing…" : "Confirm clear?"}
                </button>
                <button
                  type="button"
                  data-testid="clear-edition-cancel"
                  onClick={disarmClear}
                  className="inline-flex min-h-11 min-w-11 items-center justify-center text-[0.78rem] font-semibold text-muted underline decoration-line underline-offset-4 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  Cancel
                </button>
              </span>
            ) : (
              <button
                type="button"
                data-testid="clear-edition"
                onClick={armClear}
                disabled={clearing || packing}
                className="mt-3 inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-surface px-4 text-[0.78rem] font-semibold text-muted transition-colors hover:bg-surface-2 hover:text-ink disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <Trash2 className="size-3.5" aria-hidden />
                Remove downloaded stories
              </button>
            )}

            {clearMessage && (
              <p
                role="status"
                aria-live="polite"
                data-testid="clear-edition-status"
                className="mt-2 text-[0.78rem] leading-relaxed text-accent"
              >
                {clearMessage}
              </p>
            )}
          </div>

          <div className="mt-2 rounded-2xl border border-dashed border-line bg-surface p-4">
            <p className="text-sm font-semibold">Erase everything</p>
            <p className="mt-0.5 text-[0.78rem] leading-relaxed text-muted">
              Removes the downloaded stories, bookmarks, highlights, saved links and reading
              stats from this phone. Your privacy choice is kept.
            </p>

            {confirmingReset ? (
              <span className="mt-3 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  data-testid="reset-all"
                  onClick={() => void handleResetAll()}
                  disabled={resetting || packing}
                  className="inline-flex min-h-11 items-center rounded-full border border-accent bg-accent px-4 text-[0.78rem] font-semibold text-accent-ink transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  Confirm reset?
                </button>
                <button
                  type="button"
                  data-testid="reset-all-cancel"
                  onClick={disarmReset}
                  className="inline-flex min-h-11 min-w-11 items-center justify-center text-[0.78rem] font-semibold text-muted underline decoration-line underline-offset-4 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  Cancel
                </button>
              </span>
            ) : (
              <button
                type="button"
                data-testid="reset-all"
                onClick={armReset}
                disabled={resetting || packing}
                className="mt-3 inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-surface px-4 text-[0.78rem] font-semibold text-muted transition-colors hover:bg-surface-2 hover:text-ink disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <Trash2 className="size-3.5" aria-hidden />
                Erase everything
              </button>
            )}

            {resetMessage && (
              <p
                role="status"
                aria-live="polite"
                data-testid="reset-all-status"
                className="mt-2 text-[0.78rem] leading-relaxed text-accent"
              >
                {resetMessage}
              </p>
            )}
          </div>
        </section>

        {/* Test offline mode --------------------------------------------- */}
        <section aria-labelledby="settings-diagnostics-heading" className="mt-5">
          <h3
            id="settings-diagnostics-heading"
            className="text-[0.75rem] font-semibold uppercase tracking-[0.16em] text-muted"
          >
            Test offline mode
          </h3>
          <div className="mt-2" data-testid="settings-diagnostics">
            <ToggleRow
              checked={simulatedOffline}
              label="Preview offline mode"
              title="Preview offline mode"
              description="Try airplane mode inside this app without turning off your Wi-Fi."
              rowTestId="simulate-offline-row"
              testId="simulate-offline"
              className="rounded-2xl border border-dashed border-line bg-surface"
              onChange={handleSimulateOffline}
            />
          </div>
        </section>

        {/* About --------------------------------------------------------- */}
        <section aria-labelledby="settings-about-heading" className="mt-5">
          <h3
            id="settings-about-heading"
            className="text-[0.75rem] font-semibold uppercase tracking-[0.16em] text-muted"
          >
            About
          </h3>
          <div className="mt-2 rounded-2xl border border-line bg-surface p-4">
            <p className="flex items-start gap-2 text-sm font-semibold">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />
              100% free, ad-free, and fully offline
            </p>
            <p data-testid="settings-about-copy" className="mt-2 text-[0.82rem] leading-relaxed text-muted">
              Preflight saves stories to your browser on Wi-Fi, then works without
              internet — no account, no ads, nothing to buy.
            </p>

            {installMode && (
              <div
                data-testid="settings-install"
                data-install-mode={installMode}
                className="mt-3 rounded-xl border border-line bg-surface-2 px-3 py-3"
              >
                <p className="text-sm font-semibold">Install on this phone</p>
                {installMode === "prompt" ? (
                  <button
                    type="button"
                    data-testid="settings-install-app"
                    onClick={() => void handleInstall()}
                    className="mt-2 inline-flex min-h-11 items-center gap-1.5 rounded-full border border-accent bg-accent px-4 text-[0.78rem] font-semibold text-accent-ink transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  >
                    <Download className="size-3.5" aria-hidden />
                    Install Preflight
                  </button>
                ) : (
                  <p className="mt-1 text-[0.78rem] leading-relaxed text-muted">
                    {installMode === "ios" ? (
                      <>
                        Tap <Share className="inline size-3.5 -translate-y-px" aria-hidden />{" "}
                        <span className="font-semibold text-ink">Share</span>, then{" "}
                        <span className="font-semibold text-ink">Add to Home Screen</span>.
                      </>
                    ) : (
                      <>
                        Tap{" "}
                        <MoreVertical className="inline size-3.5 -translate-y-px" aria-hidden />, then{" "}
                        <span className="font-semibold text-ink">Add app to Home screen</span>.
                      </>
                    )}
                  </p>
                )}
              </div>
            )}

            <p className="mt-3 border-t border-line pt-2 text-[0.78rem] leading-relaxed text-muted">
              Made with love by{" "}
              <a
                href="https://www.reddit.com/u/darelphilip"
                target="_blank"
                rel="noopener noreferrer"
                className={CREDIT_LINK_CLASS}
              >
                u/darelphilip
              </a>
              {/* Issue — one inline "· Contact me" so the credit line answers a
                  reader who wants to write back. The `nowrap` span keeps the
                  separator glued to the link, so a narrow phone wraps between
                  the two addresses instead of starting a line with "·". */}
              <span className="whitespace-nowrap">
                <span aria-hidden> · </span>
                <a
                  href={CONTACT_HREF}
                  data-testid="settings-contact"
                  onClick={() =>
                    void trackEvent("contact_link_tapped", { surface: "settings" })
                  }
                  className={CREDIT_LINK_CLASS}
                >
                  Contact me
                </a>
              </span>
            </p>

            {/* The one optional support control, directly below the credit. */}
            <SupportCoffeeLink surface="settings" className="mt-3" />
          </div>
        </section>
      </div>

      <MyFeedsModal
        open={myFeedsOpen}
        onOpen={() => setMyFeedsOpen(true)}
        onClose={() => setMyFeedsOpen(false)}
      />
    </div>
  );
}

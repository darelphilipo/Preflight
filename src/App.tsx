import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  Bookmark,
  BookOpen,
  CheckCircle2,
  PlaneTakeoff,
  Settings,
  WifiOff,
  type LucideIcon,
} from "lucide-react";
import { ThemeCycler } from "./components/ThemeSwitcher";
import SettingsModal from "./components/SettingsModal";
import { PhotoBackfillAnnouncer, PhotoBackfillRing, ReadyToastText } from "./components/PhotoBackfillLine";
import PreflightSetup from "./components/PreflightSetup";
import EditionHome, { resetEditionScroll } from "./components/EditionHome";
import SavedLibrary from "./components/SavedLibrary";
import { useOnlineStatus } from "./lib/useOnlineStatus";
import { useOverlayHistory } from "./lib/useOverlayHistory";
import { flushAnalytics, isAnalyticsOptOut, isStandalone, trackEvent } from "./lib/analytics";
import { emitSessionExit, screenBucketFromRoute } from "./lib/screenBucket";
import { trackPwaInstalledOnce } from "./lib/installTracking";
import { readStoredTheme } from "./lib/theme";
import { leaveSharedPath, sharedStoryIdFromPath } from "./lib/sharedStory";
import { startPhotoBackfill } from "./lib/photoBackfill";
import { clearReadyToast, readReadyToast, subscribeReadyToast } from "./lib/readyToast";
import { interruptedStory, type ReaderTab } from "./lib/readingPosition";
import {
  articleIdFromHash,
  baseHash,
  clearStaleOverlayState,
  normaliseRouteHash,
  overlayKeysFromHash,
  pushTab,
  resolveTab,
  syncTabEntry,
  TAB_HASH,
  type TabId,
} from "./lib/historyRouting";

type BootArticle = {
  id: string;
  tab: ReaderTab;
  /** The reader's own history entry, still in place after a reload. */
  adopt: { id: string; depth: number } | null;
};

/**
 * The story to open at boot: a `#article/<id>` link, or the one that was open
 * when the page was reloaded or the phone closed the app. It has to wait for
 * IndexedDB, so it is read once here while the app tidies the address.
 */
function readBootArticle(): BootArticle | null {
  const { hash } = window.location;
  const state = (window.history.state ?? {}) as Record<string, unknown>;
  const id = articleIdFromHash(hash);

  if (id) {
    if (typeof state.preflightReader !== "string") return { id, tab: "edition", adopt: null };
    // Overlays above the story had entries of their own; they are on the way back.
    const depth =
      (typeof state.preflightReaderDepth === "number" ? state.preflightReaderDepth : 1) +
      overlayKeysFromHash(hash).length;
    return {
      id,
      tab: resolveTab() === "saved" ? "saved" : "edition",
      adopt: window.history.length > depth ? { id, depth } : null,
    };
  }

  // Opened from the home screen, a bookmark or the plain address, or reloaded
  // while the Triage deck had a story open.
  const plain = !hash || baseHash(hash) === TAB_HASH.preflight;
  const inTriage = overlayKeysFromHash(hash).includes("preflightTriageReader");
  if (!inTriage && (!plain || sharedStoryIdFromPath(window.location.pathname, import.meta.env.BASE_URL))) {
    return null;
  }
  const story = interruptedStory();
  return story && { ...story, adopt: null };
}

/**
 * A friend's `/s/<id>/` link opens on Preflight. A reload after moving to
 * another tab keeps that tab instead of reopening the story.
 */
function readBootSharedStoryId(): string | null {
  if (window.location.hash && resolveTab() !== "preflight") return null;
  return sharedStoryIdFromPath(window.location.pathname, import.meta.env.BASE_URL);
}

const TABS: { id: TabId; label: string; icon: LucideIcon }[] = [
  { id: "preflight", label: "Preflight", icon: PlaneTakeoff },
  { id: "edition", label: "Read", icon: BookOpen },
  { id: "saved", label: "Saved", icon: Bookmark },
];

/**
 * T14c — one document title per route.
 *
 * The static `<title>` in `index.html` describes the app, but a browser history
 * entry (and a screen reader's arrival announcement) is far more useful when it
 * names the screen the traveller is actually on. The boarding card keeps the
 * shipped title verbatim, because search engines run the app and index
 * this value, not the one in the HTML.
 */
const TAB_TITLES: Record<TabId, string> = {
  preflight: "Preflight — Free Offline, Ad-Free Reading App (No Login)",
  edition: "Reading — Preflight",
  saved: "Saved — Preflight",
};

export default function App() {
  // Issue fix: the tab lives in the URL (`#preflight` / `#read` / `#saved`),
  // so browser/Android Back moves between tabs instead of leaving the site.
  const [boot] = useState(readBootArticle);
  const [activeTab, setActiveTab] = useState<TabId>(() =>
    boot ? boot.tab : resolveTab()
  );
  const [sharedStoryId, setSharedStoryId] = useState<string | null>(readBootSharedStoryId);
  // One-shot, like the deep link: a tab remount never reopens the story.
  const resolveSharedStory = useCallback(() => setSharedStoryId(null), []);
  // Held only until EditionHome has hydrated the cached article (or proven it
  // is not on this device), so a tab remount never reopens a stale deep link.
  const [deepLinkArticleId, setDeepLinkArticleId] = useState<string | null>(
    boot?.id ?? null
  );
  const isOnline = useOnlineStatus();
  const bootTracked = useRef(false);
  // T18a: one sheet for appearance and "what is this app?", opened from the
  // header. It owns one history entry (via `useOverlayHistory`) so Escape, the
  // X and Android Back all close it without leaving the site.
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Issue — the one-shot confirmation line carried over from a finished
  // download on the boarding card. It clears itself after a few seconds.
  const readyToast = useSyncExternalStore(subscribeReadyToast, readReadyToast, readReadyToast);
  // On a phone the header is see-through over the home page's cover photo, and
  // turns solid as soon as anything scrolls under it.
  const [atTop, setAtTop] = useState(() => window.scrollY < 8);
  useEffect(() => {
    const sync = () => setAtTop(window.scrollY < 8);
    window.addEventListener("scroll", sync, { passive: true });
    return () => window.removeEventListener("scroll", sync);
  }, []);
  const activeTabRef = useRef(activeTab);
  activeTabRef.current = activeTab;

  const openSettings = useCallback(() => {
    setSettingsOpen(true);
    // Only the fact that the sheet opened — never which tab or what it showed.
    void trackEvent("settings_opened");
  }, []);

  const closeSettings = useCallback(() => setSettingsOpen(false), []);

  useOverlayHistory({
    open: settingsOpen,
    stateKey: "preflightSettings",
    onOpen: () => setSettingsOpen(true),
    onClose: closeSettings,
  });

  // The entry we booted on has to know which tab it is, or a later Back press
  // would land on it with nothing to resolve. This normalises in place (no extra
  // entry) and preserves `#read/search` if the page was reloaded there, while a
  // legacy `#edition/search` alias is rewritten to it. A cold `#article/<id>`
  // link is rewritten to `#read`: the story id has already been captured above,
  // and the cover becomes the entry Back returns to once the reader opens the
  // shared story.
  useEffect(() => {
    syncTabEntry(activeTabRef.current);
    // Issue fix: a reload while an overlay was open leaves its key in
    // `history.state`, which would make the next Back press look like a
    // navigation *into* that overlay. The reader's own hook cleans its key too;
    // doing it once here covers the viewer, the highlight sheet and Wind Down.
    clearStaleOverlayState();
  }, []);

  // The deep link is a one-shot intent. A missing story simply leaves the
  // traveller on the cover (the hash is already `#read`), never on an error.
  const resolveDeepLink = useCallback(() => {
    setDeepLinkArticleId(null);
  }, []);

  // A real Back/Forward press re-reads the tab from the route the browser landed
  // on. Issue fix: `hashchange` is listened to as well, because the active tab is
  // derived from the URL (hash first, then `history.state`) — a Back press that
  // only changes the fragment must never leave the old tab highlighted. Reader
  // (`#article/<id>`) and overlay entries carry the tab in their state, so
  // landing on either keeps the underlying tab intact.
  useEffect(() => {
    const syncFromRoute = () => {
      // Typing or sharing a legacy `#edition*` hash still opens the right
      // screen; rewrite the address to `#read*` without adding a Back stop.
      normaliseRouteHash();
      setActiveTab(resolveTab());
    };

    window.addEventListener("popstate", syncFromRoute);
    window.addEventListener("hashchange", syncFromRoute);
    return () => {
      window.removeEventListener("popstate", syncFromRoute);
      window.removeEventListener("hashchange", syncFromRoute);
    };
  }, []);

  // Issue fix: a top-level tab change starts at the top of the screen. The
  // Edition deliberately keeps its own reading position (restored by its layout
  // effect), so only the other tabs are reset here.
  useEffect(() => {
    if (activeTab !== "preflight") {
      leaveSharedPath();
      setSharedStoryId(null);
    }
    if (activeTab === "edition") return;
    clearReadyToast();
    window.scrollTo(0, 0);
  }, [activeTab]);

  // T14c — the document title follows the route, so a history entry (and the
  // arrival announcement a screen reader makes) names the screen it opens.
  useEffect(() => {
    document.title = TAB_TITLES[activeTab];
  }, [activeTab]);

  /**
   * Switch tabs by pushing an entry, so Back returns to the previous tab
   * (Edition → Preflight) rather than exiting.
   */
  const selectTab = useCallback((tab: TabId) => {
    if (activeTabRef.current === tab) return;

    pushTab(tab);
    setActiveTab(tab);
    // Only the tab id — never page content, a story title or a URL.
    void trackEvent("tab_selected", { tab });
  }, []);

  // T3b: the boarding card hands a packed edition straight to Mode 2. Issue fix:
  // that handoff always starts at the top of the magazine — returning to a
  // scroll position saved from an earlier visit would hide the cover the
  // traveller just asked to open.
  const openMagazine = useCallback(() => {
    resetEditionScroll();
    selectTab("edition");
  }, [selectTab]);

  // T8b-c: the End of Edition colophon hands a finished flight to its passages.
  const openSaved = useCallback(() => selectTab("saved"), [selectTab]);

  // T2b: one anonymous `app_opened` per launch, queued locally first. A ref guard
  // keeps React StrictMode's double-mount from double-counting in dev.
  useEffect(() => {
    if (!bootTracked.current) {
      bootTracked.current = true;
      const standalone = isStandalone();
      void trackEvent("app_opened", {
        theme: readStoredTheme(),
        standalone,
      });
      // Issue — iOS Safari and Android Firefox only reveal an install on the
      // next home-screen launch. Chromium's `appinstalled` already claimed the
      // flag (see `installPrompt.ts`), so this can never double-count.
      if (standalone) void trackPwaInstalledOnce("homescreen_launch");
    }

    // Flushing is a no-op unless a collector URL is configured, and never runs
    // with the radios off.
    void flushAnalytics();

    const flushWhenOnline = () => {
      void flushAnalytics();
    };

    window.addEventListener("online", flushWhenOnline);
    return () => window.removeEventListener("online", flushWhenOnline);
  }, []);

  // Photos a download left for later are saved for as long as the app is open.
  useEffect(() => startPhotoBackfill(), []);

  // Aggregate drop-off: when the app is backgrounded or closed, record only
  // *which high-level screen* was on view, then flush the batch cleanly. The
  // screen is a fixed bucket (`src/lib/screenBucket.ts`) derived from the route
  // and tab — never the URL, a story id or a search query.
  useEffect(() => {
    const trackSessionExit = () => {
      if (document.visibilityState !== "hidden") return;

      const screen = screenBucketFromRoute(window.location.hash, resolveTab());
      void emitSessionExit(screen, {
        isOptOut: isAnalyticsOptOut,
        track: trackEvent,
        flush: flushAnalytics,
      });
    };

    document.addEventListener("visibilitychange", trackSessionExit);
    return () => document.removeEventListener("visibilitychange", trackSessionExit);
  }, []);

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <a
        href="#main"
        onClick={(event) => {
          // A fragment jump would add a stray history entry that Back has to
          // walk through. Move focus directly instead; the href stays for no-JS.
          const main = document.getElementById("main");
          if (!main) return;
          event.preventDefault();
          main.focus();
          main.scrollIntoView();
        }}
        className="sr-only focus:not-sr-only focus:absolute focus:top-3 focus:left-3 focus:z-50 focus:rounded-full focus:bg-ink focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-canvas"
      >
        Skip to content
      </a>

      {/* Issue #47 — the masthead is opaque. A translucent `bg-canvas/85` let
          headlines scroll visibly through the header on a phone. */}
      <header
        data-testid="app-header"
        data-over-cover={activeTab === "preflight" && isOnline && atTop}
        className="app-header sticky top-0 z-30 border-b border-line bg-canvas transition-colors duration-200"
      >
        <div className="mx-auto flex w-full max-w-2xl items-center gap-3 px-5 pt-[calc(env(safe-area-inset-top,0px)+0.85rem)] pb-3 max-[380px]:gap-2 md:px-8 lg:max-w-6xl">
          {/* The masthead brand is a real control: one tap always returns to
              Preflight, from any tab, with a 44px target and a visible focus
              ring. It pushes a tab entry like the bottom nav, so Back still
              returns to where the traveller was. */}
          <button
            type="button"
            data-testid="header-brand"
            aria-label="Go to Pre-flight home"
            title="Go to Pre-flight home"
            onClick={() => selectTab("preflight")}
            className="flex min-h-11 min-w-0 items-center gap-2.5 rounded-xl text-left transition-opacity hover:opacity-80 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent max-[380px]:gap-2"
          >
            <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-ink text-canvas">
              <PlaneTakeoff className="size-4 -rotate-12" strokeWidth={2} aria-hidden />
            </span>
            <span className="min-w-0">
              <span className="block font-serif text-[1.05rem] leading-none font-semibold tracking-tight">
                Preflight
              </span>
              {/* Issue #23 — at 375px the 0.2em tracking pushed this line into
                  the `truncate` ellipsis. Tighter tracking and gaps below 380px
                  keep the full "Offline reading" subtitle on one line. */}
              <span
                data-testid="header-subtitle"
                className="mt-1 block truncate text-[0.75rem] uppercase tracking-[0.2em] text-muted max-[380px]:tracking-[0.1em]"
              >
                Offline reading
              </span>
            </span>
          </button>
          <div className="ml-auto flex items-center gap-2">
            {/* T18b: one 44px cycler, not a three-button strip — the header
                keeps its air on a 390px phone. */}
            <ThemeCycler />
            <button
              type="button"
              data-testid="open-settings"
              aria-label="Settings & About"
              title="Settings & About"
              onClick={openSettings}
              className="grid size-11 place-items-center rounded-full border border-line bg-surface text-muted transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <Settings className="size-4" strokeWidth={2} aria-hidden />
            </button>
          </div>
        </div>

        {!isOnline && (
          <div
            role="status"
            data-testid="offline-banner"
            className="border-t border-line bg-surface-2/70 px-5 py-1.5 text-[0.75rem] font-medium text-muted md:px-8"
          >
            <span className="mx-auto flex w-full max-w-2xl items-center gap-2 lg:max-w-6xl lg:px-8">
              <WifiOff className="size-3.5 shrink-0 text-accent" aria-hidden />
              Airplane mode — everything here is served from this device.
            </span>
          </div>
        )}
      </header>

      {/* Issue #85 — the bottom pad only has to clear the fixed tab bar (plus the
          phone's home-indicator inset). The old flat `pb-40` left 160px of empty
          page below the Edition footer; the app column no longer stretches the
          main area either, so a short page never adds flex slack under it. */}
      <main
        id="main"
        tabIndex={-1}
        className="mx-auto w-full max-w-2xl px-5 pt-4 pb-[calc(env(safe-area-inset-bottom,0px)+5.25rem)] md:px-8 md:pt-8 lg:max-w-6xl lg:pb-12"
      >
        {activeTab === "preflight" ? (
          <PreflightSetup
            onOpenMagazine={openMagazine}
            sharedStoryId={sharedStoryId}
            onSharedStoryResolved={resolveSharedStory}
          />
        ) : activeTab === "edition" ? (
          <EditionHome
            onOpenSaved={openSaved}
            onOpenSettings={openSettings}
            initialArticleId={deepLinkArticleId}
            adoptEntry={deepLinkArticleId ? boot?.adopt : null}
            onInitialArticleResolved={resolveDeepLink}
          />
        ) : (
          <SavedLibrary
            initialArticleId={deepLinkArticleId}
            adoptEntry={deepLinkArticleId ? boot?.adopt : null}
            onInitialArticleResolved={resolveDeepLink}
          />
        )}
      </main>

      <nav
        aria-label="Primary"
        className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-canvas lg:top-0 lg:bottom-auto lg:mx-auto lg:w-fit lg:border-t-0"
      >
        <div className="mx-auto flex w-full max-w-2xl items-stretch gap-1 px-3 pt-1.5 pb-[calc(env(safe-area-inset-bottom,0px)+0.4rem)] max-[380px]:px-2 lg:w-auto lg:py-[0.8rem]">
          {TABS.map(({ id, label, icon: Icon }) => {
            const isActive = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => selectTab(id)}
                aria-current={isActive ? "page" : undefined}
                className={`flex min-h-11 flex-1 flex-col items-center justify-center gap-1 rounded-2xl px-2 py-2 transition-colors max-[380px]:px-1 lg:flex-row lg:gap-2 lg:rounded-full lg:px-5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                  isActive
                    ? "bg-accent-solid/10 text-accent-solid"
                    : "text-muted hover:bg-surface-2 hover:text-ink"
                }`}
              >
                <span className="relative">
                  <Icon className="size-5" strokeWidth={isActive ? 2.3 : 1.9} aria-hidden />
                  {id === "edition" && <PhotoBackfillRing />}
                </span>
                {/* Issue #23 — `PRE-FLIGHT` used to break at its hyphen on a
                    375px iPhone, leaving the active pill one line taller than
                    its neighbours. Every label is now a single unbroken line. */}
                <span
                  data-testid={`nav-label-${id}`}
                  className="text-[0.75rem] font-semibold uppercase tracking-[0.12em] whitespace-nowrap max-[380px]:tracking-[0.08em]"
                >
                  {label}
                </span>
              </button>
            );
          })}
        </div>
      </nav>

      {activeTab === "edition" && readyToast && (
        <div
          role="status"
          aria-live="polite"
          data-testid="ready-toast"
          className="pointer-events-none fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom,0px)+5.25rem)] z-20 flex justify-center px-5 lg:bottom-6"
        >
          <p className="flex items-center gap-2 rounded-2xl bg-ink px-4 py-2 text-[0.8rem] font-semibold text-canvas shadow-[0_14px_34px_-14px_rgba(0,0,0,0.6)]">
            <CheckCircle2 className="size-4 shrink-0" aria-hidden />
            <ReadyToastText toast={readyToast} />
          </p>
        </div>
      )}

      <PhotoBackfillAnnouncer />

      {settingsOpen && <SettingsModal onClose={closeSettings} />}
    </div>
  );
}

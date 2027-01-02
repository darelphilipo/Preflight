import { isCalmStory } from "../../scripts/calm-cover.mjs";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Clock3,
  Download,
  Loader2,
  PlaneTakeoff,
  Rss,
  ShieldCheck,
  WifiOff,
} from "lucide-react";
import {
  db,
  getPreferences,
  setPreference,
  type FlightMinutes,
  type ImageMode,
  type MyFeedsMode,
  type Preferences,
} from "../db/preflightDb";
import { trackEvent } from "../lib/analytics";
import { formatBytes } from "../lib/format";
import { readCustomFeeds, resolveRssProxyUrl, useCustomFeeds } from "../lib/customFeeds";
import { MY_FEEDS_TOPIC_ID, MY_FEEDS_TOPIC_NAME } from "../lib/customFeedFetcher";
import { useCustomFeedsEstimate } from "../lib/customFeedStats";
import { subscribeStorageCleared } from "../lib/localData";
import {
  FLIGHT_BUFFER,
  clearCatalogMemoryCache,
  estimatePack,
  fetchCatalogIndex,
  fetchTopicPayload,
  getCachedCatalogIndex,
  isPackCancelled,
  type CatalogIndex,
  type CatalogSample,
  type EstimateTopic,
  type PackProgress,
  type TopicPayload,
} from "../lib/flightPacker";
import {
  getPackRun,
  startPackRun,
  subscribePackProgress,
  type PackRun,
} from "../lib/packRun";
import { useOverlayHistory } from "../lib/useOverlayHistory";
import {
  PREVIEW_STORY_COUNT,
  PREVIEW_TOPIC_LIMIT,
  catalogSamples,
  pickTopicSamples,
  previewStoryOf,
  samplesFromPayloads,
} from "../lib/preview";
import { useSharedStory } from "../lib/useSharedStory";
import { useOnlineStatus, useSimulatedOffline } from "../lib/useOnlineStatus";
import { overlayKeysFromHash, resolveTab } from "../lib/historyRouting";
import { recheckPhotoBackfill } from "../lib/photoBackfill";
import { LONG_READY_TOAST_MS, READY_TOAST_MS, announceReadyToast } from "../lib/readyToast";
import { effectiveRegion, type Region, readRegionPreference, subscribeRegionChange } from "../lib/region";
import {
  DEFAULT_SELECTED_TOPIC_IDS,
  PRIMARY_TOPIC_IDS,
  remapTopicSelection,
  shortTopicName,
} from "../lib/topics";
import SharedStoryNotice from "./SharedStoryNotice";
import ArticleReader from "./ArticleReader";
import GuideLinks from "./GuideLinks";
import IosInstallTip from "./IosInstallTip";
import MyFeedsModal from "./MyFeedsModal";
import { getEditionView } from "../lib/edition";
import HomeCover from "./HomeCover";
import { useSavedCover } from "../lib/savedCover";
import SamplePreview from "./SamplePreview";
import {
  markStoryOpened,
  markTryStoryShown,
  NEW_VISIT_AFTER_MS,
  startNewVisit,
  tryStoryFor,
} from "../lib/tryStory";
import ToggleRow from "./ToggleRow";

/**
 * T3a — Mode 1: the calm boarding card.
 *
 * Three taps is the whole interaction: pick a topic pill, pick a flight length,
 * press Pack for flight. Everything else (image-lite, the storage meter, the
 * verified "Flight ready" panel) is feedback, not configuration.
 *
 * The card owns the *explicit* pack inputs so a tap is never lost to a stale
 * preference read; each change is mirrored into Dexie so the next visit starts
 * where this one ended.
 */

const FLIGHT_LENGTHS: { minutes: FlightMinutes; label: string; title: string }[] = [
  { minutes: 60, label: "1h", title: "1 hour — a short hop" },
  { minutes: 180, label: "3h", title: "3 hours — a cross-country flight" },
  { minutes: 360, label: "6h+", title: "6+ hours — a long haul" },
];

/**
 * T15a — the Flight Mood presets were retired.
 *
 * Real-device testing showed the three mood pills competed with the topic
 * chips for the same decision ("do I pick a mood or a topic?"), so the card
 * now offers exactly one path: Topics → Reading time → Pack for flight.
 * The `vibe_selected` analytics event is gone with them; the catalog-slug
 * preset idea lives on in `ADR-026` only as history.
 */

const FEATURES = [
  {
    icon: Clock3,
    title: "Flight-length reading",
    copy: "Pick 1, 3, or 6+ hours of reading to match your flight.",
  },
  {
    icon: ShieldCheck,
    title: "Light on phone storage",
    copy: "Stays small so it never clogs up your phone.",
  },
];

/**
 * T17 — the first visit is one thumb, not a settings wall.
 *
 * The six primary topics are enough to state what the app offers; everything
 * after them lives behind one `+ N more` chip so a phone at 390x844 can show
 * hero → topics → flight length → Pack for flight without scrolling. Any topic
 * already selected outside the first six stays visible, so a saved choice can
 * never hide behind the toggle.
 */
const COMPACT_TOPIC_COUNT = 6;

/**
 * The curated first screen lives in `src/lib/topics.ts` so the feed builder,
 * the client and the unit gate all speak one topic lineup.
 */
export { DEFAULT_SELECTED_TOPIC_IDS };

function primaryTopicList<T extends { id: string; name: string }>(
  topics: T[],
  limit: number = COMPACT_TOPIC_COUNT
): T[] {
  const curated = PRIMARY_TOPIC_IDS.map((id) =>
    topics.find((topic) => topic.id === id)
  ).filter((topic): topic is T => Boolean(topic));
  const rest = topics.filter((topic) => !curated.includes(topic));

  return [...curated, ...rest].slice(0, limit);
}

/** The saved lineup, or the defaults unless "just My Feeds" was a real choice. */
function restoreTopicSelection(
  topics: CatalogIndex["topics"],
  prefs: Pick<Preferences, "selectedTopics" | "myFeedsMode">
): string[] {
  const saved = remapTopicSelection(prefs.selectedTopics).filter((id) =>
    topics.some((topic) => topic.id === id)
  );
  if (saved.length > 0) return saved;
  if (prefs.myFeedsMode === "only" && hasActiveFeeds()) return [];
  return defaultTopicSelection(topics);
}

function hasActiveFeeds(): boolean {
  return (
    resolveRssProxyUrl() !== null && readCustomFeeds().some((feed) => feed.enabled)
  );
}

/**
 * The topic ids a brand-new traveller starts with.
 *
 * A tiny catalog (six chapters or fewer — an offline preview or a minimal build)
 * has nothing worth folding, so it starts fully selected rather than packing a
 * single chapter. A full magazine-shaped catalog starts on the four defaults,
 * then falls back to the curated primary six if none of them shipped.
 */
function defaultTopicSelection<T extends { id: string; name: string }>(topics: T[]): string[] {
  if (topics.length <= COMPACT_TOPIC_COUNT) return topics.map((topic) => topic.id);

  const preferred = DEFAULT_SELECTED_TOPIC_IDS.filter((id) =>
    topics.some((topic) => topic.id === id)
  );
  if (preferred.length > 0) return [...preferred];

  return primaryTopicList(topics).map((topic) => topic.id);
}

type PackState = "idle" | "packing" | "done" | "error";

/** T5e: what the primary CTA needs to know about the edition on the device. */
type PackedEdition = {
  articleCount: number;
  totalBytes: number;
  status: "ready" | "partial";
  /** Remembered so the restored ready card keeps the exact missing count. */
  missingImages?: number;
};

/**
 * Issue — the last fully hydrated boarding card, held for this page session.
 *
 * `App` unmounts the card when the traveller visits `#read`, so returning to
 * `PREFLIGHT` used to re-run the whole catalog read and flash "Reading the
 * catalog…" / "Loading topics…" over a card that already knew the answer. The
 * snapshot makes the first paint synchronous; the mount effect still refreshes
 * quietly behind it. A storage clear retires it.
 */
type BoardingSnapshot = {
  catalog: CatalogIndex;
  selectedTopics: string[];
  myFeedsOn: boolean;
  flightMinutes: FlightMinutes;
  imageMode: ImageMode;
  packed: PackedEdition | null;
  /** Issue — auto-open returns to the card with the handoff nudge still owed. */
  revealReady?: boolean;
  /** Keep the in-session floating handoff available after an auto-open return. */
  dockArmed?: boolean;
};

let boardingSnapshot: BoardingSnapshot | null = null;

type PreflightSetupProps = {
  /** T3b: hand the packed edition to Mode 2 (the Edition tab). */
  onOpenMagazine?: () => void;
  /** The story in a friend's `/s/<id>/` link, until it has been resolved. */
  sharedStoryId?: string | null;
  onSharedStoryResolved?: () => void;
};

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

function topicPillClass(active: boolean): string {
  return `inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-[0.85rem] font-semibold transition-colors max-[380px]:px-2.5 max-[380px]:text-[0.8rem] max-[340px]:px-1.5 lg:px-4 lg:text-[0.95rem] ${
    active
      ? "border-ink bg-ink text-canvas"
      : "border-line bg-surface text-muted hover:bg-surface-2 hover:text-ink"
  }`;
}

/** The full names behind the short `+5 more` chip, for screen readers. */
function topicsToggleName(hidden: { id: string; name: string }[]): string {
  return `Show ${hidden.length} more ${plural(hidden.length, "topic", "topics")}: ${hidden
    .map(shortTopicName)
    .join(", ")}`;
}

/** A short human sentence for the live pack status region. */
function progressMessage(progress: PackProgress): string {
  switch (progress.phase) {
    case "catalog":
      return "Checking the catalog…";
    case "topics":
      return progress.topicsTotal > 0
        ? `Downloading topics — ${progress.topicsDone}/${progress.topicsTotal}`
        : "Downloading topics…";
    case "images":
      return progress.imagesTotal > 0
        ? `Downloading photos — ${progress.imagesDone}/${progress.imagesTotal}`
        : "Checking for photos…";
    case "saving":
      return "Saving your stories…";
    case "done":
      return "Stories saved.";
  }
}

/**
 * T15b — the sticky dock's packing line.
 *
 * Shorter than the in-card live region on purpose: the dock is a glanceable
 * status pill floating above the tab bar, so it names the phase and the count
 * and nothing else.
 */
function dockPackingLabel(progress: PackProgress | null): string {
  if (!progress) return "Downloading…";

  switch (progress.phase) {
    case "catalog":
      return "Downloading… checking the catalog";
    case "topics":
      return progress.topicsTotal > 0
        ? `Downloading… ${progress.topicsDone}/${progress.topicsTotal} topics`
        : "Downloading…";
    case "images":
      return progress.imagesTotal > 0
        ? `Photos ${progress.imagesDone}/${progress.imagesTotal}`
        : "Checking for photos…";
    case "saving":
      return "Saving your stories…";
    case "done":
      return "Stories saved.";
  }
}

/** The line under the flight path: what is coming in, and roughly how long. */
function packDetail(progress: PackProgress): string {
  if (progress.phase !== "images" || progress.imagesTotal === 0) return dockPackingLabel(progress);

  const count = `Photo ${progress.imagesDone} of ${progress.imagesTotal}`;
  if (progress.secondsLeft === null) return count;
  if (progress.secondsLeft <= 5) return `${count}, a few seconds left`;
  // Steps of ten, so the number does not flicker with every photo.
  const seconds = Math.ceil(progress.secondsLeft / 10) * 10;
  return seconds < 60
    ? `${count}, about ${seconds} sec left`
    : `${count}, about ${Math.round(seconds / 60)} min left`;
}

/**
 * Percentage for the progress bar. Photos are nearly all of a download, so they
 * get most of the bar; with half of it given to the topics, it raced to 50% and
 * then seemed to stall.
 */
function progressPercent(progress: PackProgress): number {
  switch (progress.phase) {
    case "catalog":
      return 4;
    case "topics":
      return progress.topicsTotal > 0
        ? 4 + Math.round((progress.topicsDone / progress.topicsTotal) * 11)
        : 8;
    case "images":
      return progress.imagesTotal > 0
        ? 15 + Math.round(progress.imagesShare * 80)
        : 70;
    case "saving":
      return 97;
    case "done":
      return 100;
  }
}

/** The chosen chapters, or every chapter when none of those has a cover photo. */
function coverTopicsOf(
  samples: readonly CatalogSample[],
  selected: readonly string[],
  region: Region | undefined
): readonly string[] {
  const covers = samples.filter((sample) => sample.cover);
  return pickTopicSamples(covers, selected, 1, region).length > 0
    ? selected
    : [...new Set(covers.map((sample) => sample.topicId))];
}

/** How many stories the cover fades between. */
const COVER_STORIES = 3;
/** Saved photos the cover may try before it goes without one. */
const COVER_CANDIDATES = 12;

export default function PreflightSetup({
  onOpenMagazine,
  sharedStoryId = null,
  onSharedStoryResolved,
}: PreflightSetupProps) {
  const isOnline = useOnlineStatus();
  const simulatedOffline = useSimulatedOffline();
  // Issue — a returning tab switch repaints from the session snapshot in the
  // same frame, so no loader ever flashes over a known card.
  const initialSnapshot = boardingSnapshot;
  const [catalog, setCatalog] = useState<CatalogIndex | null>(
    () => initialSnapshot?.catalog ?? getCachedCatalogIndex()
  );
  const [catalogFailed, setCatalogFailed] = useState(false);
  const [selectedTopics, setSelectedTopics] = useState<string[]>(
    () => initialSnapshot?.selectedTopics ?? []
  );
  // My Feeds behaves like one more topic, but only once there is a feed to read.
  const [myFeedsOn, setMyFeedsOn] = useState(() => initialSnapshot?.myFeedsOn ?? true);
  const customFeeds = useCustomFeeds();
  const activeFeeds = useMemo(
    () =>
      resolveRssProxyUrl() === null ? [] : customFeeds.filter((feed) => feed.enabled),
    [customFeeds]
  );
  const feedsAvailable = activeFeeds.length > 0;
  const feedsSelected = feedsAvailable && myFeedsOn;
  const selectedCount = selectedTopics.length + (feedsSelected ? 1 : 0);
  const myFeedsMode: MyFeedsMode = !feedsSelected
    ? "off"
    : selectedTopics.length > 0
      ? "on"
      : "only";
  const [flightMinutes, setFlightMinutes] = useState<FlightMinutes>(
    () => initialSnapshot?.flightMinutes ?? 60
  );
  const [imageMode, setImageMode] = useState<ImageMode>(
    () => initialSnapshot?.imageMode ?? "full"
  );
  const feedsEstimate = useCustomFeedsEstimate(activeFeeds, imageMode !== "lite");
  const [state, setState] = useState<PackState>(() => (getPackRun() ? "packing" : "idle"));
  // T20 — the live region is reserved for packing and failures. An idle card
  // says nothing ("Ready when you are." was filler), so `pack-status` is not
  // painted at all until there is news.
  const [message, setMessage] = useState(() => {
    const run = getPackRun();
    if (!run) return "";
    return run.progress ? progressMessage(run.progress) : "Preparing your stories…";
  });
  // Issue — mid-pack cancel: a quiet, visible note beside the restored CTA (a
  // cancel is not an error banner, and it still has to say what happened).
  const [cancelledNotice, setCancelledNotice] = useState<string | null>(null);
  const [progress, setProgress] = useState<PackProgress | null>(
    () => getPackRun()?.progress ?? null
  );
  // T5e: the edition currently on the device, and whether the traveller has
  // touched a choice since it was packed. Together they decide whether the
  // primary action reads "Open Edition →" or "Pack for flight".
  const [packed, setPacked] = useState<PackedEdition | null>(
    () => initialSnapshot?.packed ?? null
  );
  const packedRef = useRef(packed);
  packedRef.current = packed;
  const [dirty, setDirty] = useState(false);
  // Issue fix: the card used to paint `1h` / **Pack for flight** from its
  // defaults for a frame before Dexie answered, even when a saved 3h choice and
  // a packed edition were already on the device. Nothing that depends on stored
  // state renders until both reads settle. A session snapshot means both reads
  // already settled for this page, so a tab return paints immediately.
  /** Choices made before the saved ones were read; those must not be put back. */
  const tappedEarly = useRef({ length: false, images: false });
  const [hydrated, setHydrated] = useState(() => initialSnapshot !== null);
  // T15a-b: the card keeps the one path (Topics → Reading time → Pack) and
  // parks everything technical behind a single disclosure. It is deliberately
  // session-only: a reload should show the calm card again, not a settings wall.
  const [showOptions, setShowOptions] = useState(false);
  // v2.3c — the My Feeds sheet is always mounted so its history hook can step
  // Back cleanly; `open` only paints it over the boarding card.
  const [myFeedsOpen, setMyFeedsOpen] = useState(false);
  // T17: the landing view shows six topics and folds the rest, so it fits one
  // phone screen. Session-only, like the options disclosure: a reload returns
  // to the calm first-visit view.
  const [showAllTopics, setShowAllTopics] = useState(false);
  // Issue — pills stay put while the traveller is tapping. A chapter revealed by
  // a selection (or by expanding the list) stays visible for the session even
  // after it is deselected, so the row cannot reflow under a thumb mid-tap.
  // An explicit collapse or leaving the screen retires the latch.
  const [stickyTopics, setStickyTopics] = useState<string[]>([]);
  // T15b: the sticky dock is armed by an actual pack on this screen and stays
  // armed until the edition is cleared, so a reload that merely finds an older
  // edition on the device shows the calm card, not a floating "Open Edition".
  const [dockArmed, setDockArmed] = useState(() => Boolean(initialSnapshot?.dockArmed));
  // Issue #23 / T20: the dock is a fallback for a handoff that scrolled away.
  // It now watches the whole action stub — the primary CTA *and* the in-card
  // progress track — so while packing there is only ever one progress bar on
  // screen. `null` means "not measured yet", which keeps the dock quiet until
  // the observer answers.
  const cardActionRef = useRef<HTMLDivElement | null>(null);
  const [cardActionInView, setCardActionInView] = useState<boolean | null>(null);
  // Issue fix — only a pack that finished *on this screen* should nudge the page
  // so the ready stub clears the tab bar; a returning traveller's reload must
  // stay exactly where it landed.
  const revealReadyRef = useRef(Boolean(initialSnapshot?.revealReady));

  // Issue — "Peek inside before packing". The boarding card paints its three
  // teasers straight from `index.json`; no `/data/topics/*.json` file is read on
  // mount. A card tap lazily reads that one chapter's payload to get the body.
  // An older deployed index carries no `samples`, so `previewFallbackSamples`
  // holds the chapter teasers fetched after the traveller taps the quiet button.
  const [previewFallbackSamples, setPreviewFallbackSamples] = useState<CatalogSample[]>([]);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewStory, setPreviewStory] = useState<ReturnType<typeof previewStoryOf> | null>(
    null
  );
  const [previewOpeningId, setPreviewOpeningId] = useState<string | null>(null);
  // Issue — a failed chapter read (or a tap while offline) reports itself inside
  // the peek instead of quietly resetting the spinner: no silent dead-taps.
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewExpanded, setPreviewExpanded] = useState(false);
  const [visit, setVisit] = useState(0);
  const previewCache = useRef(new Map<string, TopicPayload>());
  // Issue — a new catalog build invalidates every cached chapter payload (ids
  // may have rotated), so the peek cache is dropped when `generatedAt` changes.
  const previewCatalogStamp = useRef<string | number | null>(null);
  const previewTrigger = useRef<HTMLElement | null>(null);
  const autoRetriedRef = useRef(false);

  /**
   * T18c-b — re-read what is actually on the device.
   *
   * Called once on mount and again whenever the ⚙ sheet clears or resets the
   * device, so the primary action never offers an edition that has just left.
   */
  const refreshStoredEdition = useCallback(async () => {
    try {
      const edition = await db.editions.orderBy("packedAt").last();

      // A returning traveller who never changes a choice gets "Open Edition →"
      // straight away instead of being asked to pack the same flight again.
      if (edition && (edition.status === "ready" || edition.status === "partial")) {
        const status: PackedEdition["status"] =
          edition.status === "ready" ? "ready" : "partial";
        setPacked((previous) => ({
          articleCount: edition.articleCount,
          totalBytes: edition.totalBytes,
          status,
          // Returning from the automatic Read handoff must keep the exact
          // missing-photo count the session pack reported.
          missingImages:
            previous &&
            previous.articleCount === edition.articleCount &&
            previous.totalBytes === edition.totalBytes &&
            previous.status === status
              ? previous.missingImages
              : undefined,
        }));
      } else {
        setPacked(null);
      }
    } catch {
      // A missing database simply means there is nothing to open.
    }
  }, []);

  /**
   * Issue — a failed catalog read must not be a dead end.
   *
   * The header says "Catalog unavailable — reconnect to download.", and this
   * callback backs the Retry button plus the one automatic retry that fires when
   * the device comes back online (or when storage is cleared). It re-runs the
   * same `fetchCatalogIndex()` read the first paint used.
   */
  const retryCatalog = useCallback(async () => {
    setCatalogFailed(false);
    try {
      const [index, prefs] = await Promise.all([fetchCatalogIndex(), getPreferences()]);
      setCatalog(index);
      setMyFeedsOn(prefs.myFeedsMode !== "off");
      autoRetriedRef.current = false;

      // Only a card with no selection needs the saved/default lineup replayed;
      // an existing choice must survive a retry untouched.
      setSelectedTopics((current) => {
        if (current.length > 0) return current;
        return restoreTopicSelection(index.topics ?? [], prefs);
      });
    } catch {
      setCatalogFailed(true);
    }
  }, []);

  useEffect(() => {
    if (!catalogFailed) return;

    const retry = () => {
      if (autoRetriedRef.current) return;
      autoRetriedRef.current = true;
      void retryCatalog();
    };

    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [catalogFailed, retryCatalog]);

  const handleCatalogRetry = useCallback(() => {
    void trackEvent("load_retried", { surface: "catalog" });
    void retryCatalog();
  }, [retryCatalog]);

  useEffect(() => {
    let cancelled = false;
    let pending = 2;

    // Both the catalog/preference read and the edition read have to settle
    // before the card can tell the truth about the device.
    const settle = () => {
      pending -= 1;
      if (pending === 0 && !cancelled) setHydrated(true);
    };

    // Reading the catalog also warms the catalog cache, so a second pack works
    // even if the airport Wi-Fi dies between visits.
    fetchCatalogIndex()
      .then(async (index) => {
        const prefs = await getPreferences();
        if (cancelled) return;

        const available = (index.topics ?? []).map((topic) => topic.id);
        // T17: a first visit lights the six primary topics, not the whole
        // catalog — the card must fit one phone screen, and `+ N more` is right
        // there if the traveller wants the rest. A saved list is honoured
        // verbatim, so returning choices are never dropped.
        //
        // Issue #45: a chapter that no longer exists in this build is pruned
        // from the saved choice (and from Dexie), so a removed topic can never
        // look selected or trigger a ghost "Pick at least one topic" error.
        //
        // Issue — the lineup was consolidated from 14 chapters to 11. A
        // selection saved before that change still names `culture`/`breaks`/
        // `visuals`/`curiosity`/`indie`, so it is remapped first: an existing
        // traveller keeps Entertainment, Light & Fun or Tech instead of losing
        // every old choice to the prune.
        const remapped = remapTopicSelection(prefs.selectedTopics);
        const saved = remapped.filter((id) => available.includes(id));
        const next = restoreTopicSelection(index.topics ?? [], prefs);

        setCatalog(index);
        setSelectedTopics(next);
        setMyFeedsOn(prefs.myFeedsMode !== "off");
        // A choice tapped while these were being read is newer than what was read.
        if (!tappedEarly.current.length) setFlightMinutes(prefs.flightMinutes);
        if (!tappedEarly.current.images) setImageMode(prefs.imageMode);

        if (
          saved.length !== prefs.selectedTopics.length ||
          remapped.some((id, position) => id !== prefs.selectedTopics[position])
        ) {
          void setPreference("selectedTopics", next).catch(() => {});
        }
      })
      .catch(() => {
        if (cancelled) return;
        // Issue — a failed *background refresh* must not throw away a catalog
        // this page already read. Only a cold visit shows "Catalog unavailable".
        if (!getCachedCatalogIndex()) setCatalogFailed(true);
      })
      .finally(settle);

    // The meter must reflect the edition already on the device before any pack.
    void refreshStoredEdition().finally(settle);

    return () => {
      cancelled = true;
    };
  }, [refreshStoredEdition]);

  /**
   * Issue — remember the settled card for the next tab return.
   *
   * Only a fully known catalog is worth replaying, and the write is cheap: five
   * state values already in memory. `packed` updates after the background
   * Dexie read, so a returning traveller sees the real handoff immediately.
   */
  useEffect(() => {
    if (!catalog) return;

    boardingSnapshot = {
      catalog,
      selectedTopics,
      myFeedsOn,
      flightMinutes,
      imageMode,
      packed,
      // Issue — auto-open unmounts the card; returning keeps the same in-session
      // dock/handoff flags instead of mistaking it for a cold returning visit.
      revealReady: boardingSnapshot?.revealReady,
      dockArmed,
    };
  }, [catalog, selectedTopics, myFeedsOn, flightMinutes, imageMode, packed, dockArmed]);

  /**
   * Issue — cache hygiene for the peek.
   *
   * A chapter payload is only meaningful for the catalog build it came from.
   * When a fresh `index.json` arrives with a different `generatedAt` (the 2-hour
   * deploy cadence), every cached payload is retired so a tapped teaser can
   * never be answered from a build whose ids have rotated.
   */
  useEffect(() => {
    const stamp = catalog?.generatedAt ?? null;
    if (stamp === null) return;

    if (previewCatalogStamp.current !== null && previewCatalogStamp.current !== stamp) {
      previewCache.current.clear();
      setPreviewError(null);
    }
    previewCatalogStamp.current = stamp;
  }, [catalog?.generatedAt]);

  /**
   * T18c-b: clearing or resetting now happens in the ⚙ sheet, which leaves this
   * card mounted behind it. Follow the device rather than the state read at
   * mount, or the card would keep offering an edition that no longer exists.
   */
  useEffect(
    () =>
      subscribeStorageCleared(() => {
        setProgress(null);
        setState("idle");
        setDirty(false);
        setDockArmed(false);
        setStickyTopics([]);
        setMessage("");
        // Issue — the in-memory catalog and its snapshot describe a device that
        // just lost its Cache Storage; retire both and read the index afresh.
        // Any lazily read chapter payload goes with them.
        previewCache.current.clear();
        setPreviewError(null);
        clearCatalogMemoryCache();
        boardingSnapshot = null;
        setCatalog(null);
        void refreshStoredEdition();
        void retryCatalog();
      }),
    [refreshStoredEdition, retryCatalog]
  );

  /** Save both halves of the choice together, and report it as one lineup. */
  const saveSelection = useCallback(
    (topicIds: string[], feedsOn: boolean) => {
      setDirty(true);
      void setPreference("selectedTopics", topicIds).catch(() => {});
      // With no feed to read there is nothing to decide, so the choice stands.
      if (feedsAvailable) {
        void setPreference(
          "myFeedsMode",
          !feedsOn ? "off" : topicIds.length > 0 ? "on" : "only"
        ).catch(() => {});
      }
      const lineup = feedsAvailable && feedsOn ? [...topicIds, MY_FEEDS_TOPIC_ID] : topicIds;
      void trackEvent("topics_selected", {
        count: lineup.length,
        topicIds: lineup.join(","),
      });
    },
    [feedsAvailable]
  );

  const handleMyFeedsToggle = useCallback(() => {
    setMyFeedsOn(!myFeedsOn);
    saveSelection(selectedTopics, !myFeedsOn);
  }, [myFeedsOn, selectedTopics, saveSelection]);

  const handleTopicToggle = useCallback(
    (topicId: string) => {
      const next = selectedTopics.includes(topicId)
        ? selectedTopics.filter((id) => id !== topicId)
        : [...selectedTopics, topicId];

      setSelectedTopics(next);
      // Keep the pill visible even when this tap deselects it: collapsing the
      // row under the finger is what made a quick multi-tap miss the next chip.
      setStickyTopics((current) =>
        current.includes(topicId) ? current : [...current, topicId]
      );
      saveSelection(next, myFeedsOn);
    },
    [selectedTopics, myFeedsOn, saveSelection]
  );

  // T15a: the Flight Mood presets and `handleVibe` were removed — the topic
  // chips are the only selection control on the card now.
  const handleFlightLength = useCallback((minutes: FlightMinutes) => {
    tappedEarly.current.length = true;
    setFlightMinutes(minutes);
    setDirty(true);
    void setPreference("flightMinutes", minutes).catch(() => {});
    void trackEvent("flight_length_changed", { minutes });
  }, []);

  // Two switches, one choice: turning one on turns the other off.
  const handleImageMode = useCallback((mode: ImageMode) => {
    const next: ImageMode = imageMode === mode ? "full" : mode;
    tappedEarly.current.images = true;
    setImageMode(next);
    setDirty(true);
    void setPreference("imageMode", next)
      .catch(() => {})
      .then(recheckPhotoBackfill);
    void trackEvent("image_mode_changed", { imageMode: next });
  }, [imageMode]);

  // T5e: one CTA for both paths — a fresh pack and an edition already on the
  // device — so the traveller never hunts below the fold for "Open".
  const handleOpenEdition = useCallback(() => {
    if (!packed) return;
    void trackEvent("magazine_opened", {
      articleCount: packed.articleCount,
      flightMinutes,
      source: "cta",
    });
    onOpenMagazine?.();
  }, [packed, flightMinutes, onOpenMagazine]);

  // "Pack a new edition" is deliberately quiet: it only reverts the primary
  // action (now labelled "Replace edition"), it never starts a download on its
  // own — changing a choice does the same thing.
  const handleRepack = useCallback(() => {
    setDirty(true);
  }, []);

  // T17: the `+ N more` chip is a discovery aid, not a packing choice, so it
  // emits its own receipt (how many topics there are — never which were shown).
  const handleTopicsToggle = useCallback(() => {
    const expanded = !showAllTopics;
    setShowAllTopics(expanded);
    // An explicit collapse is the traveller asking for the calm six again, so
    // the session latch retires (saved selections are still pinned below).
    if (!expanded) setStickyTopics([]);
    void trackEvent("topic_list_toggled", {
      expanded,
      total: catalog?.topics.length ?? 0,
    });
  }, [showAllTopics, catalog]);

  /**
   * Follow a running download to its end and settle this card.
   *
   * The card that started the run also owns the one-time handoff to Read. A card
   * that mounted later (the traveller left and came back) only mirrors it.
   */
  const followRun = useCallback(async (run: PackRun, handOff?: (packed: PackedEdition, laterPhotos: number) => void) => {
    try {
      const outcome = await run.promise;

      // T5e: a readable edition flips the primary CTA in place. A failed pack
      // keeps "Pack for flight" so the traveller can simply try again.
      if (outcome.status === "ready" || outcome.status === "partial") {
        const nextPacked: PackedEdition = {
          articleCount: outcome.articleCount,
          totalBytes: outcome.totalBytes,
          status: outcome.status,
          missingImages: Math.max(0, outcome.totalImages - outcome.verifiedImageCount),
        };
        setPacked(nextPacked);
        setDirty(false);
        revealReadyRef.current = true;
        handOff?.(nextPacked, outcome.laterPhotos);
      } else {
        setPacked(null);
      }

      setState(outcome.status === "failed" ? "error" : "done");
      // Issue fix — the packed summary above `Open Edition →` already states
      // the story count, so the live region just confirms the save instead of
      // repeating it (and the old bordered "Flight ready" box is gone).
      setMessage(
        outcome.status === "failed"
          ? "Nothing could be downloaded — no story came through. Try again on Wi-Fi."
          : "Stories saved."
      );
    } catch (error) {
      // Issue — mid-pack cancel: a quiet stop, never an error banner. Whatever
      // was already on the device is untouched, so the card either returns to
      // its ready handoff or to the ordinary "Download to read offline" state.
      if (isPackCancelled(error)) {
        setProgress(null);
        setState(packedRef.current ? "done" : "idle");
        setMessage("");
        setCancelledNotice("Download cancelled.");
        return;
      }

      setState("error");
      setMessage(
        error instanceof Error ? error.message : "Could not download these stories."
      );
    }
  }, []);

  // Pick up a download that was already running when this card mounted.
  useEffect(() => {
    const unsubscribe = subscribePackProgress((update) => {
      setProgress(update);
      setMessage(progressMessage(update));
    });
    const run = getPackRun();
    if (run) {
      setDockArmed(true);
      void followRun(run);
    }
    return unsubscribe;
  }, [followRun]);

  const handlePack = useCallback(async () => {
    if (state === "packing" || getPackRun() || selectedCount === 0) return;
    if (!isOnline) {
      setMessage("Reconnect to download a fresh copy.");
      return;
    }

    setState("packing");
    setProgress(null);
    setCancelledNotice(null);
    // T15b: a pack the traveller started on this screen earns the sticky dock,
    // so the finished handoff is reachable from wherever they scrolled to.
    setDockArmed(true);
    setMessage("Preparing your stories…");

    // Explicit inputs: a tap is never lost to a stale preference read.
    const run = startPackRun({
      topicIds: selectedTopics,
      myFeedsMode,
      flightMinutes,
      imageMode,
    });

    await followRun(run, (nextPacked, laterPhotos) => {
      // Issue — a user-initiated download that really landed goes straight
      // to #read instead of stopping at a second confirmation tap. Cancel
      // and failure never reach here; a cold boot never calls handlePack.
      if (nextPacked.articleCount === 0 || !onOpenMagazine) return;
      // The download keeps running after a tab change, so only hand off
      // when the traveller is still looking at the boarding card itself,
      // not another tab or a sheet/preview opened on top of it.
      const stillOnCard =
        resolveTab() === "preflight" &&
        overlayKeysFromHash(window.location.hash).length === 0;
      // Keep the card's session snapshot ready so returning to Preflight
      // paints the ready handoff immediately instead of re-hydrating.
      if (catalog) {
        boardingSnapshot = {
          catalog,
          selectedTopics,
          myFeedsOn,
          flightMinutes,
          imageMode,
          packed: nextPacked,
          revealReady: true,
          dockArmed: true,
        };
      }
      if (stillOnCard) {
        announceReadyToast(
          {
            message: `${nextPacked.articleCount} ${plural(
              nextPacked.articleCount,
              "story",
              "stories"
            )} ready offline`,
            whileSaving:
              laterPhotos > 0
                ? `. Keep the app open to save ${laterPhotos} more ${plural(laterPhotos, "photo", "photos")}.`
                : undefined,
          },
          laterPhotos > 0 ? LONG_READY_TOAST_MS : READY_TOAST_MS
        );
        void trackEvent("magazine_opened", {
          articleCount: nextPacked.articleCount,
          flightMinutes,
          source: "auto",
        });
        onOpenMagazine();
      }
    });
  }, [
    state,
    selectedTopics,
    selectedCount,
    myFeedsOn,
    myFeedsMode,
    flightMinutes,
    imageMode,
    isOnline,
    onOpenMagazine,
    catalog,
    followRun,
  ]);

  /**
   * Issue — mid-pack cancel.
   *
   * Aborts the one in-flight `packEdition()` call. The dock is disarmed here so
   * a floating progress bar cannot outlive the download it was reporting; the
   * state flip itself happens in `followRun`'s catch (one owner, one message).
   */
  const handleCancelPack = useCallback(() => {
    const controller = getPackRun()?.controller;
    if (!controller || controller.signal.aborted) return;
    setDockArmed(false);
    controller.abort();
  }, []);

  /* ------------------------------------------------------------------------ */
  /*  Issue — "Peek inside before packing"                                    */
  /* ------------------------------------------------------------------------ */

  // Teaser cards come from `index.json`, so mounting the card reads the catalog
  // index only — never `/data/topics/*.json`. The chapter payload is fetched
  // lazily when the traveller actually taps a card.
  //
  // Issue — region-aware peek: the same coarse region the packer filters with
  // also filters the teasers, and a Settings change repaints them in place
  // (no reload). `subscribeRegionChange` fires for the tab that wrote the key,
  // which the browser's own `storage` event never does.
  const regionPreference = useSyncExternalStore(
    subscribeRegionChange,
    readRegionPreference,
    readRegionPreference
  );
  const activeRegion = effectiveRegion(regionPreference);
  // Issue — changing News Region changes which stories a flight will carry, so
  // a packed edition is stale even though its topic list is unchanged. Track the
  // settled region and flip `dirty` only on a real change after hydration; a
  // first mount, a tab return or the initial Dexie read must never do it.
  const previousRegionRef = useRef<string | null>(null);
  useEffect(() => {
    const previous = previousRegionRef.current;
    previousRegionRef.current = activeRegion;

    if (!hydrated || previous === null || previous === activeRegion) return;
    if (packed !== null) setDirty(true);
  }, [activeRegion, hydrated, packed]);

  const indexSampleList = useMemo(() => catalogSamples(catalog), [catalog]);
  const previewSamples = useMemo(() => {
    const source = indexSampleList.length > 0 ? indexSampleList : previewFallbackSamples;
    return pickTopicSamples(source, selectedTopics, PREVIEW_STORY_COUNT, activeRegion);
  }, [indexSampleList, previewFallbackSamples, selectedTopics, activeRegion]);

  // Once an edition is on the device the peek is a folded row, not a second CTA.
  const previewCollapsed = packed !== null && !dirty;
  const previewCanFetch =
    hydrated &&
    catalog !== null &&
    !catalogFailed &&
    isOnline &&
    !simulatedOffline &&
    state !== "packing" &&
    selectedTopics.length > 0;

  /**
   * Read one chapter payload, at most once.
   *
   * The ref cache is the single source of truth so two taps (or a pill change)
   * can never race two identical downloads; the legacy fallback reuses it to
   * derive its teasers without a second read. `forceNetwork` is the stale-cache
   * escape hatch: it bypasses the map, fetches the current build and replaces it.
   */
  const readTopicPayload = useCallback(
    async (
      topicId: string,
      options?: { forceNetwork?: boolean }
    ): Promise<TopicPayload> => {
      if (!options?.forceNetwork) {
        const cached = previewCache.current.get(topicId);
        if (cached) return cached;
      }

      const topic = catalog?.topics.find((entry) => entry.id === topicId);
      const payload = await fetchTopicPayload(
        topic?.file || `./data/topics/${topicId}.json`
      );
      previewCache.current.set(topicId, payload);
      return payload;
    },
    [catalog]
  );

  const loadTopicPayload = useCallback(
    (topicId: string): Promise<TopicPayload> => readTopicPayload(topicId),
    [readTopicPayload]
  );

  /** The older-index fallback: one quiet tap reads up to three chapters. */
  const loadFallbackSamples = useCallback(async () => {
    if (!catalog || previewLoading || !previewCanFetch) return;

    const chosen = catalog.topics
      .filter((topic) => selectedTopics.includes(topic.id))
      .slice(0, PREVIEW_TOPIC_LIMIT);
    if (chosen.length === 0) return;

    setPreviewLoading(true);
    const results = await Promise.allSettled(
      chosen.map((topic) => loadTopicPayload(topic.id))
    );
    const payloads: TopicPayload[] = [];
    for (const outcome of results) {
      if (outcome.status === "fulfilled") payloads.push(outcome.value);
    }
    // Keep every teaser the chapters can offer: the render memo applies the
    // active region, so changing it in Settings can still reveal a story that a
    // previous region had filtered out. Metadata only — no body is kept here.
    setPreviewFallbackSamples(
      samplesFromPayloads(payloads, Number.POSITIVE_INFINITY)
    );
    setPreviewLoading(false);
  }, [catalog, selectedTopics, previewLoading, previewCanFetch, loadTopicPayload]);

  const openPreview = useCallback(
    (sample: CatalogSample) => {
      if (previewOpeningId) return;

      // Issue — simulated airplane mode must behave like the real thing: no
      // live chapter read, and a quiet note instead of a dead tap.
      if (!isOnline || simulatedOffline) {
        setPreviewError("Reconnect to preview stories.");
        return;
      }

      const active = document.activeElement;
      previewTrigger.current = active instanceof HTMLElement ? active : null;
      setPreviewError(null);
      setPreviewOpeningId(sample.id);

      void (async () => {
        try {
          const cached = previewCache.current.get(sample.topicId);
          let payload = cached ?? (await loadTopicPayload(sample.topicId));
          let article = payload.articles?.find((entry) => entry.id === sample.id);

          // Issue — the index can be newer than the chapter payload on this
          // device (the catalog deploys every 2 hours). If a cached payload no
          // longer carries the tapped teaser, evict that chapter and retry once
          // from the network before reporting the failure.
          if (!article && cached) {
            previewCache.current.delete(sample.topicId);
            payload = await readTopicPayload(sample.topicId, { forceNetwork: true });
            article = payload.articles?.find((entry) => entry.id === sample.id);
          }

          if (!article) {
            setPreviewError(
              "Couldn't open this preview — check your connection and try again."
            );
            return;
          }

          setPreviewShared(false);
          setPreviewStory(previewStoryOf(article, payload.topic.name));
          setPreviewOpen(true);
          void trackEvent("preview_sample_opened", { topicId: sample.topicId });
        } catch {
          // A dropped socket or a captive portal: say so quietly, keep the card
          // tappable, and let the next tap retry instead of pretending it opened.
          setPreviewError(
            "Couldn't open this preview — check your connection and try again."
          );
        } finally {
          setPreviewOpeningId(null);
        }
      })();
    },
    [
      previewOpeningId,
      loadTopicPayload,
      readTopicPayload,
      isOnline,
      simulatedOffline,
    ]
  );

  const closePreview = useCallback(() => {
    setPreviewOpen(false);

    const trigger = previewTrigger.current;
    previewTrigger.current = null;
    if (trigger) requestAnimationFrame(() => trigger.focus());
  }, []);

  // A friend's link opens in the same reader as a sample story.
  const [previewShared, setPreviewShared] = useState(false);
  const openSharedStory = useCallback((story: ReturnType<typeof previewStoryOf>) => {
    setPreviewShared(true);
    setPreviewStory(story);
    setPreviewOpen(true);
  }, []);
  const sharedLink = useSharedStory({
    id: sharedStoryId,
    onStory: openSharedStory,
    onResolved: onSharedStoryResolved,
  });

  // A preview story is not on this device, so a "read/bookmark" patch is a no-op.
  const noopPreviewPatch = useCallback(() => {}, []);

  // A sample reader is an overlay, not a route: Back dismisses it and leaves the
  // boarding card exactly as it was.
  useOverlayHistory({
    open: previewOpen,
    stateKey: "preflightPreview",
    onOpen: () => setPreviewOpen(true),
    onClose: closePreview,
  });

  /**
   * T5d — the pre-pack estimate.
   *
   * Built from the catalog index alone (per-topic counts + bytes), so the card
   * can answer "how much will this flight cost me?" before one story payload is
   * fetched. `imageShare` is the build's own image fraction, which is what lets
   * an Image-lite flight promise a smaller download.
   */
  const estimate = useMemo(() => {
    if (!catalog || selectedCount === 0) return null;

    const chosen: EstimateTopic[] = catalog.topics.filter((topic) =>
      selectedTopics.includes(topic.id)
    );
    // The packer draws My Feeds last in each round, so it is counted last too.
    if (feedsSelected && feedsEstimate) chosen.push(feedsEstimate);
    const totalBytes = catalog.topics.reduce(
      (sum, topic) => sum + Math.max(0, topic.estimatedBytes || 0),
      0
    );
    const imageShare =
      catalog.totalImagesBytes && totalBytes > 0
        ? Math.min(1, catalog.totalImagesBytes / totalBytes)
        : 0;

    return estimatePack(chosen, flightMinutes, {
      imageMode,
      imageShare,
      buffer: FLIGHT_BUFFER,
      // The estimate draws from the same region-filtered pool the packer will.
      region: activeRegion,
    });
  }, [
    catalog,
    selectedTopics,
    selectedCount,
    feedsSelected,
    feedsEstimate,
    flightMinutes,
    imageMode,
    activeRegion,
  ]);
  // Imported feeds that were never read have no known size. Say they are coming
  // rather than guess a number for them.
  const feedsUnsized = feedsSelected && feedsEstimate === null;

  // Anonymous, once per boarding card: the size of the promise, counts only.
  const estimateReported = useRef(false);
  useEffect(() => {
    if (estimateReported.current || !estimate || estimate.stories === 0) return;
    estimateReported.current = true;
    void trackEvent("pack_estimate_shown", {
      stories: estimate.stories,
      available: estimate.available,
      megabytes: Math.round((estimate.bytes / (1024 * 1024)) * 10) / 10,
      flightMinutes,
      imageMode,
    });
  }, [estimate, flightMinutes, imageMode]);

  // Issue — a catalog total is not a flight. `302 stories` in the ticket header
  // read like an already-downloaded edition, so the strip now stays silent once
  // the catalog is known and only speaks while loading or when it cannot load.
  // `data-catalog-state` remains the honest readiness marker for the E2E suite.
  const catalogState = catalog ? "ready" : catalogFailed ? "failed" : "loading";
  const catalogSummary = catalog
    ? ""
    : catalogFailed
      ? "Catalog unavailable — reconnect to download."
      : "Reading the catalog…";

  // T17: six primary topics, plus any selected topic outside them, so a saved
  // choice is never hidden behind the fold. `+ N more` reveals the rest inline.
  // Issue: the primary six now follow the curated magazine order rather than
  // the catalog's news-first order, with any missing id filled from the catalog.
  const topics = catalog?.topics ?? [];
  const visibleTopics = useMemo(() => {
    if (showAllTopics) return topics;

    // The My Feeds chip takes one of the six places, so the card keeps its height.
    const primary = primaryTopicList(
      topics,
      feedsAvailable && topics.length > COMPACT_TOPIC_COUNT
        ? COMPACT_TOPIC_COUNT - 1
        : COMPACT_TOPIC_COUNT
    );
    const pinned = topics.filter(
      (topic) =>
        !primary.includes(topic) &&
        (selectedTopics.includes(topic.id) || stickyTopics.includes(topic.id))
    );
    return [...primary, ...pinned];
  }, [showAllTopics, topics, selectedTopics, stickyTopics, feedsAvailable]);
  const hiddenTopics = useMemo(
    () => topics.filter((topic) => !visibleTopics.includes(topic)),
    [topics, visibleTopics]
  );

  const isPacking = state === "packing";
  // A choice change (or "Pack a new edition") retires the CTA until the next pack.
  // Wait until the catalog read has settled too: otherwise a returning traveller
  // sees "Flight ready …" beside "Reading the catalog…" for a frame, which reads
  // like two contradictory states.
  const catalogSettled = catalog !== null || catalogFailed;
  const showPacked = !isPacking && !dirty && packed !== null && catalogSettled;
  // Issue — once an edition exists, changing a choice is a *replacement*, not
  // an addition. The CTA says so plainly and the line under the estimate keeps
  // the promise: downloaded stories are replaced, bookmarks and highlights stay.
  const replacing = dirty && packed !== null;

  /**
   * Issue — Front-page value proof: one compact "Try one story" strip sits at
   * the top of the boarding card while the traveller is still deciding. It uses
   * only the index teasers already in memory (zero topic requests on mount) and
   * changes from visit to visit (`lib/tryStory.ts`), starting with teasers the
   * peek below is not showing. The peek fills up without it, so no story repeats.
   */
  const previewSampleIds = useMemo(
    () => new Set(previewSamples.map((sample) => sample.id)),
    [previewSamples]
  );
  const heroSample = useMemo(() => {
    if (!hydrated || showPacked || isPacking || previewSamples.length === 0) return null;

    const source = indexSampleList.length > 0 ? indexSampleList : previewFallbackSamples;
    const eligible = pickTopicSamples(
      source,
      selectedTopics,
      Number.POSITIVE_INFINITY,
      activeRegion
    );
    // This story fills the top of the page, so one with a good photo goes first.
    // News never has one (see calm-cover.mjs), so another chapter lends its own.
    const covers = pickTopicSamples(
      source.filter((sample) => sample.cover),
      coverTopicsOf(source, selectedTopics, activeRegion),
      Number.POSITIVE_INFINITY,
      activeRegion
    );
    const candidates = covers.length > 0 ? covers : eligible;
    return tryStoryFor(`${selectedTopics.join()}|${activeRegion ?? ""}`, [
      ...candidates.filter((sample) => !previewSampleIds.has(sample.id)),
      ...candidates.filter((sample) => previewSampleIds.has(sample.id)),
    ]);
    // `visit` is not read here; a new one has to pick again.
  }, [
    visit,
    hydrated,
    showPacked,
    isPacking,
    previewSamples,
    indexSampleList,
    previewFallbackSamples,
    selectedTopics,
    activeRegion,
    previewSampleIds,
  ]);
  const openedStoryId = previewOpen ? previewStory?.article.id : undefined;
  useEffect(() => {
    if (openedStoryId) markStoryOpened(openedStoryId);
  }, [openedStoryId]);
  useEffect(() => {
    let hiddenAt = 0;
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        hiddenAt = Date.now();
      } else if (hiddenAt > 0 && Date.now() - hiddenAt >= NEW_VISIT_AFTER_MS) {
        startNewVisit();
        setVisit((count) => count + 1);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  const sampleBlock = useMemo(() => {
    if (!heroSample) return previewSamples;
    const source = indexSampleList.length > 0 ? indexSampleList : previewFallbackSamples;
    return pickTopicSamples(
      source.filter((sample) => sample.id !== heroSample.id),
      selectedTopics,
      PREVIEW_STORY_COUNT,
      activeRegion
    );
  }, [
    previewSamples,
    heroSample,
    indexSampleList,
    previewFallbackSamples,
    selectedTopics,
    activeRegion,
  ]);
  // The cover fades between stories, but never repeats one from the peek below.
  const coverStories = useMemo(() => {
    if (!heroSample) return [];
    const source = indexSampleList.length > 0 ? indexSampleList : previewFallbackSamples;
    const others = pickTopicSamples(
      source.filter((sample) => sample.cover && sample.id !== heroSample.id),
      coverTopicsOf(source, selectedTopics, activeRegion),
      Number.POSITIVE_INFINITY,
      activeRegion
    ).filter((sample) => !sampleBlock.some((shown) => shown.id === sample.id));
    return [heroSample, ...(heroSample.cover ? others.slice(0, COVER_STORIES - 1) : [])];
  }, [heroSample, indexSampleList, previewFallbackSamples, selectedTopics, activeRegion, sampleBlock]);

  // With an edition on the device the cover shows a photo from it, which
  // is saved here too, so it still has a picture in airplane mode. The cover
  // takes the first of these that loads and is wide enough.
  const [packedPhotos, setPackedPhotos] = useState<string[] | null>(null);
  useEffect(() => {
    if (!packed) return;
    let cancelled = false;
    void getEditionView().then((view) => {
      // Comics and memes read in a minute, and make a poor backdrop.
      const calm = [view?.cover, ...(view?.stories ?? [])].filter(
        (entry) =>
          entry?.content?.heroImage &&
          (entry.content.readMinutes ?? 0) >= 2 &&
          isCalmStory({
            topicId: entry.article.topicId,
            title: entry.content.title,
            excerpt: entry.content.excerpt,
          })
      );
      const photos = calm.flatMap((entry) => entry?.content?.heroImage ?? []);
      if (!cancelled) setPackedPhotos([...new Set(photos)].slice(0, COVER_CANDIDATES));
    });
    return () => {
      cancelled = true;
    };
  }, [packed]);
  const savedCover = useSavedCover(packedPhotos);

  // T15b: while packing the dock is progress; once verified it is the handoff.
  // A choice change (dirty), a clear, or leaving for #read retires it.
  // T20: the dock only takes over once the card's own action stub (CTA or
  // progress track) has actually left the viewport, so a phone never shows two
  // progress bars or the same CTA twice.
  const showDock = dockArmed && cardActionInView === false;

  /**
   * Issue fix — the quiet "Pack a new edition" link no longer hides behind the tab bar.
   *
   * The ready stub (summary + Open Edition + the quiet link) is taller than the idle
   * CTA, so on a real phone it could finish *under* the fixed tab bar — most
   * visibly the quiet link, half-clipped. When a pack completes here we
   * scroll just far enough for the whole stub to clear the nav. A stub that
   * already fits (390x844) is left untouched, and a returning traveller's page
   * never moves because `revealReadyRef` is only armed by an in-session pack.
   */
  useEffect(() => {
    if (!showPacked || !revealReadyRef.current) return;
    revealReadyRef.current = false;
    if (boardingSnapshot) boardingSnapshot.revealReady = false;

    const node = cardActionRef.current;
    if (!node || typeof window === "undefined") return;

    const reveal = () => {
      const nav = document.querySelector('nav[aria-label="Primary"]');
      const navBox = nav instanceof HTMLElement ? nav.getBoundingClientRect() : null;
      // On a desktop the tabs sit in the header, so the window's edge is the limit.
      const navTop = !navBox
        ? window.innerHeight - 88
        : navBox.top > window.innerHeight / 2
          ? navBox.top
          : window.innerHeight;
      // 12px of breathing room above the bar, so the underline is not flush.
      const overflow = node.getBoundingClientRect().bottom + 12 - navTop;
      if (overflow > 0) window.scrollBy({ top: overflow, behavior: "auto" });
    };

    // Wait one frame so App's tab-change `scrollTo(0, 0)` cannot undo the
    // nudge when the auto-open handoff returns to this card.
    if (typeof window.requestAnimationFrame === "function") {
      const frame = window.requestAnimationFrame(reveal);
      return () => window.cancelAnimationFrame(frame);
    }
    reveal();
  }, [showPacked]);

  useEffect(() => {
    if (!dockArmed) {
      setCardActionInView(null);
      return;
    }

    const node = cardActionRef.current;
    // Without IntersectionObserver there is no way to know the action stub is
    // hidden, so the dock stays away: the in-card control is always reachable.
    if (!node || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      ([entry]) => setCardActionInView(entry?.isIntersecting ?? false),
      { threshold: 0 }
    );
    observer.observe(node);

    return () => observer.disconnect();
  }, [dockArmed]);

  return (
    <>
      <section aria-labelledby="preflight-heading">
        <div className="lg:grid lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] lg:gap-12">
          <HomeCover
            stories={coverStories}
            savedPhoto={savedCover}
            loading={!catalogFailed && !showPacked && !isPacking && (!hydrated || !catalog)}
            showImages={imageMode !== "lite" && !(simulatedOffline && !packed)}
            newcomer={hydrated && !packed}
            underHeader={isOnline}
            covered={previewOpen || myFeedsOpen}
            openingId={previewOpeningId}
            onOpen={openPreview}
            onShown={markTryStoryShown}
          />

        <div
          data-testid="boarding-card"
          data-catalog-state={catalogState}
          className="relative -mx-5 -mt-6 rounded-t-3xl bg-canvas px-5 pt-4 md:mx-0 md:mt-0 md:px-0 lg:my-auto lg:pt-0"
        >
          {sharedLink.notice && <SharedStoryNotice {...sharedLink} />}
          <h2 className="sr-only font-display text-[2rem] leading-[1.1] font-semibold tracking-tight lg:not-sr-only lg:mb-5">
            What do you feel like reading?
          </h2>
          {catalogSummary && (
            <p
              data-testid="catalog-summary"
              className="mb-2 text-[0.8rem] leading-snug text-muted"
            >
              {catalogSummary}
            </p>
          )}

          <fieldset className="min-w-0 border-0 p-0">
            <legend className="sr-only">
              Topics
              {selectedCount > 0 && (
                <span className="font-normal tracking-normal normal-case">
                  {" "}
                  · {selectedCount} of {topics.length + (feedsAvailable ? 1 : 0)} selected
                </span>
              )}
            </legend>
            <div className="flex flex-wrap gap-1.5 max-[380px]:gap-x-1 lg:gap-2" data-testid="topic-pills">
              {visibleTopics.map((topic) => {
                const active = selectedTopics.includes(topic.id);
                const shortName = shortTopicName(topic);

                return (
                  <button
                    key={topic.id}
                    type="button"
                    aria-pressed={active}
                    aria-label={`${topic.name} — ${topic.articleCount} ${plural(
                      topic.articleCount,
                      "story",
                      "stories"
                    )}`}
                    data-testid={`topic-pill-${topic.id}`}
                    onClick={() => handleTopicToggle(topic.id)}
                    className={topicPillClass(active)}
                  >
                    <span>{shortName}</span>
                  </button>
                );
              })}
              {catalog && feedsAvailable && (
                <button
                  type="button"
                  aria-pressed={feedsSelected}
                  aria-label={`${MY_FEEDS_TOPIC_NAME} — ${activeFeeds.length} ${plural(
                    activeFeeds.length,
                    "feed",
                    "feeds"
                  )}`}
                  data-testid={`topic-pill-${MY_FEEDS_TOPIC_ID}`}
                  onClick={handleMyFeedsToggle}
                  className={topicPillClass(feedsSelected)}
                >
                  {MY_FEEDS_TOPIC_NAME}
                </button>
              )}
              {(showAllTopics || hiddenTopics.length > 0) && (
                <button
                  type="button"
                  data-testid="topics-toggle"
                  aria-expanded={showAllTopics}
                  aria-label={showAllTopics ? undefined : topicsToggleName(hiddenTopics)}
                  onClick={handleTopicsToggle}
                  className="inline-flex min-h-11 items-center rounded-full border border-dashed border-line px-2.5 text-[0.8rem] font-medium whitespace-nowrap text-muted transition-colors max-[380px]:px-2 hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  {showAllTopics ? "Fewer topics" : `+${hiddenTopics.length} more`}
                </button>
              )}
              {!catalog && (
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-[0.82rem] leading-relaxed text-muted">
                    {catalogFailed
                      ? "Topics will appear once you are back online."
                      : "Loading topics…"}
                  </p>
                  {catalogFailed && (
                    <button
                      type="button"
                      data-testid="catalog-retry"
                      aria-label="Retry loading the catalog"
                      onClick={handleCatalogRetry}
                      className="inline-flex min-h-11 items-center rounded-full border border-accent/50 px-3 text-[0.8rem] font-semibold text-accent transition-colors hover:bg-accent/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    >
                      Retry
                    </button>
                  )}
                </div>
              )}
            </div>
            {selectedCount === 0 && (
              <p className="mt-1 text-[0.75rem] leading-relaxed text-muted">
                Pick at least one topic to download.
              </p>
            )}
          </fieldset>

          <fieldset className="mt-3 min-w-0 border-0 p-0 lg:mt-5">
            <legend className="sr-only">Reading time</legend>
            <div className="grid grid-cols-3 gap-1 rounded-2xl bg-surface-2 p-1">
              {FLIGHT_LENGTHS.map((option) => {
                const active = flightMinutes === option.minutes;

                return (
                  <button
                    key={option.minutes}
                    type="button"
                    title={option.title}
                    aria-pressed={active}
                    data-testid={`flight-length-${option.minutes}`}
                    onClick={() => handleFlightLength(option.minutes)}
                    className={`min-h-11 rounded-xl text-[0.95rem] font-bold transition-colors ${
                      active
                        ? "bg-surface text-ink shadow-sm oled:bg-line"
                        : "text-muted hover:text-ink"
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </fieldset>

          {/*
            T20 — the action stub is one measured block: the in-card CTA, the
            ready handoff, and the progress track. The sticky dock may only take
            over once this whole block has left the viewport, which is what keeps
            two progress bars (or two "Open Edition" buttons) off the screen.
          */}
          <div ref={cardActionRef} data-testid="boarding-action-stub" className="mt-3 lg:mt-5">
            {!hydrated ? (
              // Reserve the CTA's height so the card does not jump when Dexie answers.
              <div
                data-testid="boarding-cta-skeleton"
                aria-hidden
                className="h-12 rounded-full bg-surface-2"
              />
            ) : showPacked && packed ? (
              // T5e — the primary action flips in place: no scrolling below the fold
              // to find the way into the edition you just packed.
              <div className="mt-2">
                {/* One clean status line above the handoff. `flight-ready` is kept
                    as the wrapper test id so existing coverage still finds it, but
                    the duplicate bordered box below the button is gone. */}
                <div data-testid="flight-ready">
                  <p
                    data-testid="packed-summary"
                    role="status"
                    aria-live="polite"
                    aria-atomic="true"
                    className="flex items-start gap-1.5 text-[0.8rem] font-medium leading-snug text-accent"
                  >
                    {/* Issue #23 — no `flex-wrap`: at 375px the checkmark was
                        wrapping onto a line of its own above the status text. The
                        icon now always sits beside the first line. */}
                    <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden />
                    <span>
                      {packed.articleCount}{" "}
                      {plural(packed.articleCount, "story", "stories")} ready offline
                      {packed.status === "partial"
                        ? packed.missingImages !== undefined
                          ? `, ${packed.missingImages} ${plural(packed.missingImages, "photo", "photos")} missing`
                          : ", some photos missing"
                        : ""}
                    </span>
                  </p>
                </div>
                <button
                  type="button"
                  data-testid="open-edition"
                  onClick={handleOpenEdition}
                  className="mt-1.5 inline-flex w-full items-center justify-center gap-2 rounded-full bg-accent-solid px-5 py-3 text-sm font-semibold text-accent-solid-ink transition-opacity hover:opacity-90"
                >
                  Start reading
                  <ArrowRight className="size-4" aria-hidden />
                </button>
                <button
                  type="button"
                  data-testid="repack"
                  onClick={handleRepack}
                  className="mt-0.5 inline-flex min-h-11 w-full items-center justify-center rounded-full px-5 py-2 text-[0.78rem] font-medium text-muted underline underline-offset-4 transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  Download a fresh copy
                </button>
              </div>
            ) : (
              <>
                {/* Issue — pack progress in view: the replace reassurance is
                    hidden while packing (exactly like the estimate above it), so
                    the live progress bar never gets pushed behind the tab bar. */}
                {!isPacking && replacing && (
                  <p
                    data-testid="replace-reassurance"
                    className="mb-2 text-center text-[0.78rem] leading-relaxed text-muted"
                  >
                    Replaces your downloaded stories. Bookmarks and highlights stay.
                  </p>
                )}
                {/* Issue — pack progress in view: while packing, the disabled
                    `Downloading…` CTA and Cancel share ONE row (no stacked second
                    line), so the progress bar and its status stay on screen. */}
                {isPacking ? (
                  <div className="mt-2 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handlePack()}
                      disabled
                      className="relative inline-flex min-h-11 flex-1 items-center justify-center gap-2 overflow-hidden rounded-full bg-ink px-4 text-sm font-semibold text-canvas disabled:cursor-progress"
                    >
                      {/* The button fills up as the download goes, so it never
                          looks like a dead grey control. */}
                      <span
                        aria-hidden
                        data-testid="pack-button-fill"
                        className="absolute inset-y-0 left-0 bg-canvas/25 transition-[width] duration-300 motion-reduce:transition-none"
                        style={{ width: `${progress ? progressPercent(progress) : 0}%` }}
                      />
                      <Loader2 className="relative size-4 animate-spin" aria-hidden />
                      <span className="relative tabular-nums">
                        Downloading… {progress ? progressPercent(progress) : 0}%
                      </span>
                    </button>
                    {/* Issue — mid-pack cancel: a real, quiet stop beside the
                        disabled CTA, so a traveller on slow Wi-Fi is never
                        trapped waiting for a download they no longer want. */}
                    <button
                      type="button"
                      data-testid="pack-cancel"
                      onClick={handleCancelPack}
                      className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-full border border-line bg-surface px-4 text-sm font-semibold text-ink transition-colors hover:text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => void handlePack()}
                      disabled={selectedCount === 0 || !isOnline}
                      className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-accent-solid px-5 text-base font-bold text-accent-solid-ink transition hover:opacity-90 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      <Download className="size-5" aria-hidden />
                      {replacing ? "Download a fresh copy" : "Download to read offline"}
                    </button>
                    <p className="mt-2 text-center text-[0.8rem] leading-snug text-muted">
                {estimate && (estimate.stories > 0 || feedsUnsized) && (
                  <span
                    data-testid="pack-estimate"
                    className="inline"
                  >
                      {estimate.stories > 0 && (
                        <>
                          About {estimate.stories}{" "}
                          {plural(estimate.stories, "story", "stories")},{" "}
                          {formatBytes(estimate.bytes)}
                        </>
                      )}
                      {feedsUnsized
                        ? estimate.stories > 0
                          ? ", plus My Feeds"
                          : "Stories from My Feeds"
                        : ""}
                      {estimate.cappedByBytes ? ", 45 MB cap" : ""}
                      {imageMode === "lite" ? ", text only" : ""}
                      {imageMode === "fewer" ? ", fewer photos" : ""}
                  </span>
                )}
                    </p>
                  </>
                )}

                {!isOnline && (
                  <p
                    data-testid="offline-pack-hint"
                    className="mt-2 flex items-start gap-1.5 text-[0.78rem] leading-relaxed text-muted"
                  >
                    <WifiOff className="mt-0.5 size-3.5 shrink-0 text-accent" aria-hidden />
                    {simulatedOffline
                      ? "Simulated airplane mode is on — turn it off to download a fresh copy."
                      : "You are offline — reconnect to download a fresh copy."}
                  </p>
                )}
              </>
            )}

            {/* Issue — mid-pack cancel: one quiet line, visible in both the idle
                and ready cards, and never styled like a failure. */}
            {cancelledNotice && !isPacking && (
              <p
                role="status"
                aria-live="polite"
                data-testid="pack-cancelled"
                className="mt-2 text-[0.78rem] leading-relaxed text-muted"
              >
                {cancelledNotice}
              </p>
            )}

            {/*
              T20b — the flight-path track.
              The horizontal bar became the flight itself: ONLINE on the left,
              OFFLINE on the right, and a small plane gliding along a dotted route
              as topics download and images verify. The whole row is decorative —
              `pack-status` stays the single announced narration — while the
              container keeps the `progressbar` role and value for assistive tech
              and for the existing single-progress contract.
            */}
            {isPacking && progress && (
              <div
                role="progressbar"
                aria-label="Download progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progressPercent(progress)}
                data-testid="pack-progress"
                data-progress={progressPercent(progress)}
                className="mt-3 flex w-full items-center"
              >
                <div aria-hidden="true" className="flex w-full min-w-0 items-center gap-2">
                  <span
                    data-testid="flight-path-online"
                    className="shrink-0 text-[0.75rem] font-semibold tracking-[0.12em] text-muted"
                  >
                    ONLINE
                  </span>
                  <div data-testid="flight-path" className="flight-path min-w-0 flex-1">
                    <span className="flight-path-line" />
                    <span
                      data-testid="flight-path-trail"
                      className="flight-path-trail"
                      style={{ width: `${progressPercent(progress)}%` }}
                    />
                    <span
                      data-testid="flight-path-plane"
                      className="flight-path-plane"
                      style={{ left: `${progressPercent(progress)}%` }}
                    >
                      {/* Lucide's takeoff icon already climbs to the right, which
                          is the direction of travel — rotating it would nose-dive. */}
                      <PlaneTakeoff className="size-4" strokeWidth={2.25} />
                    </span>
                  </div>
                  <span
                    data-testid="flight-path-offline"
                    className="shrink-0 text-[0.75rem] font-semibold tracking-[0.12em] text-muted"
                  >
                    OFFLINE
                  </span>
                </div>
              </div>
            )}

            {/* Hidden from screen readers: `pack-status` below already says it. */}
            {isPacking && progress && (
              <p
                aria-hidden
                data-testid="pack-detail"
                className="mt-1.5 text-center text-[0.82rem] leading-snug tabular-nums text-muted"
              >
                {packDetail(progress)}
              </p>
            )}

            {/* While the edition is ready, the summary above the handoff is the one
                status line; this live region only narrates packing and failures.
                T20: at idle there is nothing to say, so it is not painted at all.
                Issue fix: technical progress ("Downloading photos — 60/115")
                is not traveller-facing and got clipped behind the tab bar on a
                phone, so it now stays `sr-only` while packing — the flight path
                and dock carry the visible progress — and only failures paint. */}
            {!showPacked && message && (
              <p
                aria-live="polite"
                data-testid="pack-status"
                className={
                  state === "error"
                    ? "mt-3 text-[0.82rem] leading-relaxed text-accent"
                    : "sr-only text-[0.82rem] leading-relaxed text-muted"
                }
              >
                {message}
              </p>
            )}
          </div>

          {/*
            T15a-b — one disclosure, below the primary action.
            The traveller's path stays Topics → Reading time → Pack for flight;
            Text only is maintenance, not configuration, so it waits here until
            asked for. T18c-b: the storage meter and its clear control moved into
            the ⚙ sheet's Storage section, so `#preflight` stays a packing card.
          */}
          <div className="mt-3 border-t border-line pt-1">
            <button
              type="button"
              data-testid="more-options-toggle"
              aria-expanded={showOptions}
              aria-controls="more-options-region"
              onClick={() => setShowOptions((open) => !open)}
              className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl px-1 text-left text-[0.82rem] font-semibold text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <span>More options</span>
              <ChevronDown
                aria-hidden
                className={`size-4 shrink-0 transition-transform ${showOptions ? "rotate-180" : ""}`}
              />
            </button>

            {showOptions && (
              <div
                id="more-options-region"
                data-testid="more-options-region"
                className="mt-3 space-y-4"
              >
                <ToggleRow
                  checked={imageMode === "fewer"}
                  label="Fewer photos"
                  title="Fewer photos"
                  description="Up to 6 per story, for a quicker download."
                  rowTestId="fewer-photos-row"
                  className="rounded-2xl border border-line bg-surface-2/60"
                  onChange={() => handleImageMode("fewer")}
                />

                <ToggleRow
                  checked={imageMode === "lite"}
                  label="Text only"
                  title="Text only"
                  description="Skip photos when airport Wi-Fi is slow."
                  rowTestId="image-lite-row"
                  className="rounded-2xl border border-line bg-surface-2/60"
                  onChange={() => handleImageMode("lite")}
                />

                <button
                  type="button"
                  data-testid="open-my-feeds"
                  onClick={() => setMyFeedsOpen(true)}
                  className="flex min-h-11 w-full items-center justify-between gap-2 rounded-2xl border border-line bg-surface px-3 py-2 text-left transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Rss className="size-4 shrink-0 text-accent" aria-hidden />
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-ink">
                        My Feeds
                      </span>
                      <span className="block text-[0.75rem] leading-relaxed text-muted">
                        Add your own RSS or Atom feeds.
                      </span>
                    </span>
                  </span>
                  <ChevronDown
                    aria-hidden
                    className="size-4 shrink-0 -rotate-90 text-muted"
                  />
                </button>

                <div className="rounded-2xl border border-line bg-surface-2/40 p-4">
                  <h3 className="font-serif text-base font-semibold">How downloading works</h3>
                  <ul className="mt-3 space-y-3">
                    {FEATURES.map(({ icon: Icon, title, copy }) => (
                      <li key={title} className="flex gap-3">
                        <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-xl bg-surface text-accent">
                          <Icon className="size-3.5" aria-hidden />
                        </span>
                        <div>
                          <p className="text-sm font-semibold">{title}</p>
                          <p className="mt-0.5 text-[0.82rem] leading-relaxed text-muted">{copy}</p>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            )}
          </div>
        </div>
        </div>

        <div className="mt-2.5 lg:mt-10">
        {/*
          Issue — "Peek inside before packing". Three real stories from the
          selected topics, painted straight from `index.json` (no topic file or
          image is requested until the traveller opens one). A sample opens in the
          real reader with a download footer.
        */}
        {hydrated && (
          <SamplePreview
            samples={sampleBlock}
            // Image-lite / Text only and airplane mode fetch zero sample photos:
            // a thumbnail must never be a live network request while offline.
            showImages={imageMode !== "lite" && isOnline && !simulatedOffline}
            loading={previewLoading}
            canFetch={previewCanFetch}
            collapsed={previewCollapsed}
            expanded={previewExpanded}
            openingId={previewOpeningId}
            error={previewError}
            onToggle={() => setPreviewExpanded((open) => !open)}
            onFetch={() => void loadFallbackSamples()}
            onOpen={openPreview}
          />
        )}
        </div>
      </section>

      {previewOpen && previewStory && (
        <ArticleReader
          key={previewStory.article.id}
          story={previewStory}
          stories={[previewStory]}
          onClose={closePreview}
          onNavigate={() => {}}
          onStoryPatch={noopPreviewPatch}
          preview
          shared={previewShared}
          onDownloadForFlight={() => {
            closePreview();
            void handlePack();
          }}
        />
      )}

      {/*
        T17 — the iOS install tip waits until there is an edition worth losing.
        On a first visit it used to sit above the boarding card and push the
        Pack button past the fold; now it follows the card and only appears once
        something is packed (it stays unconditional in the Saved tab).
      */}
      {packed && <IosInstallTip surface="preflight" />}

      {/* Leaving the page would stop a running download, so the links wait. */}
      {!isPacking && <GuideLinks />}

      {/*
        T15b — the sticky pack dock.

        A pack can take a while on airport Wi-Fi, and the boarding card is tall
        enough that the verified handoff can finish well out of view. This dock
        floats just above the tab bar for the whole pack: it reports the live
        stage while downloading and flips in place to the "Open Edition →"
        handoff once the edition is verified. It deliberately renders only after
        a pack started *here* (session state), so a returning traveller with an
        older edition on the device gets the calm card instead of a floating CTA.
      */}
      {showDock && (
        <div
          data-testid="sticky-pack-dock"
          data-dock-state={showPacked ? "ready" : "packing"}
          className="pointer-events-none fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom,0px)+5.25rem)] z-20 lg:bottom-6"
        >
          <div className="mx-auto w-full max-w-2xl px-5 md:px-8">
            {showPacked && packed ? (
              <div
                role="status"
                aria-live="polite"
                aria-atomic="true"
                data-testid="dock-ready"
                className="flex items-center gap-2 rounded-2xl bg-ink px-3 py-2 text-canvas shadow-[0_14px_34px_-14px_rgba(0,0,0,0.6)]"
              >
                <CheckCircle2 className="size-4 shrink-0" aria-hidden />
                <p className="min-w-0 flex-1 text-[0.78rem] leading-tight font-semibold">
                  {packed.articleCount}{" "}
                  {plural(packed.articleCount, "story", "stories")} offline
                </p>
                <button
                  type="button"
                  data-testid="dock-open-edition"
                  onClick={handleOpenEdition}
                  className="pointer-events-auto inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full bg-accent-solid px-4 text-[0.8rem] font-semibold text-accent-solid-ink transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  Start reading
                  <ArrowRight className="size-4" aria-hidden />
                </button>
              </div>
            ) : (
              // The dock mirrors the card's live stage as a glance target, and
              // carries its own Cancel so a long download can be stopped from
              // wherever the card was scrolled to. The card's `pack-status`
              // remains the single announced narration.
              <div
                data-testid="dock-packing"
                className="flex items-center gap-2 rounded-2xl bg-ink px-3 py-2 text-canvas shadow-[0_14px_34px_-14px_rgba(0,0,0,0.6)]"
              >
                <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
                <p
                  data-testid="dock-packing-label"
                  className="min-w-0 flex-1 truncate text-[0.78rem] leading-tight font-semibold"
                >
                  {dockPackingLabel(progress)}
                </p>
                <span
                  aria-hidden
                  className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-canvas/25"
                >
                  <span
                    className="block h-full rounded-full bg-accent-solid transition-[width] duration-300"
                    style={{ width: `${progress ? progressPercent(progress) : 4}%` }}
                  />
                </span>
                <button
                  type="button"
                  data-testid="dock-pack-cancel"
                  onClick={handleCancelPack}
                  className="pointer-events-auto inline-flex min-h-11 shrink-0 items-center rounded-full border border-canvas/30 px-3 text-[0.78rem] font-semibold text-canvas transition-colors hover:bg-canvas/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      <MyFeedsModal
        open={myFeedsOpen}
        onOpen={() => setMyFeedsOpen(true)}
        onClose={() => setMyFeedsOpen(false)}
      />
    </>
  );
}

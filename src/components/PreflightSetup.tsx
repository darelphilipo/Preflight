import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Clock3,
  HardDrive,
  ImageOff,
  Loader2,
  PlaneTakeoff,
  ShieldCheck,
  Trash2,
  WifiOff,
} from "lucide-react";
import {
  db,
  getPreferences,
  setPreference,
  type FlightMinutes,
  type ImageMode,
} from "../db/preflightDb";
import { trackEvent } from "../lib/analytics";
import { formatBytes } from "../lib/format";
import { clearCachedEdition } from "../lib/localData";
import {
  MAX_PACK_BYTES,
  estimatePack,
  fetchCatalogIndex,
  packEdition,
  type CatalogIndex,
  type PackProgress,
  type PackResult,
} from "../lib/flightPacker";
import {
  setSimulatedOffline,
  useOnlineStatus,
  useSimulatedOffline,
} from "../lib/useOnlineStatus";
import IosInstallTip from "./IosInstallTip";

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
 * now offers exactly one path: Topics → Flight length → Pack for flight.
 * The `vibe_selected` analytics event is gone with them; the catalog-slug
 * preset idea lives on in `ADR-026` only as history.
 */

const FEATURES = [
  {
    icon: Clock3,
    title: "Flight-length editions",
    copy: "One, three or six-plus hours of reading, sized at roughly 11,000 words per hour.",
  },
  {
    icon: ImageOff,
    title: "Image-lite packing",
    copy: "Drop to text-first packing when the airport Wi-Fi is crawling.",
  },
  {
    icon: ShieldCheck,
    title: "45 MB flight-safe cap",
    copy: "A hard ceiling keeps the edition comfortably inside mobile browser storage.",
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

type PackState = "idle" | "packing" | "done" | "error";

/** T5e: what the primary CTA needs to know about the edition on the device. */
type PackedEdition = {
  articleCount: number;
  totalBytes: number;
  status: "ready" | "partial";
};

type PreflightSetupProps = {
  /** T3b: hand the packed edition to Mode 2 (the Edition tab). */
  onOpenMagazine?: () => void;
};

/**
 * A quiet switch whose whole row is the thumb target (T14a).
 *
 * The visual track stays compact (44 x 24), but a 24px-tall control alone is a
 * miss in a boarding queue, so the row itself is the button: the title and its
 * one-line explanation are both inside the tap target, and the switch keeps its
 * accessible name and state.
 */
function ToggleRow({
  checked,
  label,
  title,
  description,
  rowTestId,
  testId,
  className,
  onChange,
}: {
  checked: boolean;
  /** The accessible name of the switch itself. */
  label: string;
  title: string;
  description: string;
  rowTestId: string;
  testId?: string;
  className: string;
  onChange: () => void;
}) {
  return (
    <div data-testid={rowTestId}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        data-testid={testId}
        onClick={onChange}
        className={`flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent active:bg-surface-2 ${className}`}
      >
        <span className="min-w-0">
          <span className="block text-sm font-semibold">{title}</span>
          <span className="mt-0.5 block text-[0.78rem] leading-relaxed text-muted">
            {description}
          </span>
        </span>
        <span
          aria-hidden
          className={`relative h-6 w-11 shrink-0 rounded-full border transition-colors ${
            checked ? "border-accent/60 bg-accent/80" : "border-line bg-surface-2"
          }`}
        >
          <span
            className={`absolute top-0.5 size-4.5 rounded-full bg-canvas shadow-sm transition-[left] ${
              checked ? "left-[1.45rem]" : "left-0.5"
            }`}
          />
        </span>
      </button>
    </div>
  );
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

/**
 * T17b — one short word per chapter chip.
 *
 * The editorial chapter titles (`Culture, Art & History`, `Travel & Light
 * Breaks`) measure almost twice as wide as a chip needs to be, and at 390px
 * that is a whole extra pill row between the hero and **Pack for flight**. The
 * classification slug is stable, so one map keeps each chip to a thumb-friendly
 * couple of words; the long title stays the chip's accessible name.
 */
const TOPIC_SHORT_NAMES: Record<string, string> = {
  longreads: "Longreads",
  world: "World",
  business: "Business",
  tech: "Tech",
  science: "Science",
  culture: "Culture",
  sports: "Sports",
  breaks: "Travel",
  indie: "Indie",
  visuals: "Visuals",
  curiosity: "Curiosity",
};

function shortTopicName(topic: { id: string; name: string }): string {
  const known = TOPIC_SHORT_NAMES[topic.id];
  if (known) return known;

  // An unknown chapter keeps its first clause when that still reads as a word,
  // otherwise the full title: a chip must never become unreadable shorthand.
  const firstClause = topic.name.split(/\s*(?:&|,)\s*/)[0].trim();
  return firstClause.length >= 4 ? firstClause : topic.name;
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
        ? `Verifying images offline — ${progress.verifiedImageCount}/${progress.imagesTotal}`
        : "Checking for images…";
    case "saving":
      return "Saving your edition…";
    case "done":
      return "Edition saved.";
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
  if (!progress) return "Packing…";

  switch (progress.phase) {
    case "catalog":
      return "Packing… checking the catalog";
    case "topics":
      return progress.topicsTotal > 0
        ? `Packing… ${progress.topicsDone}/${progress.topicsTotal} topics`
        : "Packing…";
    case "images":
      return progress.imagesTotal > 0
        ? `Verifying images ${progress.imagesDone}/${progress.imagesTotal}`
        : "Verifying images…";
    case "saving":
      return "Saving your edition…";
    case "done":
      return "Edition saved.";
  }
}

/** Coarse percentage for the progress bar; phases are weighted by real work. */
function progressPercent(progress: PackProgress): number {
  switch (progress.phase) {
    case "catalog":
      return 4;
    case "topics":
      return progress.topicsTotal > 0
        ? 4 + Math.round((progress.topicsDone / progress.topicsTotal) * 46)
        : 8;
    case "images":
      return progress.imagesTotal > 0
        ? 50 + Math.round((progress.imagesDone / progress.imagesTotal) * 45)
        : 70;
    case "saving":
      return 97;
    case "done":
      return 100;
  }
}

export default function PreflightSetup({ onOpenMagazine }: PreflightSetupProps) {
  const isOnline = useOnlineStatus();
  const simulatedOffline = useSimulatedOffline();
  const [catalog, setCatalog] = useState<CatalogIndex | null>(null);
  const [catalogFailed, setCatalogFailed] = useState(false);
  const [selectedTopics, setSelectedTopics] = useState<string[]>([]);
  const [flightMinutes, setFlightMinutes] = useState<FlightMinutes>(60);
  const [imageMode, setImageMode] = useState<ImageMode>("full");
  const [state, setState] = useState<PackState>("idle");
  const [message, setMessage] = useState("Ready when you are.");
  const [progress, setProgress] = useState<PackProgress | null>(null);
  const [result, setResult] = useState<PackResult | null>(null);
  // T5e: the edition currently on the device, and whether the traveller has
  // touched a choice since it was packed. Together they decide whether the
  // primary action reads "Open Edition →" or "Pack for flight".
  const [packed, setPacked] = useState<PackedEdition | null>(null);
  const [dirty, setDirty] = useState(false);
  const [storedBytes, setStoredBytes] = useState(0);
  // Issue fix: the card used to paint `1h` / **Pack for flight** from its
  // defaults for a frame before Dexie answered, even when a saved 3h choice and
  // a packed edition were already on the device. Nothing that depends on stored
  // state renders until both reads settle.
  const [hydrated, setHydrated] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearMessage, setClearMessage] = useState<string | null>(null);
  // Clearing a packed edition is destructive, so it takes a second tap. The
  // timer disarms the confirm if the traveller walks away mid-thought.
  const [confirmingClear, setConfirmingClear] = useState(false);
  const clearConfirmTimer = useRef<number | null>(null);
  // T15a-b: the card keeps the one path (Topics → Flight length → Pack) and
  // parks everything technical behind a single disclosure. It is deliberately
  // session-only: a reload should show the calm card again, not a settings wall.
  const [showOptions, setShowOptions] = useState(false);
  // T17: the landing view shows six topics and folds the rest, so it fits one
  // phone screen. Session-only, like the options disclosure: a reload returns
  // to the calm first-visit view.
  const [showAllTopics, setShowAllTopics] = useState(false);
  // T15b: the sticky dock is armed by an actual pack on this screen and stays
  // armed until the edition is cleared, so a reload that merely finds an older
  // edition on the device shows the calm card, not a floating "Open Edition".
  const [dockArmed, setDockArmed] = useState(false);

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
    Promise.all([fetchCatalogIndex(), getPreferences()])
      .then(([index, prefs]) => {
        if (cancelled) return;

        const available = (index.topics ?? []).map((topic) => topic.id);
        // T17: a first visit lights the six primary topics, not the whole
        // catalog — the card must fit one phone screen, and `+ N more` is right
        // there if the traveller wants the rest. A saved list is honoured
        // verbatim, so returning choices are never dropped.
        const saved = prefs.selectedTopics.filter((id) => available.includes(id));

        setCatalog(index);
        setSelectedTopics(
          saved.length > 0 ? saved : available.slice(0, COMPACT_TOPIC_COUNT)
        );
        setFlightMinutes(prefs.flightMinutes);
        setImageMode(prefs.imageMode);
      })
      .catch(() => {
        if (!cancelled) setCatalogFailed(true);
      })
      .finally(settle);

    // The meter must reflect the edition already on the device before any pack.
    db.editions
      .orderBy("packedAt")
      .last()
      .then((edition) => {
        if (cancelled) return;
        setStoredBytes(edition?.totalBytes ?? 0);

        // A returning traveller who never changes a choice gets "Open Edition →"
        // straight away instead of being asked to pack the same flight again.
        if (edition && (edition.status === "ready" || edition.status === "partial")) {
          setPacked({
            articleCount: edition.articleCount,
            totalBytes: edition.totalBytes,
            status: edition.status,
          });
        }
      })
      .catch(() => {
        // A missing database just means the meter starts at zero.
      })
      .finally(settle);

    return () => {
      cancelled = true;
    };
  }, []);

  const handleTopicToggle = useCallback(
    (topicId: string) => {
      const next = selectedTopics.includes(topicId)
        ? selectedTopics.filter((id) => id !== topicId)
        : [...selectedTopics, topicId];

      setSelectedTopics(next);
      setDirty(true);
      void setPreference("selectedTopics", next).catch(() => {});
      void trackEvent("topics_selected", {
        count: next.length,
        topicIds: next.join(","),
      });
    },
    [selectedTopics]
  );

  // T15a: the Flight Mood presets and `handleVibe` were removed — the topic
  // chips are the only selection control on the card now.
  const handleFlightLength = useCallback((minutes: FlightMinutes) => {
    setFlightMinutes(minutes);
    setDirty(true);
    void setPreference("flightMinutes", minutes).catch(() => {});
    void trackEvent("flight_length_changed", { minutes });
  }, []);

  const handleImageMode = useCallback(() => {
    const next: ImageMode = imageMode === "lite" ? "full" : "lite";
    setImageMode(next);
    setDirty(true);
    void setPreference("imageMode", next).catch(() => {});
    void trackEvent("image_mode_changed", { imageMode: next });
  }, [imageMode]);

  const handleSimulateOffline = useCallback(() => {
    const next = !simulatedOffline;
    setSimulatedOffline(next);
    // Queued after the switch flips, so the event itself is marked offline —
    // exactly how the app records real airplane-mode usage.
    void trackEvent("offline_simulated", { enabled: next });
  }, [simulatedOffline]);

  // T5e: one CTA for both paths — a fresh pack and an edition already on the
  // device — so the traveller never hunts below the fold for "Open".
  const handleOpenEdition = useCallback(() => {
    if (!packed) return;
    void trackEvent("magazine_opened", {
      articleCount: packed.articleCount,
      flightMinutes,
    });
    onOpenMagazine?.();
  }, [packed, flightMinutes, onOpenMagazine]);

  // Repack is deliberately quiet: it only reverts the primary action, it never
  // starts a download on its own (changing a choice does the same thing).
  const handleRepack = useCallback(() => {
    setDirty(true);
  }, []);

  // T17: the `+ N more` chip is a discovery aid, not a packing choice, so it
  // emits its own receipt (how many topics there are — never which were shown).
  const handleTopicsToggle = useCallback(() => {
    const expanded = !showAllTopics;
    setShowAllTopics(expanded);
    void trackEvent("topic_list_toggled", {
      expanded,
      total: catalog?.topics.length ?? 0,
    });
  }, [showAllTopics, catalog]);

  // A confirm prompt must never outlive the card; cleanup also keeps a
  // navigation from firing a setState on an unmounted component.
  useEffect(() => {
    return () => {
      if (clearConfirmTimer.current) window.clearTimeout(clearConfirmTimer.current);
    };
  }, []);

  const disarmClearEdition = useCallback(() => {
    if (clearConfirmTimer.current) window.clearTimeout(clearConfirmTimer.current);
    clearConfirmTimer.current = null;
    setConfirmingClear(false);
  }, []);

  const armClearEdition = useCallback(() => {
    setConfirmingClear(true);
    if (clearConfirmTimer.current) window.clearTimeout(clearConfirmTimer.current);
    clearConfirmTimer.current = window.setTimeout(() => setConfirmingClear(false), 5_000);
  }, []);

  const handleClearEdition = useCallback(async () => {
    if (clearing) return;
    disarmClearEdition();
    setClearing(true);

    try {
      const { freedBytes, keptBookmarks } = await clearCachedEdition();

      setStoredBytes(0);
      setResult(null);
      setPacked(null);
      setDirty(false);
      setProgress(null);
      setState("idle");
      // T15b: nothing is on the device any more, so the dock has nothing to offer.
      setDockArmed(false);
      setMessage("Ready when you are.");
      setClearMessage(
        freedBytes > 0
          ? `Freed ${formatBytes(freedBytes)} — ${
              keptBookmarks > 0
                ? `${keptBookmarks} ${plural(keptBookmarks, "bookmark", "bookmarks")} and your saved links kept.`
                : "your saved links are untouched."
            }`
          : "Nothing cached to clear."
      );

      void trackEvent("cache_cleared", {
        scope: "edition",
        freedBytes,
        keptBookmarks,
      });
    } catch {
      setClearMessage("Could not clear the cached edition on this device.");
    } finally {
      setClearing(false);
    }
  }, [clearing, disarmClearEdition]);

  const handlePack = useCallback(async () => {
    if (state === "packing" || selectedTopics.length === 0) return;
    if (!isOnline) {
      setMessage("Reconnect to pack a new edition.");
      return;
    }

    setState("packing");
    setResult(null);
    setProgress(null);
    // T15b: a pack the traveller started on this screen earns the sticky dock,
    // so the finished handoff is reachable from wherever they scrolled to.
    setDockArmed(true);
    // Any "Freed …" receipt belongs to the last clear, not this pack. Remove it
    // the moment a new download starts so two status lines never compete.
    setClearMessage(null);
    disarmClearEdition();
    setMessage("Preparing your edition…");

    try {
      const outcome = await packEdition({
        // Explicit inputs: a tap is never lost to a stale preference read.
        topicIds: selectedTopics,
        flightMinutes,
        imageMode,
        onProgress: (update) => {
          setProgress(update);
          setMessage(progressMessage(update));
        },
      });

      setResult(outcome);
      setStoredBytes(outcome.totalBytes);

      // T5e: a readable edition flips the primary CTA in place. A failed pack
      // keeps "Pack for flight" so the traveller can simply try again.
      if (outcome.status === "ready" || outcome.status === "partial") {
        setPacked({
          articleCount: outcome.articleCount,
          totalBytes: outcome.totalBytes,
          status: outcome.status,
        });
        setDirty(false);
      } else {
        setPacked(null);
      }

      setState(outcome.status === "failed" ? "error" : "done");
      setMessage(
        outcome.status === "ready"
          ? `Edition saved — ${outcome.articleCount} ${plural(
              outcome.articleCount,
              "story",
              "stories"
            )} on this device.`
          : outcome.status === "partial"
            ? "Edition saved — every article still reads offline."
            : "Nothing could be packed — no story made it into this edition. Try again on Wi-Fi."
      );
    } catch (error) {
      setState("error");
      setMessage(error instanceof Error ? error.message : "Could not pack this edition.");
    }
  }, [state, selectedTopics, flightMinutes, imageMode, isOnline, disarmClearEdition]);

  /**
   * T5d — the pre-pack estimate.
   *
   * Built from the catalog index alone (per-topic counts + bytes), so the card
   * can answer "how much will this flight cost me?" before one story payload is
   * fetched. `imageShare` is the build's own image fraction, which is what lets
   * an Image-lite flight promise a smaller download.
   */
  const estimate = useMemo(() => {
    if (!catalog || selectedTopics.length === 0) return null;

    const chosen = catalog.topics.filter((topic) => selectedTopics.includes(topic.id));
    const totalBytes = catalog.topics.reduce(
      (sum, topic) => sum + Math.max(0, topic.estimatedBytes || 0),
      0
    );
    const imageShare =
      catalog.totalImagesBytes && totalBytes > 0
        ? Math.min(1, catalog.totalImagesBytes / totalBytes)
        : 0;

    return estimatePack(chosen, flightMinutes, { imageMode, imageShare });
  }, [catalog, selectedTopics, flightMinutes, imageMode]);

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

  const catalogSummary = catalog
    ? `${catalog.topics.length} ${plural(
        catalog.topics.length,
        "topic",
        "topics"
      )} · ${catalog.totalArticles} ${plural(
        catalog.totalArticles,
        "story",
        "stories"
      )} available`
    : catalogFailed
      ? "Catalog unavailable — reconnect to pack."
      : "Reading the catalog…";

  // T17: six primary topics, plus any selected topic outside them, so a saved
  // choice is never hidden behind the fold. `+ N more` reveals the rest inline.
  const topics = catalog?.topics ?? [];
  const visibleTopics = useMemo(() => {
    if (showAllTopics) return topics;

    const primary = topics.slice(0, COMPACT_TOPIC_COUNT);
    const pinned = topics.filter(
      (topic) => !primary.includes(topic) && selectedTopics.includes(topic.id)
    );
    return [...primary, ...pinned];
  }, [showAllTopics, topics, selectedTopics]);
  const hiddenTopicCount = topics.length - visibleTopics.length;

  const isPacking = state === "packing";
  const usedBytes = progress?.totalBytes || result?.totalBytes || storedBytes;
  const storagePercent = Math.min(100, Math.round((usedBytes / MAX_PACK_BYTES) * 100));
  const missingImages = result ? result.totalImages - result.verifiedImageCount : 0;
  // A choice change (or Repack) retires the CTA until the next verified pack.
  // Wait until the catalog read has settled too: otherwise a returning traveller
  // sees "Flight ready …" beside "Reading the catalog…" for a frame, which reads
  // like two contradictory states.
  const catalogSettled = catalog !== null || catalogFailed;
  const showPacked = !isPacking && !dirty && packed !== null && catalogSettled;
  // T15b: while packing the dock is progress; once verified it is the handoff.
  // A choice change (dirty), a clear, or leaving for #edition retires it.
  const showDock = dockArmed && (isPacking || showPacked);

  return (
    <section aria-labelledby="preflight-heading" className="space-y-3">
      <div>
        <h1
          id="preflight-heading"
          className="font-serif text-[1.65rem] leading-[1.08] font-semibold tracking-tight text-balance"
        >
          Offline reading for your flight.
        </h1>
        <p className="mt-1 text-[0.9rem] leading-snug text-muted">
          Pick topics, tap Pack once, and read full articles &amp; photos in airplane mode.
        </p>
      </div>

      <div className="rounded-card border border-line bg-surface p-3.5">
        {/*
          T17b — the `3 HOURS` pill is gone: the `1h | 3h | 6h+` segment right
          below already states the choice, so the header is one line of context
          (and the card wins back the height).
        */}
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
          <h2 className="font-serif text-[1.05rem] font-semibold">Boarding card</h2>
          <p
            data-testid="catalog-summary"
            className="text-[0.78rem] leading-relaxed text-muted"
          >
            {catalogSummary}
          </p>
        </div>

        <fieldset className="mt-2.5 min-w-0 border-0 p-0">
          <legend className="eyebrow">Topics</legend>
          <div className="mt-1.5 flex flex-wrap gap-1.5" data-testid="topic-pills">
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
                  className={`inline-flex min-h-11 items-center gap-1.5 rounded-full border px-2.5 text-[0.8rem] font-medium transition-colors ${
                    active
                      ? "border-accent/50 bg-accent/10 text-ink"
                      : "border-line bg-surface text-muted hover:bg-surface-2 hover:text-ink"
                  }`}
                >
                  <span>{shortName}</span>
                  <span
                    aria-hidden
                    className={`rounded-full px-1 py-0.5 text-[0.75rem] font-semibold tabular-nums ${
                      active ? "bg-accent/15 text-accent" : "bg-surface-2 text-muted"
                    }`}
                  >
                    {topic.articleCount}
                  </span>
                </button>
              );
            })}
            {topics.length > COMPACT_TOPIC_COUNT && (
              <button
                type="button"
                data-testid="topics-toggle"
                aria-expanded={showAllTopics}
                onClick={handleTopicsToggle}
                className="inline-flex min-h-11 items-center rounded-full border border-dashed border-line px-2.5 text-[0.8rem] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                {showAllTopics ? "Fewer topics" : `+ ${hiddenTopicCount} more`}
              </button>
            )}
            {!catalog && (
              <p className="text-[0.82rem] leading-relaxed text-muted">
                {catalogFailed
                  ? "Topics will appear once you are back online."
                  : "Loading topics…"}
              </p>
            )}
          </div>
          <p className="mt-1 text-[0.75rem] leading-relaxed text-muted">
            {selectedTopics.length === 0
              ? "Pick at least one topic to pack."
              : `${selectedTopics.length} of ${
                  catalog?.topics.length ?? 0
                } ${plural(catalog?.topics.length ?? 0, "topic", "topics")} selected`}
          </p>
        </fieldset>

        <fieldset className="mt-2.5 min-w-0 border-0 p-0">
          <legend className="eyebrow">Flight length</legend>
          <div className="mt-1.5 grid grid-cols-3 gap-2">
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
                  className={`min-h-11 rounded-xl border text-sm font-semibold transition-colors ${
                    active
                      ? "border-accent-solid bg-accent-solid text-accent-solid-ink shadow-sm"
                      : "border-line bg-surface text-muted hover:bg-surface-2 hover:text-ink"
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </fieldset>

        {!hydrated ? (
          // Reserve the CTA's height so the card does not jump when Dexie answers.
          <div
            data-testid="boarding-cta-skeleton"
            aria-hidden
            className="mt-2.5 h-11 rounded-full bg-surface-2/70"
          />
        ) : showPacked && packed ? (
          // T5e — the primary action flips in place: no scrolling below the fold
          // to find the way into the edition you just packed.
          <div className="mt-2.5">
            <p
              data-testid="packed-summary"
              className="flex flex-wrap items-center gap-x-1.5 text-[0.8rem] font-medium leading-relaxed text-accent"
            >
              <CheckCircle2 className="size-4 shrink-0" aria-hidden />
              <span>
                Flight ready · {packed.articleCount}{" "}
                {plural(packed.articleCount, "story", "stories")} ·{" "}
                {formatBytes(packed.totalBytes)} offline
              </span>
            </p>
            <button
              type="button"
              data-testid="open-edition"
              onClick={handleOpenEdition}
              className="mt-2 inline-flex w-full items-center justify-center gap-2 rounded-full bg-accent-solid px-5 py-3 text-sm font-semibold text-accent-solid-ink transition-opacity hover:opacity-90"
            >
              Open Edition
              <ArrowRight className="size-4" aria-hidden />
            </button>
            <button
              type="button"
              data-testid="repack"
              onClick={handleRepack}
              className="mt-1 inline-flex min-h-11 w-full items-center justify-center rounded-full px-5 py-2 text-[0.78rem] font-medium text-muted underline underline-offset-4 transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              Repack
            </button>
          </div>
        ) : (
          <>
            {!isPacking && estimate && estimate.stories > 0 && (
              <p
                data-testid="pack-estimate"
                className="mt-2.5 flex flex-wrap items-center gap-x-1.5 text-[0.8rem] leading-relaxed text-muted"
              >
                <HardDrive className="size-3.5 shrink-0" aria-hidden />
                <span>
                  ≈ {estimate.stories}{" "}
                  {plural(estimate.stories, "story", "stories")} ·{" "}
                  {formatBytes(estimate.bytes)}
                  {estimate.cappedByBytes ? " · 45 MB cap" : ""}
                </span>
              </p>
            )}
            <button
              type="button"
              onClick={() => void handlePack()}
              disabled={isPacking || selectedTopics.length === 0 || !isOnline}
              className="mt-2.5 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-full bg-ink px-5 text-sm font-semibold text-canvas transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isPacking ? (
                <Loader2 className="size-4 animate-spin" aria-hidden />
              ) : (
                <PlaneTakeoff className="size-4 -rotate-12" aria-hidden />
              )}
              {isPacking ? "Packing…" : "Pack for flight"}
            </button>

            {!isOnline && (
              <p
                data-testid="offline-pack-hint"
                className="mt-2 flex items-start gap-1.5 text-[0.78rem] leading-relaxed text-muted"
              >
                <WifiOff className="mt-0.5 size-3.5 shrink-0 text-accent" aria-hidden />
                {simulatedOffline
                  ? "Simulated airplane mode is on — turn it off to pack a new edition."
                  : "You are offline — reconnect to pack a new edition."}
              </p>
            )}
          </>
        )}

        {isPacking && progress && (
          <div
            role="progressbar"
            aria-label="Packing progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progressPercent(progress)}
            data-testid="pack-progress"
            className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-surface-2"
          >
            <div
              className="h-full rounded-full bg-accent transition-[width] duration-300"
              style={{ width: `${progressPercent(progress)}%` }}
            />
          </div>
        )}

        <p
          aria-live="polite"
          data-testid="pack-status"
          className={`mt-3 text-[0.82rem] leading-relaxed ${
            state === "error" ? "text-accent" : "text-muted"
          }`}
        >
          {message}
        </p>

        {result && result.status !== "failed" && !dirty && (
          <div
            data-testid="flight-ready"
            className="mt-4 rounded-2xl border border-accent/40 bg-accent/5 p-4"
          >
            <p className="flex items-start gap-2 font-serif text-base font-semibold text-accent">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden />
              {result.status === "ready"
                ? "Flight ready"
                : `Packed with ${missingImages} ${plural(
                    missingImages,
                    "image",
                    "images"
                  )} missing`}
            </p>
            <p className="mt-1 text-[0.82rem] leading-relaxed text-muted">
              {result.articleCount} {plural(result.articleCount, "story", "stories")} ·{" "}
              {result.verifiedImageCount} {plural(result.verifiedImageCount, "image", "images")}{" "}
              verified offline
            </p>
          </div>
        )}

        {/*
          T15a-b — one disclosure, below the primary action.
          The traveller's path stays Topics → Flight length → Pack for flight;
          Image-lite, the storage meter (with its clear control) and the
          offline simulator are maintenance, not configuration, so they wait
          here until asked for.
        */}
        <div className="mt-3 border-t border-line pt-2">
          <button
            type="button"
            data-testid="more-options-toggle"
            aria-expanded={showOptions}
            aria-controls="more-options-region"
            onClick={() => setShowOptions((open) => !open)}
            className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl px-1 text-left text-[0.82rem] font-semibold text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <span>More options &amp; storage</span>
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
                checked={imageMode === "lite"}
                label="Image-lite"
                title="Image-lite"
                description="Text-first packing for slow airport Wi-Fi."
                rowTestId="image-lite-row"
                className="rounded-2xl border border-line bg-surface-2/60"
                onChange={handleImageMode}
              />

              <div
                className="rounded-2xl border border-line bg-surface-2 px-3 py-3 pb-2"
                data-testid="storage-meter"
              >
                <div className="flex items-baseline justify-between gap-3">
                  <p className="flex items-center gap-1.5 text-[0.75rem] font-semibold uppercase tracking-[0.14em] text-muted">
                    <HardDrive className="size-3.5" aria-hidden />
                    Offline storage
                  </p>
                  <p className="text-[0.75rem] font-medium tabular-nums text-muted">
                    {formatBytes(usedBytes)} of {formatBytes(MAX_PACK_BYTES)}
                  </p>
                </div>
                <div
                  className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-surface-2"
                  aria-hidden
                >
                  <div
                    className="h-full rounded-full bg-ink/60 transition-[width] duration-300"
                    style={{ width: `${storagePercent}%` }}
                  />
                </div>

                <div className="mt-3 flex items-center justify-between gap-3">
                  <p className="text-[0.75rem] leading-relaxed text-muted">
                    Bookmarked stories stay on the device when you clear the edition.
                  </p>
                  {confirmingClear ? (
                    <span className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                      <button
                        type="button"
                        data-testid="clear-edition"
                        onClick={() => void handleClearEdition()}
                        disabled={clearing || isPacking}
                        className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-accent bg-accent px-3 py-2 text-[0.75rem] font-semibold text-accent-ink transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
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
                        onClick={disarmClearEdition}
                        className="inline-flex min-h-11 items-center rounded-full px-3 py-2 text-[0.75rem] font-semibold text-muted underline decoration-line underline-offset-4 transition-colors hover:text-ink"
                      >
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      data-testid="clear-edition"
                      onClick={armClearEdition}
                      disabled={clearing || isPacking}
                      className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-2 text-[0.75rem] font-semibold text-muted transition-colors hover:bg-surface-2 hover:text-ink disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {clearing ? (
                        <Loader2 className="size-3.5 animate-spin" aria-hidden />
                      ) : (
                        <Trash2 className="size-3.5" aria-hidden />
                      )}
                      {clearing ? "Clearing…" : "Clear cached edition"}
                    </button>
                  )}
                </div>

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

              <ToggleRow
                checked={simulatedOffline}
                label="Simulate offline"
                title="Simulate offline"
                description="Prove this edition works with the radios off — before you fly."
                rowTestId="simulate-offline-row"
                testId="simulate-offline"
                className="rounded-2xl border border-dashed border-line"
                onChange={handleSimulateOffline}
              />

              <div className="rounded-2xl border border-line bg-surface-2/40 p-4">
                <h3 className="font-serif text-base font-semibold">How packing works</h3>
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

      {/*
        T17 — the iOS install tip waits until there is an edition worth losing.
        On a first visit it used to sit above the boarding card and push the
        Pack button past the fold; now it follows the card and only appears once
        something is packed (it stays unconditional in the Saved tab).
      */}
      {packed && <IosInstallTip surface="preflight" />}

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
          className="pointer-events-none fixed inset-x-0 bottom-[calc(env(safe-area-inset-bottom,0px)+5.25rem)] z-20"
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
                  Open Edition
                  <ArrowRight className="size-4" aria-hidden />
                </button>
              </div>
            ) : (
              // Duplicate of the in-card live region on purpose: this one is a
              // glance target, so it stays out of the accessibility tree and the
              // card's `pack-status` remains the single announced narration.
              <div
                aria-hidden="true"
                data-testid="dock-packing"
                className="flex items-center gap-2 rounded-2xl bg-ink px-3 py-2 text-canvas shadow-[0_14px_34px_-14px_rgba(0,0,0,0.6)]"
              >
                <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
                <p
                  data-testid="dock-packing-label"
                  className="min-w-0 flex-1 text-[0.78rem] leading-tight font-semibold"
                >
                  {dockPackingLabel(progress)}
                </p>
                <span className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-canvas/25">
                  <span
                    className="block h-full rounded-full bg-accent-solid transition-[width] duration-300"
                    style={{ width: `${progress ? progressPercent(progress) : 4}%` }}
                  />
                </span>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

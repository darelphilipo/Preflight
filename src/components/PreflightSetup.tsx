import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Clock3,
  ImageOff,
  Loader2,
  PlaneTakeoff,
  ShieldCheck,
} from "lucide-react";
import { getPreferences, type FlightMinutes, type ImageMode } from "../db/preflightDb";
import {
  fetchCatalogIndex,
  packEdition,
  type CatalogIndex,
  type PackProgress,
  type PackResult,
} from "../lib/flightPacker";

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

const STATS = [
  { value: "45 MB", label: "storage cap" },
  { value: "6 h", label: "max reading" },
  { value: "0", label: "accounts" },
];

type PackState = "idle" | "packing" | "done" | "error";

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

function formatFlightLength(minutes: FlightMinutes): string {
  if (minutes >= 360) return "6+ hours";
  if (minutes >= 180) return "3 hours";
  return "1 hour";
}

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

function resultMessage(result: PackResult): string {
  if (result.status === "ready") {
    return `Flight ready · ${result.articleCount} ${plural(
      result.articleCount,
      "story",
      "stories"
    )} · ${result.verifiedImageCount} ${plural(
      result.verifiedImageCount,
      "image",
      "images"
    )} verified offline`;
  }

  const missing = result.totalImages - result.verifiedImageCount;
  return `Packed with ${missing} ${plural(
    missing,
    "image",
    "images"
  )} missing — every article still reads offline.`;
}

export default function PreflightSetup() {
  const [catalog, setCatalog] = useState<CatalogIndex | null>(null);
  const [catalogFailed, setCatalogFailed] = useState(false);
  const [flightMinutes, setFlightMinutes] = useState<FlightMinutes>(60);
  const [imageMode, setImageMode] = useState<ImageMode>("full");
  const [state, setState] = useState<PackState>("idle");
  const [message, setMessage] = useState("Ready when you are.");

  useEffect(() => {
    let cancelled = false;

    // Reading the catalog also warms the catalog cache, so a second pack works
    // even if the airport Wi-Fi dies between visits.
    Promise.all([fetchCatalogIndex(), getPreferences()])
      .then(([index, prefs]) => {
        if (cancelled) return;
        setCatalog(index);
        setFlightMinutes(prefs.flightMinutes);
        setImageMode(prefs.imageMode);
      })
      .catch(() => {
        if (!cancelled) setCatalogFailed(true);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const handlePack = useCallback(async () => {
    if (state === "packing") return;

    setState("packing");
    setMessage("Preparing your edition…");

    try {
      const prefs = await getPreferences();
      const result = await packEdition({
        topicIds: prefs.selectedTopics,
        flightMinutes: prefs.flightMinutes,
        imageMode: prefs.imageMode,
        onProgress: (progress) => setMessage(progressMessage(progress)),
      });

      setState(result.status === "failed" ? "error" : "done");
      setMessage(resultMessage(result));
    } catch (error) {
      setState("error");
      setMessage(error instanceof Error ? error.message : "Could not pack this edition.");
    }
  }, [state]);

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

  const isPacking = state === "packing";

  return (
    <section aria-labelledby="preflight-heading" className="space-y-6">
      <div>
        <p className="eyebrow">Step 01 · Pre-flight</p>
        <h1
          id="preflight-heading"
          className="mt-2 font-serif text-[2rem] leading-[1.08] font-semibold tracking-tight text-balance"
        >
          Pack a quiet corner of the internet.
        </h1>
        <p className="mt-3 text-[0.95rem] leading-relaxed text-muted">
          Pick your topics and a flight length. Preflight compresses full articles and their images
          into this device, then keeps working with the radios off.
        </p>
      </div>

      <div className="rounded-card border border-line bg-surface p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-serif text-lg font-semibold">Boarding card</h2>
            <p data-testid="catalog-summary" className="mt-1 text-sm leading-relaxed text-muted">
              {catalogSummary}
            </p>
          </div>
          <span className="shrink-0 rounded-full border border-line bg-surface-2 px-2.5 py-1 text-[0.62rem] font-semibold uppercase tracking-[0.14em] text-muted">
            {formatFlightLength(flightMinutes)}
          </span>
        </div>

        <p className="mt-3 text-[0.82rem] leading-relaxed text-muted">
          {imageMode === "lite"
            ? "Image-lite is on: this pack stays text-first."
            : "Images are verified into offline storage before takeoff."}
        </p>

        <button
          type="button"
          onClick={() => void handlePack()}
          disabled={isPacking}
          className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-full bg-ink px-5 py-3 text-sm font-semibold text-canvas transition-opacity hover:opacity-90 disabled:cursor-progress disabled:opacity-70"
        >
          {isPacking ? (
            <Loader2 className="size-4 animate-spin" aria-hidden />
          ) : (
            <PlaneTakeoff className="size-4 -rotate-12" aria-hidden />
          )}
          {isPacking ? "Packing…" : "Pack for flight"}
        </button>

        <p
          aria-live="polite"
          data-testid="pack-status"
          className={`mt-3 flex items-start gap-2 text-[0.82rem] leading-relaxed ${
            state === "done" ? "text-accent" : "text-muted"
          }`}
        >
          {state === "done" && (
            <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden />
          )}
          <span>{message}</span>
        </p>
      </div>

      <div className="rounded-card border border-line bg-surface p-5">
        <h2 className="font-serif text-lg font-semibold">How packing works</h2>
        <ul className="mt-4 space-y-4">
          {FEATURES.map(({ icon: Icon, title, copy }) => (
            <li key={title} className="flex gap-3">
              <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-xl bg-surface-2 text-accent">
                <Icon className="size-4" aria-hidden />
              </span>
              <div>
                <p className="text-sm font-semibold">{title}</p>
                <p className="mt-0.5 text-[0.82rem] leading-relaxed text-muted">{copy}</p>
              </div>
            </li>
          ))}
        </ul>
      </div>

      <dl className="grid grid-cols-3 gap-2 text-center">
        {STATS.map(({ value, label }) => (
          <div key={label} className="rounded-2xl border border-line bg-surface px-2 py-3">
            <dt className="sr-only">{label}</dt>
            <dd>
              <span className="block font-serif text-xl font-semibold">{value}</span>
              <span className="mt-0.5 block text-[0.65rem] uppercase tracking-[0.12em] text-muted">
                {label}
              </span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

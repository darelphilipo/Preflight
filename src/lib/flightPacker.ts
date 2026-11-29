import {
  db,
  getPreferences,
  setPreference,
  type ArticleRow,
  type EditionRow,
  type EditionStatus,
  type FlightMinutes,
  type ImageMode,
} from "../db/preflightDb";
import { trackEvent } from "./analytics";

/**
 * T2c — Per-topic flight packer & offline verifier.
 *
 * The packer is the only place in the app that touches the network on purpose.
 * It exists so a traveller can download a *known-good* edition before takeoff:
 *
 *  1. Read `./data/index.json` (small) to learn which topics exist.
 *  2. Fetch ONLY the selected `./data/topics/<id>.json` payloads.
 *  3. Pick the newest stories, balanced across topics, until the flight's word
 *     budget is met (`1h ≈ 11k words`, `3h ≈ 33k`, `6h+ ≈ 65k`).
 *  4. Pull every referenced image into Cache Storage (`preflight-images-v1`)
 *     with per-image fault isolation, so one dead CDN never sinks the edition.
 *  5. Persist a verified edition + article rows in Dexie.
 *
 * Hard rules:
 *  - 45 MB ceiling across article JSON + cached images (iOS Safari budget).
 *  - Analytics props are counts only — never article titles or URLs.
 *  - Nothing here throws on a *partial* failure; only a total failure throws.
 */

/** Cache Storage bucket shared with the service worker (see `vite.config.ts`). */
export const IMAGE_CACHE_NAME = "preflight-images-v1";
/** Same-origin catalog payloads, cached so a packed edition opens with no signal. */
export const CATALOG_CACHE_NAME = "preflight-catalog-v1";
/** Hard per-flight-pack ceiling. Kept well under iOS Safari's ~50 MB Cache limit. */
export const MAX_PACK_BYTES = 45 * 1024 * 1024;
/** The product's reading-speed assumption for sizing an edition. */
export const WORDS_PER_FLIGHT_HOUR = 11_000;
const FALLBACK_WORDS_PER_MINUTE = 220;
const INDEX_PATH = "./data/index.json";

/* -------------------------------------------------------------------------- */
/*  Catalog contracts (mirrors `scripts/build-feeds.mjs`)                      */
/* -------------------------------------------------------------------------- */

export interface CatalogTopic {
  id: string;
  name: string;
  articleCount: number;
  estimatedBytes: number;
  /** Relative path, e.g. `./data/topics/tech.json`. */
  file: string;
}

export interface CatalogIndex {
  version: number;
  generatedAt: string;
  totalArticles: number;
  totalImagesBytes?: number;
  topics: CatalogTopic[];
}

export interface CatalogArticle {
  id: string;
  topicId: string;
  sourceId?: string;
  sourceName?: string;
  title: string;
  byline?: string;
  publishedAt: string;
  url: string;
  excerpt?: string;
  html: string;
  heroImage?: string | null;
  imageUrls?: string[];
  wordCount?: number;
  readMinutes?: number;
  estimatedBytes?: number;
}

export interface TopicPayload {
  generatedAt?: string;
  topic: { id: string; name: string };
  articles: CatalogArticle[];
}

export type PackErrorCode = "network" | "http" | "empty";

export class PackError extends Error {
  readonly code: PackErrorCode;

  constructor(code: PackErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "PackError";
    this.code = code;
  }
}

/* -------------------------------------------------------------------------- */
/*  Progress reporting (T3 renders this as a live progress bar)                */
/* -------------------------------------------------------------------------- */

export type PackPhase = "catalog" | "topics" | "images" | "saving" | "done";

export interface PackProgress {
  phase: PackPhase;
  topicsDone: number;
  topicsTotal: number;
  imagesDone: number;
  imagesTotal: number;
  verifiedImageCount: number;
  totalBytes: number;
}

function emptyProgress(): PackProgress {
  return {
    phase: "catalog",
    topicsDone: 0,
    topicsTotal: 0,
    imagesDone: 0,
    imagesTotal: 0,
    verifiedImageCount: 0,
    totalBytes: 0,
  };
}

/* -------------------------------------------------------------------------- */
/*  URL + cache helpers                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Catalog payloads use relative paths (`./data/...`). Resolve them against the
 * document base so GitHub Pages' `/Preflight/` sub-path is preserved.
 */
function resolveUrl(path: string): string {
  const base = typeof document === "undefined" ? "http://localhost/" : document.baseURI;
  try {
    return new URL(path, base).toString();
  } catch {
    return path;
  }
}

async function openCache(name: string): Promise<Cache | null> {
  if (typeof caches === "undefined") return null;
  try {
    return await caches.open(name);
  } catch {
    // Private-mode browsers can refuse Cache Storage; packing still works.
    return null;
  }
}

/**
 * Fetch a JSON payload and mirror it into the catalog cache.
 *
 * If the network fails, a previously cached copy is used instead, so re-packing
 * an already-visited topic works even in airplane mode.
 */
async function readCatalogJson<T>(path: string): Promise<T> {
  const url = resolveUrl(path);
  const cache = await openCache(CATALOG_CACHE_NAME);
  let text: string;

  try {
    const response = await fetch(url, { headers: { accept: "application/json" } });
    if (!response.ok) {
      throw new PackError("http", `${path} responded with ${response.status}`);
    }
    text = await response.text();
  } catch (error) {
    if (error instanceof PackError) throw error;

    const cached = await cache?.match(url);
    if (cached) return (await cached.json()) as T;

    throw new PackError("network", `Could not load ${path}`, { cause: error });
  }

  if (cache) {
    try {
      await cache.put(
        url,
        new Response(text, { headers: { "content-type": "application/json" } })
      );
    } catch {
      // A full cache must never fail the pack: the in-memory copy still works.
    }
  }

  return JSON.parse(text) as T;
}

/** Load the topic index. Small enough to always fetch before packing. */
export async function fetchCatalogIndex(): Promise<CatalogIndex> {
  return readCatalogJson<CatalogIndex>(INDEX_PATH);
}

/* -------------------------------------------------------------------------- */
/*  Selection                                                                  */
/* -------------------------------------------------------------------------- */

export interface PackPlan {
  articles: CatalogArticle[];
  wordCount: number;
  estimatedBytes: number;
  /** Stories deliberately left out because the word or byte budget was full. */
  skipped: number;
}

function newestFirst(a: CatalogArticle, b: CatalogArticle): number {
  return Date.parse(b.publishedAt) - Date.parse(a.publishedAt);
}

/**
 * Round-robin across topics so a 3-topic pack never becomes one long topic.
 * Deterministic for a given payload: same input, same edition.
 */
export function planPack(
  payloads: TopicPayload[],
  flightMinutes: FlightMinutes,
  maxBytes: number = MAX_PACK_BYTES
): PackPlan {
  const targetWords = Math.round((flightMinutes / 60) * WORDS_PER_FLIGHT_HOUR);
  const queues = payloads.map((payload) => [...(payload.articles ?? [])].sort(newestFirst));

  const articles: CatalogArticle[] = [];
  let wordCount = 0;
  let estimatedBytes = 0;
  let skipped = 0;
  let progressed = true;

  while (progressed && wordCount < targetWords) {
    progressed = false;

    for (const queue of queues) {
      const next = queue.shift();
      if (!next) continue;

      const bytes = Math.max(0, next.estimatedBytes ?? 0);
      const fitsWords = wordCount + (next.wordCount ?? 0) <= targetWords;
      const fitsBytes = estimatedBytes + bytes <= maxBytes;

      if ((!fitsWords || !fitsBytes) && articles.length > 0) {
        skipped += 1;
        continue;
      }

      articles.push(next);
      wordCount += next.wordCount ?? 0;
      estimatedBytes += bytes;
      progressed = true;
    }
  }

  // Always hand the traveller something to read, even if one story alone blows
  // the word budget (images are still capped separately during verification).
  if (articles.length === 0) {
    const smallest = payloads
      .flatMap((payload) => payload.articles ?? [])
      .sort((a, b) => (a.estimatedBytes ?? 0) - (b.estimatedBytes ?? 0))[0];

    if (smallest) {
      articles.push(smallest);
      wordCount = smallest.wordCount ?? 0;
      estimatedBytes = Math.max(0, smallest.estimatedBytes ?? 0);
    }
  }

  return { articles, wordCount, estimatedBytes, skipped };
}

/* -------------------------------------------------------------------------- */
/*  Image verification                                                         */
/* -------------------------------------------------------------------------- */

interface ImageVerdict {
  ok: boolean;
  bytes: number;
}

/**
 * Cache one image. Never throws: a broken image is simply `{ ok: false }`.
 * `remainingBytes` enforces the 45 MB ceiling across the whole edition.
 */
async function verifyImage(
  url: string,
  cache: Cache,
  remainingBytes: number
): Promise<ImageVerdict> {
  const absolute = resolveUrl(url);

  try {
    const existing = await cache.match(absolute);
    if (existing) {
      const blob = await existing.clone().blob();
      return { ok: true, bytes: blob.size };
    }

    const response = await fetch(absolute);
    if (!response.ok) return { ok: false, bytes: 0 };

    const blob = await response.blob();
    if (blob.size === 0) return { ok: false, bytes: 0 };
    if (blob.size > remainingBytes) return { ok: false, bytes: 0 };

    await cache.put(
      absolute,
      new Response(blob, {
        headers: {
          "content-type": blob.type || "image/webp",
          "content-length": String(blob.size),
        },
      })
    );

    return { ok: true, bytes: blob.size };
  } catch {
    return { ok: false, bytes: 0 };
  }
}

async function requestPersistence(): Promise<boolean> {
  try {
    if (typeof navigator === "undefined" || !navigator.storage?.persist) return false;
    if (await navigator.storage.persisted?.()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

/* -------------------------------------------------------------------------- */
/*  Packing                                                                    */
/* -------------------------------------------------------------------------- */

export interface PackOptions {
  /** Omit to use the saved preference; an empty list means "every topic". */
  topicIds?: string[];
  flightMinutes?: FlightMinutes;
  imageMode?: ImageMode;
  onProgress?: (progress: PackProgress) => void;
  /** Overridable for tests; never exposed in the UI. */
  maxBytes?: number;
}

export interface PackResult {
  editionId: string;
  status: EditionStatus;
  articleCount: number;
  wordCount: number;
  totalBytes: number;
  verifiedImageCount: number;
  totalImages: number;
  topics: string[];
  persisted: boolean;
  durationMs: number;
}

/**
 * Build one verified, offline-ready edition on this device.
 *
 * Replaces any previous edition (single active pack) so storage can never grow
 * past the ceiling across repeated packing.
 */
export async function packEdition(options: PackOptions = {}): Promise<PackResult> {
  const startedAt = Date.now();
  const maxBytes = options.maxBytes ?? MAX_PACK_BYTES;
  const report = options.onProgress ?? (() => {});
  const progress = emptyProgress();

  try {
    const prefs = await getPreferences();
    const imageMode = options.imageMode ?? prefs.imageMode;
    const flightMinutes = options.flightMinutes ?? prefs.flightMinutes;
    const requested = options.topicIds ?? prefs.selectedTopics;

    report({ ...progress });

    const index = await fetchCatalogIndex();
    const available = index.topics ?? [];
    const chosen = requested.length
      ? available.filter((topic) => requested.includes(topic.id))
      : available;

    if (chosen.length === 0) {
      throw new PackError("empty", "Pick at least one topic before packing.");
    }

    progress.topicsTotal = chosen.length;
    progress.phase = "topics";
    report({ ...progress });

    await trackEvent("pack_started", {
      topics: chosen.length,
      topicIds: chosen.map((topic) => topic.id).join(","),
      flightMinutes,
      imageMode,
    });

    const settled = await Promise.allSettled(
      chosen.map((topic) =>
        readCatalogJson<TopicPayload>(topic.file || `./data/topics/${topic.id}.json`)
      )
    );

    const payloads: TopicPayload[] = [];
    for (const outcome of settled) {
      if (outcome.status === "fulfilled") payloads.push(outcome.value);
      progress.topicsDone += 1;
      report({ ...progress });
    }

    if (payloads.length === 0) {
      throw new PackError("empty", "No topic data could be loaded. Try again on Wi-Fi.");
    }

    const plan = planPack(payloads, flightMinutes, maxBytes);
    const encoder = new TextEncoder();
    const jsonBytes = plan.articles.reduce(
      (sum, article) => sum + encoder.encode(JSON.stringify(article)).byteLength,
      0
    );

    const imageUrls =
      imageMode === "lite"
        ? []
        : [
            ...new Set(plan.articles.flatMap((article) => article.imageUrls ?? [])),
          ];

    progress.phase = "images";
    progress.imagesTotal = imageUrls.length;
    report({ ...progress });

    const imageCache = imageUrls.length > 0 ? await openCache(IMAGE_CACHE_NAME) : null;
    const verified = new Map<string, boolean>();
    let imageBytes = 0;

    for (const url of imageUrls) {
      const verdict = imageCache
        ? await verifyImage(url, imageCache, maxBytes - jsonBytes - imageBytes)
        : { ok: false, bytes: 0 };

      verified.set(url, verdict.ok);
      if (verdict.ok) {
        imageBytes += verdict.bytes;
        progress.verifiedImageCount += 1;
      }

      progress.imagesDone += 1;
      progress.totalBytes = jsonBytes + imageBytes;
      report({ ...progress });
    }

    const verifiedImageCount = [...verified.values()].filter(Boolean).length;
    const packedAt = Date.now();
    const editionId = `flight-${packedAt}`;
    const status: EditionStatus =
      plan.articles.length === 0
        ? "failed"
        : verifiedImageCount < imageUrls.length
          ? "partial"
          : "ready";

    progress.phase = "saving";
    progress.totalBytes = jsonBytes + imageBytes;
    report({ ...progress });

    const persisted = await requestPersistence();

    const articleRows: ArticleRow[] = plan.articles.map((article) => ({
      id: article.id,
      editionId,
      topicId: article.topicId,
      readMinutes:
        article.readMinutes ??
        Math.max(1, Math.round((article.wordCount ?? 0) / FALLBACK_WORDS_PER_MINUTE)),
      isRead: false,
      scrollProgress: 0,
      isBookmarked: false,
      verifiedOffline: true,
      verifiedImageCount: (article.imageUrls ?? []).filter((url) => verified.get(url)).length,
      packedAt,
    }));

    const edition: EditionRow = {
      id: editionId,
      packedAt,
      flightMinutes,
      totalBytes: jsonBytes + imageBytes,
      articleCount: articleRows.length,
      verifiedImageCount,
      status,
    };

    await db.transaction("rw", db.editions, db.articles, async () => {
      // One active edition: repeated packs can never accumulate past 45 MB.
      await db.articles.clear();
      await db.editions.clear();
      await db.editions.put(edition);
      await db.articles.bulkPut(articleRows);
    });

    await Promise.all([
      setPreference("selectedTopics", chosen.map((topic) => topic.id)).catch(() => {}),
      setPreference("flightMinutes", flightMinutes).catch(() => {}),
      setPreference("imageMode", imageMode).catch(() => {}),
    ]);

    const durationMs = Date.now() - startedAt;

    await trackEvent("pack_completed", {
      status,
      articleCount: articleRows.length,
      verifiedImageCount,
      totalImages: imageUrls.length,
      totalBytes: edition.totalBytes,
      wordCount: plan.wordCount,
      flightMinutes,
      imageMode,
      durationMs,
    });

    progress.phase = "done";
    report({ ...progress });

    return {
      editionId,
      status,
      articleCount: articleRows.length,
      wordCount: plan.wordCount,
      totalBytes: edition.totalBytes,
      verifiedImageCount,
      totalImages: imageUrls.length,
      topics: chosen.map((topic) => topic.id),
      persisted,
      durationMs,
    };
  } catch (error) {
    await trackEvent("pack_failed", {
      reason: error instanceof PackError ? error.code : "unknown",
    });

    if (error instanceof Error) throw error;
    throw new PackError("network", "Packing failed for an unknown reason.");
  }
}

/** The single edition currently on the device, with its article rows. */
export async function getActiveEdition(): Promise<{
  edition: EditionRow;
  articles: ArticleRow[];
} | null> {
  const edition = await db.editions.orderBy("packedAt").last();
  if (!edition) return null;

  const articles = await db.articles.where("editionId").equals(edition.id).toArray();
  return { edition, articles };
}

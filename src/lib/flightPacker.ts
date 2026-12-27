import { FIRST_PHOTOS, SMALL_AFTER, keepFirstPhotos } from "../../scripts/picture-lists.mjs";
import {
  db,
  getPreferences,
  setPreference,
  type ArticleContentRow,
  type ArticleRow,
  type EditionRow,
  type EditionStatus,
  type FlightMinutes,
  type ImageMode,
  type MyFeedsMode,
} from "../db/preflightDb";
import { trackEvent } from "./analytics";
import { readCustomFeeds } from "./customFeeds";
import { recordCustomFeedStats } from "./customFeedStats";
import { MAX_FEED_PHOTOS, feedPhotoRequestUrl, shrinkFeedPhoto } from "./feedPhotos";
import {
  fetchCustomFeeds,
  isCustomFeedProxyConfigured,
  MY_FEEDS_TOPIC_ID,
  type CustomFeedsFetchResult,
} from "./customFeedFetcher";
import { readTriageMap } from "./triage";
import { hashText } from "./hashText";
import { keepStoryNames } from "./highlights";
import { textByteLength } from "./format";
import { galleryEntriesFrom, isGalleryPayload, type GalleryEntry } from "./gallery";
import { DEFAULT_WPM } from "./readingSpeed";
import {
  effectiveRegion,
  filterArticlesByRegion,
  isGlobalArticle,
  type Region,
} from "./region";
import { getOpenStoryId } from "./openStory";
import { noteCatalogResponse, noteNetworkUnreachable } from "./useOnlineStatus";

/**
 * T2c — Per-topic flight packer & offline verifier.
 *
 * The packer is the only place in the app that touches the network on purpose.
 * It exists so a traveller can download a *known-good* edition before takeoff:
 *
 *  1. Read `./data/index.json` (small) to learn which topics exist.
 *  2. Fetch ONLY the selected `./data/topics/<id>.json` payloads.
 *  3. Pick the newest stories, balanced across topics, until the flight's word
 *     budget is met (`1h ≈ 13.2k words`, `3h ≈ 39.6k`, `6h+ ≈ 79.2k`).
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
/** Photos of each story downloaded before any story gets more. */
/**
 * The product's reading-speed assumption for sizing an edition.
 *
 * Issue #45: derived from the one shared `DEFAULT_WPM` (220), so a 1-hour flight
 * is 13,200 words in the packer, the estimate and the cover's time-left stamp.
 * Before this the packer quietly assumed ~183 wpm while the reader assumed 230,
 * and the two disagreed about how long a flight's reading really was.
 */
export const WORDS_PER_FLIGHT_HOUR = DEFAULT_WPM * 60;
/**
 * T21 — how much extra reading a flight carries beyond the flight itself.
 *
 * A 1:1 pack runs dry the moment the traveller skips a story that does not fit
 * their mood, so the generous target is 1.75× the selected duration. The word
 * budget (not the UI label) carries the buffer: `1h` still reads `1h`, it just
 * packs ~105 minutes of material.
 */
export const FLIGHT_BUFFER = 2.5;
/**
 * T15c-a: how many image downloads may be in flight at once.
 *
 * Sequential verification meant a 20-image edition waited for each airport-Wi-Fi
 * request before starting the next one. Six parallel requests fill the phone's
 * per-host connection budget without turning a slow CDN into a thundering herd.
 */
export const IMAGE_CONCURRENCY = 6;
/**
 * On a quick connection most of a small photo's time is spent waiting for the
 * server to answer, so more run at once. Each quick photo opens one more lane;
 * a slow one closes the extra lanes again, because on weak signal that many
 * photos sharing it could all miss their deadline. (Over HTTP/2, as on the live
 * site; over HTTP/1.1 browsers queue everything past six by themselves.)
 */
export const FAST_IMAGE_CONCURRENCY = 24;
const QUICK_PHOTO_MS = 1_500;
const SLOW_PHOTO_MS = 5_000;

export function nextLaneCount(lanes: number, photoMs: number): number {
  if (photoMs <= QUICK_PHOTO_MS) return Math.min(FAST_IMAGE_CONCURRENCY, lanes + 1);
  return photoMs >= SLOW_PHOTO_MS ? IMAGE_CONCURRENCY : lanes;
}

/** Typical size of each kind of photo in KB, so progress follows the real work. */
const PHOTO_WEIGHT = { lead: 45, later: 32, small: 20, gallery: 90, feed: 100 };
/**
 * T15c-a: a single image may not hold the whole pack hostage.
 *
 * Airport Wi-Fi happily accepts a request and never answers. The old deadline
 * was 10 s, which Firefox's Workbox runtime answered with `no-response` aborts
 * on slower Wi-Fi at exact 10 s intervals; twenty seconds clears that ack
 * window, and a stalled photo is still abandoned instead of hanging the pack.
 */
export const IMAGE_TIMEOUT_MS = 20_000;

/**
 * Issue — resilient image downloads: one retry before a photo is given up on.
 *
 * Transient airport-Wi-Fi drops (a reset socket, a proxy hiccup, our own
 * deadline) are common enough that a single attempt loses pictures that would
 * have arrived on the next try. Two attempts (one retry) keeps the pack bounded
 * while halving those avoidable gaps.
 */
export const IMAGE_FETCH_ATTEMPTS = 2;

/** A short breath between attempts so a flapping hotspot is not hammered. */
export const IMAGE_RETRY_BACKOFF_MS = 400;

/** T18c-b: true while `packEdition()` is writing to the device. */
let packInFlight = false;

export function isPackInFlight(): boolean {
  return packInFlight;
}

/** Screens showing the old edition re-read the device once a new one lands. */
const editionReplacedListeners = new Set<() => void>();

export function subscribeEditionReplaced(listener: () => void): () => void {
  editionReplacedListeners.add(listener);
  return () => {
    editionReplacedListeners.delete(listener);
  };
}

function notifyEditionReplaced(): void {
  for (const listener of [...editionReplacedListeners]) {
    try {
      listener();
    } catch {
      // A screen that fails to refresh must not fail the download.
    }
  }
}

const INDEX_PATH = "./data/index.json";
/** T9a: the optional back-of-the-magazine photo gallery. */
const GALLERY_PATH = "./data/gallery.json";

/**
 * Issue — the last catalog index read, kept in memory for this page session.
 *
 * Switching `#read` → `#preflight` remounts the boarding card. Without this the
 * card re-painted "Reading the catalog…" / "Loading topics…" for a frame even
 * though it had already read the exact same index a moment earlier. The mount
 * effect still refreshes quietly in the background; this only makes the first
 * paint honest. Cleared by the storage-clear bus, since a reset removes the
 * cached copy too.
 */
let memoryCatalogIndex: CatalogIndex | null = null;

export function getCachedCatalogIndex(): CatalogIndex | null {
  return memoryCatalogIndex;
}

export function clearCatalogMemoryCache(): void {
  memoryCatalogIndex = null;
}

/* -------------------------------------------------------------------------- */
/*  Catalog contracts (mirrors `scripts/build-feeds.mjs`)                      */
/* -------------------------------------------------------------------------- */

/** One region's slice of a chapter, including global stories in every region. */
export interface CatalogTopicRegion {
  articleCount: number;
  wordCount: number;
  estimatedBytes: number;
  extraPhotoBytes?: number;
}

export interface CatalogTopic {
  id: string;
  name: string;
  articleCount: number;
  estimatedBytes: number;
  /** The part of `estimatedBytes` that "Fewer photos" leaves out. */
  extraPhotoBytes?: number;
  /**
   * Total words across the chapter. Optional because an older deployed index
   * predates it; `estimatePack()` then falls back to the flat longread rate.
   */
  wordCount?: number;
  /**
   * Region-filtered counts, keyed by the same coarse codes the packer uses.
   * A region's slice keeps global stories plus stories tagged for that region,
   * mirroring `filterArticlesByRegion()` exactly.
   */
  regions?: Partial<Record<Region, CatalogTopicRegion>>;
  /**
   * Every story's `id words bytes extra-photo-bytes regions`, newest first.
   * An index from before this field is estimated from the averages instead.
   */
  sizes?: string[];
  /** Relative path, e.g. `./data/topics/tech.json`. */
  file: string;
}

/**
 * A teaser story carried by `index.json`.
 *
 * The boarding card's "peek inside" block paints these without reading any
 * `/data/topics/<id>.json` file, so a cold `#preflight` mount never spends a
 * chapter-sized request just to show a preview. The full body (and therefore the
 * reader) still comes from the topic file, fetched lazily when the traveller taps
 * a card. Builds from before this field simply omit `samples`.
 */
export interface CatalogSample {
  id: string;
  topicId: string;
  sourceName?: string;
  title: string;
  excerpt?: string;
  readMinutes?: number;
  /**
   * The teaser's own coarse feed region(s), copied straight from the article so
   * the boarding card can filter its peek cards exactly like a packed story.
   * Omitted or `["global"]` means every traveller may see it.
   */
  regions?: string[];
  /**
   * Optional relative photo path (`./data/images/…`) the teaser card paints as
   * a thumbnail. The bytes are already part of the packed catalog, so the
   * boarding card's `<img>` costs no build work — and Image-lite never asks for
   * it. A failed or offline request silently collapses to text (see
   * `SamplePreview`).
   */
  heroImage?: string | null;
  /** The photo is sharp and wide enough to fill the top of the home page. */
  cover?: boolean;
}

export interface CatalogIndex {
  version: number;
  generatedAt: string;
  totalArticles: number;
  totalImagesBytes?: number;
  /** T9a: present only when the build shipped a photo gallery. */
  gallery?: { file?: string; count?: number };
  /** Issue — one or two teaser stories per chapter, no topic fetch needed. */
  samples?: CatalogSample[];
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
  /** My Feeds only: the publisher's address of the main photo, not yet stored. */
  feedPhoto?: string;
  wordCount?: number;
  readMinutes?: number;
  estimatedBytes?: number;
  /** The part of `estimatedBytes` in photos past the first six. */
  extraPhotoBytes?: number;
  /**
   * Optional coarse regions this feed serves (`IN`, `US`, `UK`, `EU`, `AU`,
   * `CA`, `APAC`, `global`). Omitted or `["global"]` means every traveller.
   */
  regions?: string[];
}

export interface TopicPayload {
  generatedAt?: string;
  topic: { id: string; name: string };
  articles: CatalogArticle[];
}

export type PackErrorCode = "network" | "http" | "empty" | "invalid" | "cancelled";

export class PackError extends Error {
  readonly code: PackErrorCode;

  constructor(code: PackErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "PackError";
    this.code = code;
  }
}

/**
 * Issue — mid-pack cancel: stop before the next phase touches the device.
 *
 * One shared `PackError("cancelled")` keeps the contract trivial: a cancel is a
 * quiet outcome (no `pack_failed` receipt, no error banner, previous edition
 * untouched), never a failure. Every caller checks this between phases.
 */
export function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  throw new PackError("cancelled", "Download cancelled.");
}

/** True when `error` is the deliberate "the traveller pressed Cancel" outcome. */
export function isPackCancelled(error: unknown): boolean {
  return error instanceof PackError && error.code === "cancelled";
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
  /** How much of the photo work is done, by size, from 0 to 1. */
  imagesShare: number;
  /** Rough time left for the photos; `null` until the pace is known. */
  secondsLeft: number | null;
}

/**
 * Seconds until the photos are done, from the pace so far, or `null` while it
 * is too early to say anything honest. `done` and `total` are the weights of
 * the photos that have to be downloaded, not of those already on the phone.
 */
export function estimateSecondsLeft(done: number, total: number, elapsedMs: number): number | null {
  if (done < 300 || elapsedMs < 3_000 || done >= total) return null;
  return Math.ceil(((elapsedMs / done) * (total - done)) / 1000);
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
    imagesShare: 0,
    secondsLeft: null,
  };
}

/* -------------------------------------------------------------------------- */
/*  URL + cache helpers                                                        */
/* -------------------------------------------------------------------------- */

/**
 * The app's public base as an absolute URL, always ending in a single `/`.
 *
 * `import.meta.env.BASE_URL` is the *build-time* base (`/Preflight/` on GitHub
 * Pages), which is the only value that is correct no matter which URL the page
 * happened to be loaded from. `document.baseURI` is deliberately NOT used: it
 * follows the current document URL, so `/Preflight` (no trailing slash) or a
 * nested route such as `/Preflight/nested/route/` would resolve `./data/...`
 * to a 404.
 */
function publicBaseUrl(): string {
  const raw = (import.meta.env.BASE_URL || "/").trim();
  const withSlash = raw.endsWith("/") ? raw : `${raw}/`;

  // A fully-qualified base (assets on a CDN) is already absolute.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(withSlash)) return withSlash;

  const origin =
    typeof window === "undefined" ? "http://localhost" : window.location.origin;
  const path = withSlash.startsWith("/") ? withSlash : `/${withSlash}`;

  return `${origin}${path}`;
}

/**
 * Resolve a catalog-relative path (`./data/...`) against the configured base,
 * so GitHub Pages' `/Preflight/` sub-path is preserved even when the page URL
 * has no trailing slash or lives on a nested route. Absolute URLs pass through.
 */
function resolveUrl(path: string): string {
  try {
    return new URL(path, publicBaseUrl()).toString();
  } catch {
    return path;
  }
}

export async function openCache(name: string): Promise<Cache | null> {
  if (typeof caches === "undefined") return null;
  try {
    return await caches.open(name);
  } catch {
    // Private-mode browsers can refuse Cache Storage; packing still works.
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/*  Catalog validation                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Cheap structural guards. A captive portal answers *everything* with its own
 * HTML login page and HTTP 200, so `response.ok` proves nothing — the payload
 * has to look like a catalog before it is trusted or cached.
 */
function isCatalogIndexShape(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const topics = (value as { topics?: unknown }).topics;
  return Array.isArray(topics);
}

function isTopicPayloadShape(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const payload = value as { topic?: unknown; articles?: unknown };
  return Boolean(payload.topic) && Array.isArray(payload.articles);
}

/** Parse + validate catalog text. Never lets a raw `SyntaxError` escape. */
function parseCatalogJson<T>(
  path: string,
  text: string,
  validate?: (value: unknown) => boolean
): T {
  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new PackError("invalid", `${path} did not contain valid JSON`, { cause: error });
  }

  if (validate && !validate(parsed)) {
    throw new PackError("invalid", `${path} did not look like a catalog payload`);
  }

  return parsed as T;
}

async function readCachedCatalog<T>(
  cache: Cache | null,
  url: string,
  path: string,
  validate?: (value: unknown) => boolean
): Promise<T | null> {
  try {
    const cached = await cache?.match(url);
    if (!cached) return null;

    const text = await cached.text();
    return parseCatalogJson<T>(path, text, validate);
  } catch {
    return null;
  }
}

/**
 * Fetch a JSON payload and mirror it into the catalog cache.
 *
 * Order matters: the body is parsed and validated *before* anything is written
 * to Cache Storage, so an airport captive portal's HTML 200 can never poison the
 * offline copy. If the network fails (or answers with garbage) a previously
 * cached copy is used instead, so re-packing an already-visited topic works even
 * in airplane mode.
 */
async function readCatalogJson<T>(
  path: string,
  validate?: (value: unknown) => boolean,
  signal?: AbortSignal
): Promise<T> {
  const url = resolveUrl(path);
  const cache = await openCache(CATALOG_CACHE_NAME);

  try {
    throwIfAborted(signal);
    // Issue — repacking must pull the latest 2-hour catalog build, not a stale
    // browser/CDN copy of `index.json`. `no-store` bypasses the HTTP cache on
    // every online read; the Cache Storage copy below is still the offline
    // fallback, so airplane-mode repacks keep working.
    const response = await fetch(url, {
      cache: "no-store",
      headers: { accept: "application/json" },
      ...(signal ? { signal } : {}),
    });

    // P0 + T5a: a live response is proof the radios really work. `navigator.onLine`
    // can be stuck at `false` behind a VPN/proxy, which would otherwise flash the
    // airplane banner and block packing for a demonstrably online traveller.
    void noteCatalogResponse(url);

    if (!response.ok) {
      throw new PackError("http", `${path} responded with ${response.status}`);
    }

    const text = await response.text();
    const parsed = parseCatalogJson<T>(path, text, validate);

    // A cancelled run must not leave a freshly mirrored chapter behind.
    throwIfAborted(signal);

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

    return parsed;
  } catch (error) {
    // A deliberate cancel is not a network failure, and it must never be masked
    // by a cached copy: the traveller asked for this download to stop.
    if (isPackCancelled(error)) throw error;
    if (signal?.aborted) throw new PackError("cancelled", "Download cancelled.");

    // A definitive HTTP failure is not masked by stale cache data.
    if (error instanceof PackError && error.code === "http") throw error;

    // The request itself failed: settle the optimistic probe so a genuinely
    // offline launch can tell the truth instead of pretending it is online.
    noteNetworkUnreachable();

    const cached = await readCachedCatalog<T>(cache, url, path, validate);
    if (cached !== null) return cached;

    if (error instanceof PackError) throw error;
    throw new PackError("network", `Could not load ${path}`, { cause: error });
  }
}

/** Load the topic index. Small enough to always fetch before packing. */
export async function fetchCatalogIndex(signal?: AbortSignal): Promise<CatalogIndex> {
  const index = await readCatalogJson<CatalogIndex>(INDEX_PATH, isCatalogIndexShape, signal);
  // Issue — remember it so a tab switch can repaint without the loader flash.
  memoryCatalogIndex = index;
  return index;
}

/**
 * Load one topic payload without packing anything.
 *
 * The boarding card's "peek inside" preview uses this to read the minimum topic
 * JSONs it needs (and warms the catalog cache for a later pack). It deliberately
 * never downloads an image: only the article metadata and body markup travel.
 */
export async function fetchTopicPayload(
  path: string,
  signal?: AbortSignal
): Promise<TopicPayload> {
  return readCatalogJson<TopicPayload>(path, isTopicPayloadShape, signal);
}

/**
 * T9a — load the photo gallery, best-effort.
 *
 * The gallery is a bonus, never the point of a flight, so *every* failure mode
 * (no gallery in this build, a 404, a captive portal's HTML 200, a dropped
 * connection) resolves to "no photos" instead of failing the pack. The index
 * advertises the entry count so a build without a gallery never even makes the
 * request — that keeps a missing `gallery.json` out of the console.
 */
async function readGallery(
  index: CatalogIndex | null,
  signal?: AbortSignal
): Promise<GalleryEntry[]> {
  const advertised = Number(index?.gallery?.count ?? 0);
  if (!Number.isFinite(advertised) || advertised <= 0) return [];

  try {
    const payload = await readCatalogJson<unknown>(
      index?.gallery?.file || GALLERY_PATH,
      isGalleryPayload,
      signal
    );
    return galleryEntriesFrom(payload);
  } catch (error) {
    // A cancel is not "no gallery" — it must reach the packer's cleanup path.
    if (isPackCancelled(error)) throw error;
    return [];
  }
}

/**
 * Absolute URL for a catalog-relative asset (`./data/images/…`).
 *
 * The cover renders these directly, so the same base resolution that cached the
 * bytes is used to read them back — on GitHub Pages, on a nested route, and in
 * airplane mode.
 */
export function resolveCatalogUrl(path: string): string {
  return resolveUrl(path);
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
 * Alternate regional and global stories inside one chapter.
 *
 * A regional feed can publish more often than a global one, so sorting the
 * merged chapter newest-first would let India (or US) sport fill the whole
 * chapter before a single world story appears. Both lanes keep their own
 * newest-first order, and the draw alternates so neither dominates. When one
 * lane runs dry the rest of the other is appended unchanged.
 */
function interleaveRegionLanes(articles: CatalogArticle[]): CatalogArticle[] {
  const global: CatalogArticle[] = [];
  const regional: CatalogArticle[] = [];

  for (const article of articles) {
    (isGlobalArticle(article) ? global : regional).push(article);
  }

  if (global.length === 0 || regional.length === 0) return articles;

  const merged: CatalogArticle[] = [];
  const longest = Math.max(global.length, regional.length);
  for (let index = 0; index < longest; index += 1) {
    if (global[index]) merged.push(global[index]);
    if (regional[index]) merged.push(regional[index]);
  }
  return merged;
}

/**
 * Take turns between the publishers inside My Feeds.
 *
 * Newest-first alone lets one busy feed fill the whole chapter before a quieter
 * blog gets a single story in. The feed with the newest story goes first, and
 * each feed keeps its own order.
 */
function takeTurnsBySource(articles: CatalogArticle[]): CatalogArticle[] {
  const lanes = new Map<string, CatalogArticle[]>();
  for (const article of articles) {
    const source = article.sourceId ?? "";
    const lane = lanes.get(source);
    if (lane) lane.push(article);
    else lanes.set(source, [article]);
  }
  if (lanes.size < 2) return articles;

  const queues = [...lanes.values()];
  const longest = Math.max(...queues.map((queue) => queue.length));
  const merged: CatalogArticle[] = [];
  for (let index = 0; index < longest; index += 1) {
    for (const queue of queues) {
      if (queue[index]) merged.push(queue[index]);
    }
  }
  return merged;
}

/**
 * T21 — the word budget for one flight, with an optional generosity buffer.
 *
 * One helper so the packer and the boarding card's estimate can never disagree
 * about what "a 3-hour flight" is worth. `buffer` defaults to `FLIGHT_BUFFER`
 * (the shipped generous target); pass 1 for a strict 1:1 budget. Junk values
 * fall back to 1 rather than inventing a budget.
 */
export function flightWordBudget(
  flightMinutes: number,
  buffer: number = FLIGHT_BUFFER
): number {
  const safeMinutes = Number.isFinite(flightMinutes) && flightMinutes > 0 ? flightMinutes : 0;
  const safeBuffer = Number.isFinite(buffer) && buffer > 0 ? buffer : 1;
  return Math.round((safeMinutes / 60) * WORDS_PER_FLIGHT_HOUR * safeBuffer);
}

/**
 * Issue — repacking should surface stories the traveller has not read yet.
 *
 * Every chapter keeps its newest-first order, but stories that were already
 * finished in the previous edition move behind the unread ones. The word budget
 * is unchanged, so a fresh pack still holds the same amount of reading — it just
 * spends it on new material first instead of re-downloading what was read.
 */
function unreadFirst(
  articles: CatalogArticle[],
  readIds: ReadonlySet<string> | undefined,
  arrange: (articles: CatalogArticle[]) => CatalogArticle[] = (list) => list
): CatalogArticle[] {
  if (!readIds || readIds.size === 0) return arrange(articles);

  const unread: CatalogArticle[] = [];
  const read: CatalogArticle[] = [];
  for (const article of articles) {
    (readIds.has(article.id) ? read : unread).push(article);
  }

  return [...arrange(unread), ...arrange(read)];
}

/**
 * Round-robin across topics so a 3-topic pack never becomes one long topic.
 * Deterministic for a given payload: same input, same edition.
 */
export function planPack(
  payloads: TopicPayload[],
  flightMinutes: FlightMinutes,
  maxBytes: number = MAX_PACK_BYTES,
  /** T21: >1 carries extra reading past the flight so stories can be skipped. */
  buffer: number = FLIGHT_BUFFER,
  /**
   * Optional coarse region. Omitted means "no regional filtering" (the legacy
   * behavior used by tests and older callers); `"global"` keeps global stories
   * only, and a specific code adds the stories tagged for that region.
   */
  region?: Region,
  /**
   * Issue — ids of stories already finished in the previous edition. They are
   * pushed behind unread stories inside each chapter, so a repack leads with
   * fresh reading. Omitted for a first pack (and for the boarding-card estimate,
   * which has no reading history).
   */
  options: { readIds?: Iterable<string> } = {}
): PackPlan {
  const readIds = options.readIds ? new Set(options.readIds) : undefined;
  const targetWords = flightWordBudget(flightMinutes, buffer);
  const queues = payloads.map((payload) =>
    interleaveRegionLanes(
      unreadFirst(
        filterArticlesByRegion(payload.articles ?? [], region).sort(newestFirst),
        readIds,
        payload.topic?.id === MY_FEEDS_TOPIC_ID ? takeTurnsBySource : undefined
      )
    )
  );

  const articles: CatalogArticle[] = [];
  // The same wire story can appear in two chapters. IndexedDB keys `articles`
  // by id, so a duplicate would be collapsed on write and the packed summary
  // would promise one more story than the edition can show. Dedupe here, where
  // the budget is still being counted.
  const seen = new Set<string>();
  let wordCount = 0;
  let estimatedBytes = 0;
  let skipped = 0;
  let progressed = true;

  while (progressed && wordCount < targetWords) {
    progressed = false;

    for (const queue of queues) {
      // Issue #45: scan past a story that does not fit instead of stopping at
      // it. A long read at the head of one chapter used to end the whole draw,
      // leaving smaller stories behind it unpacked even though they fit. One
      // story per chapter per pass keeps the edition balanced.
      while (queue.length > 0) {
        const next = queue.shift()!;

        if (seen.has(next.id)) continue;

        const bytes = Math.max(0, next.estimatedBytes ?? 0);
        const fitsWords = wordCount + (next.wordCount ?? 0) <= targetWords;
        const fitsBytes = estimatedBytes + bytes <= maxBytes;

        if ((!fitsWords || !fitsBytes) && articles.length > 0) {
          skipped += 1;
          continue;
        }

        articles.push(next);
        seen.add(next.id);
        wordCount += next.wordCount ?? 0;
        estimatedBytes += bytes;
        progressed = true;
        break;
      }
    }
  }

  // Always hand the traveller something to read, even if one story alone blows
  // the word budget (images are still capped separately during verification).
  // Only region-eligible stories are considered, so a Global-only flight can
  // never fall back to a regional feed.
  if (articles.length === 0) {
    const smallest = queues
      .flat()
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
/*  T5d — the pre-pack estimate                                               */
/* -------------------------------------------------------------------------- */

/**
 * The typical longread length used to promise a story count *before* the topic
 * payloads are fetched. The index carries only per-topic counts and bytes, so
 * this one assumption is what turns the same word budget `planPack()` uses into
 * a number of stories. The UI always says "≈" for exactly that reason.
 */
export const ESTIMATE_WORDS_PER_STORY = 1_500;

export interface PackEstimate {
  /** Stories the flight-length word budget can hold, never more than exist. */
  stories: number;
  /** Approximate bytes those stories will occupy on this device. */
  bytes: number;
  /** How many stories the selected chapters hold in total. */
  available: number;
  /** True when the 45 MB ceiling — not the word budget — is the binding limit. */
  cappedByBytes: boolean;
}

/**
 * T5d/T15c-b — the byte cost of one story in one chapter.
 *
 * The index carries a whole-chapter `estimatedBytes`, not a per-story figure, so
 * a chapter's own cost is its bytes divided by its story count. That is what
 * keeps a short, image-heavy visual/meme chapter from pulling the whole
 * selection's average up: it is charged for the stories the flight really takes
 * from it, not for its share of every story promised.
 *
 * A chapter that reports no bytes (an older build) falls back to the flat rate
 * of the chapters that do, the only data-derived fallback available before the
 * topic payloads arrive.
 */
function storyBytesForTopic(
  topic: Pick<CatalogTopic, "articleCount" | "estimatedBytes">,
  fallbackPerStory: number
): number {
  const count = Math.max(0, topic.articleCount || 0);
  const bytes = Math.max(0, topic.estimatedBytes || 0);
  if (count > 0 && bytes > 0) return bytes / count;
  return fallbackPerStory;
}

/**
 * The slice of a chapter the active region may actually draw from.
 *
 * A build that declares `regions` gives the estimate the same pool
 * `planPack()` filters at pack time; an older build has no slices and keeps its
 * whole chapter, which is the only honest fallback available offline.
 */
export type EstimateTopic = Pick<CatalogTopic, "articleCount" | "estimatedBytes"> &
  Partial<Pick<CatalogTopic, "wordCount" | "regions" | "extraPhotoBytes" | "sizes">> & {
    /** `estimatedBytes` already fits the photo setting, so apply no discount. */
    textOnly?: boolean;
  };

function topicForRegion(
  topic: EstimateTopic,
  region: Region | undefined
): Pick<CatalogTopic, "articleCount" | "estimatedBytes" | "wordCount" | "extraPhotoBytes"> {
  if (!region || !topic.regions) return topic;
  return topic.regions[region] ?? topic;
}

/** The size of a story or a chapter once "Fewer photos" has trimmed it. */
function withoutExtraPhotos<T extends { estimatedBytes?: number; extraPhotoBytes?: number }>(
  item: T
): T {
  const extra = item.extraPhotoBytes ?? 0;
  if (extra <= 0) return item;
  return { ...item, estimatedBytes: Math.max(0, (item.estimatedBytes ?? 0) - extra) };
}

/** "Fewer photos": the same story with its first six photos. */
export function trimStoryPhotos(article: CatalogArticle): CatalogArticle {
  const photos = article.imageUrls ?? [];
  if (photos.length <= FIRST_PHOTOS) return article;

  const body = new DOMParser().parseFromString(article.html, "text/html").body;
  const sources = () =>
    new Set(Array.from(body.querySelectorAll("img"), (image) => image.getAttribute("src")));
  const before = sources();
  keepFirstPhotos(body, {
    title: article.title,
    sourceName: article.sourceName,
    articleUrl: article.url,
  });
  const after = sources();
  return {
    ...article,
    html: body.innerHTML,
    imageUrls: photos.filter((url) => after.has(url) || !before.has(url)),
  };
}

/**
 * The typical words per story for one chapter.
 *
 * The builder now stamps a chapter's real total `wordCount`, which is what
 * turns a 2.5× flight into the 40–50 short stories a news chapter really holds
 * instead of the 22 a flat 1,500-word longread assumption promised. Old
 * indexes without the field fall back to the known selection-wide rate.
 */
function storyWordsForTopic(
  topic: Pick<CatalogTopic, "articleCount" | "wordCount">,
  fallbackPerStory: number
): number {
  const count = Math.max(0, topic.articleCount || 0);
  const words = Math.max(0, topic.wordCount || 0);
  if (count > 0 && words > 0) return words / count;
  return fallbackPerStory;
}

/**
 * T5d/T15c-b — what the boarding card can honestly promise before packing.
 *
 * Derived only from the catalog index (`articleCount`, `wordCount`,
 * `estimatedBytes`, plus the active region's slice), the same
 * `WORDS_PER_FLIGHT_HOUR × FLIGHT_BUFFER` budget `planPack()` sizes an edition
 * with, and the 45 MB ceiling. It is deliberately an estimate: exact article
 * lengths are not known until each topic payload arrives, so the card says "≈".
 *
 * It draws the edition with `planPack()` itself, from each story's real size
 * (`sizes`), or from chapter averages when an older index has none.
 *
 * `imageShare` is the build's own image fraction (measured from
 * `index.totalImagesBytes`), which is how an Image-lite flight can promise a
 * smaller download without inventing a magic "images are 60%" constant.
 */
export function estimatePack(
  topics: EstimateTopic[],
  flightMinutes: FlightMinutes,
  options: {
    imageMode?: ImageMode;
    imageShare?: number;
    maxBytes?: number;
    /** T21: the same generosity buffer `planPack()` is given. */
    buffer?: number;
    /** The active region, so the estimate draws from the packer's real pool. */
    region?: Region;
  } = {}
): PackEstimate {
  const scoped = topics.map((topic) => {
    const pool = topicForRegion(topic, options.region);
    return options.imageMode === "fewer" ? withoutExtraPhotos(pool) : pool;
  });
  const available = scoped.reduce(
    (sum, topic) => sum + Math.max(0, topic.articleCount || 0),
    0
  );

  if (available === 0) {
    return { stories: 0, bytes: 0, available: 0, cappedByBytes: false };
  }

  const maxBytes = options.maxBytes ?? MAX_PACK_BYTES;

  const known = scoped.reduce(
    (sum, topic) => {
      const count = Math.max(0, topic.articleCount || 0);
      const words = Math.max(0, topic.wordCount || 0);
      const bytes = Math.max(0, topic.estimatedBytes || 0);
      if (count > 0 && words > 0) {
        sum.words += words;
        sum.stories += count;
      }
      if (count > 0 && bytes > 0) {
        sum.bytes += bytes;
        sum.bytesStories += count;
      }
      return sum;
    },
    { words: 0, stories: 0, bytes: 0, bytesStories: 0 }
  );
  const fallbackWords =
    known.stories > 0 ? known.words / known.stories : ESTIMATE_WORDS_PER_STORY;
  const fallbackBytes = known.bytesStories > 0 ? known.bytes / known.bytesStories : 0;

  // Draw from stand-ins for the stories with the packer's own `planPack()`, so
  // the promise and the download cannot disagree. Without `sizes` every stand-in
  // of a chapter is its average story.
  const payloads = topics.map((topic, index): TopicPayload => {
    const words = storyWordsForTopic(scoped[index], fallbackWords);
    const bytes = storyBytesForTopic(scoped[index], fallbackBytes);
    const id = String(index);
    const standIn = (place: number, story: Partial<CatalogArticle>): CatalogArticle => ({
      id: `${index}-${place}`,
      topicId: id,
      sourceId: id,
      title: "",
      url: "",
      html: "",
      // Already newest first; the packer sorts by date, so keep that order.
      publishedAt: new Date(-place * 1000).toISOString(),
      wordCount: words,
      estimatedBytes: bytes,
      ...story,
    });
    const articles =
      topic.sizes?.map((line, place) => {
        const [storyId, wordCount, size, extraPhotoBytes, regions] = line.split(" ");
        const story = standIn(place, {
          id: storyId,
          wordCount: Number(wordCount),
          estimatedBytes: Number(size),
          extraPhotoBytes: Number(extraPhotoBytes),
          regions: regions?.split(","),
        });
        return options.imageMode === "fewer" ? withoutExtraPhotos(story) : story;
      }) ??
      Array.from({ length: Math.max(0, scoped[index].articleCount || 0) }, (_, place) =>
        standIn(place, {})
      );
    return { topic: { id, name: id }, articles };
  });
  const plan = planPack(
    payloads,
    flightMinutes,
    Number.POSITIVE_INFINITY,
    options.buffer ?? FLIGHT_BUFFER,
    options.region
  );
  const rawBytes = plan.estimatedBytes;
  const photoTopicBytes = plan.articles
    .filter((article) => !topics[Number(article.topicId)].textOnly)
    .reduce((sum, article) => sum + (article.estimatedBytes ?? 0), 0);

  const share =
    options.imageMode === "lite" ? Math.min(1, Math.max(0, options.imageShare ?? 0)) : 0;
  const discountedBytes = rawBytes - photoTopicBytes * share;

  return {
    stories: plan.articles.length,
    bytes: Math.round(Math.min(maxBytes, discountedBytes)),
    available,
    cappedByBytes: discountedBytes > maxBytes,
  };
}

/* -------------------------------------------------------------------------- */
/*  Image verification                                                         */
/* -------------------------------------------------------------------------- */

interface ImageVerdict {
  ok: boolean;
  bytes: number;
  /** How long the download took; absent for a photo already on the phone. */
  fetchMs?: number;
  /** Why not: the site no longer has it, or there is no room for it. */
  reason?: "gone" | "full";
}

/** Only a real `image/*` body counts — an HTML 200 is a captive portal, not a photo. */
function isImageContentType(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim().toLowerCase().startsWith("image/");
}

/**
 * T15c-a — run an async worker over `items` with at most `limit` in flight.
 *
 * Deliberately a plain counter rather than a semaphore library: dispatch order
 * is the array order (which is what keeps story heroes ahead of gallery photos),
 * and the pool is bounded by construction. A worker that throws rejects the
 * whole call, because every caller here already isolates its own failures.
 */
export async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>,
  signal?: AbortSignal,
  /** Asked after every item: how many may run at once from now on. */
  lanes?: () => number
): Promise<void> {
  const size = Math.min(
    items.length,
    Math.max(1, Number.isFinite(limit) ? Math.floor(limit) : 1)
  );
  if (size === 0) return;

  let next = 0;
  let active = 0;
  await new Promise<void>((resolve, reject) => {
    const run = async () => {
      // Issue — mid-pack cancel: stop dispatching the moment the signal trips, so
      // a cancelled run cannot keep downloading the rest of the queue.
      while (!signal?.aborted && next < items.length) {
        const index = next;
        next += 1;
        await worker(items[index], index);
        if (!lanes) continue;
        // Counted down at once: lanes that finish together must not all leave.
        if (active > lanes()) break;
        while (active < lanes() && next < items.length && !signal?.aborted) start();
      }
      active -= 1;
      if (active === 0) resolve();
    };
    const start = () => {
      active += 1;
      run().catch(reject);
    };
    for (let lane = 0; lane < size; lane += 1) start();
  });
}

/**
 * T15c-a — the 45 MB ceiling, enforced across *concurrent* image completions.
 *
 * A sequential loop could just pass `remainingBytes` down; six downloads that
 * all finish together would each see the same remaining budget and overshoot.
 * Committing is therefore serialised through one promise chain: the bytes are
 * checked and reserved in the same critical section that writes the cache entry,
 * so the edition can never exceed the cap, however the network interleaves.
 */
export interface ImageBudget {
  readonly used: number;
  /** Reserve `bytes` and run `apply`; resolves `false` when it would not fit. */
  commit(bytes: number, apply: () => Promise<void>): Promise<boolean>;
}

export function createImageBudget(limit: number): ImageBudget {
  let used = 0;
  let tail: Promise<void> = Promise.resolve();

  return {
    get used() {
      return used;
    },
    async commit(bytes: number, apply: () => Promise<void>): Promise<boolean> {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const previous = tail;
      tail = gate;

      await previous;

      try {
        if (!(bytes > 0) || used + bytes > limit) return false;
        await apply();
        used += bytes;
        return true;
      } catch {
        return false;
      } finally {
        release();
      }
    },
  };
}

type ImageAttempt =
  | { ok: true; blob: Blob; contentType: string | null }
  | { ok: false; retryable: boolean; gone?: boolean };

/**
 * One attempt at reading the image bytes, giving up after `timeoutMs` (headers
 * *and* body).
 *
 * An aborted request can never reach the commit step, so a half-downloaded
 * answer cannot be mistaken for a verified photo. `retryable` separates a
 * transient airport-Wi-Fi failure (an abort, a dropped socket, a 5xx/408/429)
 * from a permanent one (a 404, or a captive portal's `200 text/html`), so the
 * retry never wastes a request on something that cannot change. `fetchImpl`
 * exists only so a unit test can prove those rules without the network.
 */
async function fetchImageBlob(
  absolute: string,
  timeoutMs: number,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal
): Promise<ImageAttempt> {
  const controller = typeof AbortController === "undefined" ? null : new AbortController();
  const timer = controller
    ? setTimeout(() => controller.abort(), Math.max(1000, timeoutMs))
    : null;
  // The per-image deadline and the traveller's Cancel share one controller, so
  // either one really tears the request down instead of waiting it out.
  const forwardAbort = () => controller?.abort();
  if (signal?.aborted) controller?.abort();
  else signal?.addEventListener("abort", forwardAbort, { once: true });

  try {
    throwIfAborted(signal);
    const response = await fetchImpl(
      absolute,
      controller ? { signal: controller.signal } : undefined
    );
    throwIfAborted(signal);
    if (!response.ok) {
      return {
        ok: false,
        // A 4xx will not change on a second try; a server hiccup might.
        retryable: response.status >= 500 || response.status === 408 || response.status === 429,
        gone: response.status === 404 || response.status === 410,
      };
    }

    // A portal that answers with `200 text/html` must never be cached as an image.
    const contentType = response.headers.get("content-type");
    if (!isImageContentType(contentType)) return { ok: false, retryable: false };

    const blob = await response.blob();
    throwIfAborted(signal);
    if (blob.size === 0) return { ok: false, retryable: true };
    if (!isImageContentType(blob.type || contentType)) return { ok: false, retryable: false };

    return { ok: true, blob, contentType };
  } catch (error) {
    if (isPackCancelled(error)) throw error;
    // Our own deadline abort or a transport reset: worth exactly one retry.
    return { ok: false, retryable: true };
  } finally {
    if (timer !== null) clearTimeout(timer);
    signal?.removeEventListener("abort", forwardAbort);
  }
}

export interface ImageFetchOptions {
  /** Per-attempt deadline. Defaults to the shipped `IMAGE_TIMEOUT_MS`. */
  timeoutMs?: number;
  /** Total attempts (2 = one retry). Clamped to 1–5 so no config can hang a pack. */
  attempts?: number;
  /** Pause between attempts. `0` is allowed so tests stay instant. */
  backoffMs?: number;
  /** Issue — mid-pack cancel: aborts the current attempt and stops retrying. */
  signal?: AbortSignal;
  /** Called when the site answered that the photo no longer exists. */
  onGone?: () => void;
  /** Test seams: no production caller passes these. */
  fetchImpl?: typeof fetch;
  wait?: (ms: number) => Promise<void>;
}

/**
 * Fetch one image, retrying a transient failure exactly once by default.
 *
 * Retries cover the transient half of the failure surface — an abort at the
 * deadline, a dropped connection, a 5xx/408/429 — because from the packer's
 * point of view those are "try again once, then skip this photo". A permanent
 * answer (a 404, a captive portal's HTML 200) skips immediately instead of
 * burning the retry. The returned `null` is the existing per-image verdict, so
 * a finally-failed picture stays an ordinary missing image, never a failed pack.
 */
export async function fetchImageWithRetry(
  absolute: string,
  options: ImageFetchOptions = {}
): Promise<{ blob: Blob; contentType: string | null } | null> {
  const requestedTimeout = Number(options.timeoutMs);
  const timeoutMs =
    Number.isFinite(requestedTimeout) && requestedTimeout > 0
      ? requestedTimeout
      : IMAGE_TIMEOUT_MS;
  const requestedAttempts = Number(options.attempts);
  const attempts = Math.min(
    5,
    Math.max(
      1,
      Number.isFinite(requestedAttempts)
        ? Math.floor(requestedAttempts)
        : IMAGE_FETCH_ATTEMPTS
    )
  );
  const requestedBackoff = Number(options.backoffMs);
  const backoffMs =
    Number.isFinite(requestedBackoff) && requestedBackoff >= 0
      ? requestedBackoff
      : IMAGE_RETRY_BACKOFF_MS;
  const wait =
    options.wait ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    throwIfAborted(options.signal);
    const fetched = await fetchImageBlob(
      absolute,
      timeoutMs,
      options.fetchImpl,
      options.signal
    );
    if (fetched.ok) return { blob: fetched.blob, contentType: fetched.contentType };
    // A permanent failure is final: retrying a 404 or an HTML portal changes
    // nothing, so the photo is skipped without the extra request.
    if (fetched.gone) options.onGone?.();
    if (!fetched.retryable) return null;
    if (attempt < attempts) await wait(backoffMs);
  }

  return null;
}

/**
 * Cache one image. Never throws: a broken image is simply `{ ok: false }`.
 *
 * `budget` enforces the 45 MB ceiling across the whole edition — on cache *hits*
 * too, so a previously cached image can never push a new edition over budget.
 * Anything that fails the content-type or size check is deleted from the cache
 * instead of being counted as verified. A network fetch gets its own 20 s
 * deadline and one automatic retry (see `fetchImageWithRetry`), so a single
 * hotspot hiccup no longer costs the traveller a photo.
 */
export async function verifyImage(
  url: string,
  cache: Cache,
  budget: ImageBudget,
  timeoutMs: number = IMAGE_TIMEOUT_MS,
  signal?: AbortSignal,
  /** My Feeds: fetch the photo here instead, and shrink it before storing. */
  feedPhotoSource?: string
): Promise<ImageVerdict> {
  const absolute = resolveUrl(url);

  try {
    throwIfAborted(signal);
    const existing = await cache.match(absolute);

    if (existing) {
      const blob = await existing.clone().blob();
      const type = existing.headers.get("content-type") ?? blob.type;

      if (!isImageContentType(type) || blob.size === 0) {
        // Captive-portal HTML or an empty body: never verify it, reclaim the space.
        await cache.delete(absolute).catch(() => false);
        return { ok: false, bytes: 0 };
      }

      // A cache hit still has to earn its bytes before it may be counted.
      const accepted = await budget.commit(blob.size, async () => {});
      throwIfAborted(signal);
      return accepted
        ? { ok: true, bytes: blob.size }
        : { ok: false, bytes: 0, reason: "full" };
    }

    let gone = false;
    const startedAt = Date.now();
    const fetched = await fetchImageWithRetry(feedPhotoSource ?? absolute, {
      timeoutMs,
      signal,
      onGone: () => {
        gone = true;
      },
    });
    const fetchMs = Date.now() - startedAt;
    if (!fetched) {
      return { ok: false, bytes: 0, fetchMs, reason: gone ? "gone" : undefined };
    }

    const blob = feedPhotoSource ? await shrinkFeedPhoto(fetched.blob) : fetched.blob;
    if (!blob) return { ok: false, bytes: 0 };
    const contentType = feedPhotoSource ? blob.type : fetched.contentType;

    const accepted = await budget.commit(blob.size, async () => {
      // The last gate before bytes land in Cache Storage: a cancel that arrived
      // while this photo was downloading must not leave it behind.
      throwIfAborted(signal);
      await cache.put(
        absolute,
        new Response(blob, {
          headers: {
            "content-type": contentType ?? blob.type ?? "image/webp",
            "content-length": String(blob.size),
          },
        })
      );
    });

    throwIfAborted(signal);
    return accepted
      ? { ok: true, bytes: blob.size, fetchMs }
      : { ok: false, bytes: 0, fetchMs, reason: "full" };
  } catch (error) {
    if (isPackCancelled(error)) throw error;
    return { ok: false, bytes: 0 };
  }
}

/**
 * Delete every image in `preflight-images-v1` that the active edition does not
 * own, and return how many entries were removed.
 *
 * Preflight keeps exactly one edition on the device, so the previous flight's
 * images are dead weight. Pruning after the Dexie swap is what keeps repeated
 * packs (and a switch to image-lite) safely under the 45 MB ceiling instead of
 * letting Cache Storage creep upward flight after flight.
 */
export async function pruneImageCache(keepUrls: Iterable<string> = []): Promise<number> {
  const cache = await openCache(IMAGE_CACHE_NAME);
  if (!cache) return 0;

  const keep = new Set<string>();
  for (const url of keepUrls) keep.add(resolveUrl(url));

  let removed = 0;

  try {
    for (const request of await cache.keys()) {
      if (keep.has(request.url)) continue;
      try {
        if (await cache.delete(request)) removed += 1;
      } catch {
        // A single undeletable entry must never fail the pack.
      }
    }
  } catch {
    return removed;
  }

  return removed;
}

/**
 * Issue — mid-pack cancel: undo only what *this* aborted run added.
 *
 * Cache Storage has no transaction, so a cancel can leave freshly downloaded
 * photos behind. The snapshot taken just before the image phase is the whole
 * safety story: an entry that existed beforehand (a kept bookmark's photo, the
 * previous edition's gallery) is never touched, and anything new is deleted.
 * Called only after every in-flight image has settled, so no late write races it.
 */
async function dropAbortedImageWrites(
  state: { cache: Cache; before: Set<string> } | null,
  keepUrls: Iterable<string> = []
): Promise<number> {
  if (!state) return 0;

  const keep = new Set<string>();
  for (const url of keepUrls) keep.add(resolveUrl(url));

  let removed = 0;
  try {
    for (const request of await state.cache.keys()) {
      if (state.before.has(request.url) || keep.has(request.url)) continue;
      try {
        if (await state.cache.delete(request)) removed += 1;
      } catch {
        // A single undeletable entry must never fail the cancel path.
      }
    }
  } catch {
    return removed;
  }

  return removed;
}

/**
 * Whether the site itself answers, not a hotel Wi-Fi login page. Only then does
 * "not found" say anything about a photo.
 */
export async function isSiteReachable(signal?: AbortSignal): Promise<boolean> {
  try {
    const response = await fetch(resolveUrl(INDEX_PATH), { cache: "no-store", signal });
    return response.ok && isCatalogIndexShape(await response.json());
  } catch {
    return false;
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
/*  Article bodies (T4)                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Lowercased haystack for the edition's instant on-device search.
 *
 * Only words the traveller can already see (title, excerpt, source, topic,
 * byline) are included — the article URL is deliberately left out so a search
 * can never be used to fingerprint what someone read.
 */
function buildSearchText(article: CatalogArticle, topicName: string): string {
  return [article.title, article.excerpt, article.sourceName, article.byline, topicName]
    .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
    .join(" ")
    .toLowerCase();
}

/**
 * Turn one planned story into a readable row. `readMinutes` uses the packer's
 * 220 wpm fallback when the catalog did not supply one, so the cover's
 * "time left" is never blank.
 *
 * `heroImage` is only kept when that exact URL was verified into Cache Storage:
 * an image-lite pack (or one whose hero download failed) must fall back to the
 * typographic cover instead of a broken photo in airplane mode.
 */
function toContentRow(
  article: CatalogArticle,
  editionId: string,
  topicName: string,
  readMinutes: number,
  heroImage: string | null
): ArticleContentRow {
  return {
    id: article.id,
    editionId,
    topicId: article.topicId,
    topicName,
    title: article.title,
    sourceId: article.sourceId,
    sourceName: article.sourceName ?? "",
    byline: article.byline,
    publishedAt: article.publishedAt,
    url: article.url,
    excerpt: article.excerpt,
    html: article.html ?? "",
    heroImage,
    imageUrls: article.imageUrls ?? [],
    wordCount: article.wordCount ?? 0,
    readMinutes,
    searchText: buildSearchText(article, topicName),
  };
}

/**
 * Give the first My Feeds stories a place to store their photo.
 *
 * The key looks like a catalog photo, so the service worker, the reader and the
 * clean-up treat both alike. Returns where each one is downloaded from.
 */
function assignFeedPhotos(articles: CatalogArticle[]): Map<string, string> {
  const sources = new Map<string, string>();
  for (const [index, article] of articles.entries()) {
    if (sources.size >= MAX_FEED_PHOTOS) break;
    const source = article.feedPhoto ? feedPhotoRequestUrl(article.feedPhoto) : null;
    if (!article.feedPhoto || !source) continue;

    const path = `./data/images/feed-${hashText(article.feedPhoto)}.webp`;
    sources.set(path, source);
    articles[index] = { ...article, heroImage: path, imageUrls: [path] };
  }
  return sources;
}

/* -------------------------------------------------------------------------- */
/*  Packing                                                                    */
/* -------------------------------------------------------------------------- */

export interface PackOptions {
  /**
   * Omit to use the saved preference; an empty list means "every topic", unless
   * `myFeedsMode` is `only`.
   */
  topicIds?: string[];
  /** Whether enabled custom feeds ride along. Omit to use the saved preference. */
  myFeedsMode?: MyFeedsMode;
  flightMinutes?: FlightMinutes;
  imageMode?: ImageMode;
  /**
   * T21: reading carried past the flight duration (1 = a strict 1:1 pack).
   * The boarding card and `packEdition()` must be given the same value so the
   * estimate can never promise less than the edition really holds.
   */
  flightBuffer?: number;
  /**
   * Coarse region used to keep regional feeds relevant. Omit to follow the
   * on-device preference (`preflight:region`, default `auto`). Tests can pass
   * an explicit code so a pack is deterministic.
   */
  region?: Region;
  onProgress?: (progress: PackProgress) => void;
  /**
   * Issue — mid-pack cancel. Aborting stops the download between phases (and
   * tears down any in-flight request); nothing already on the device is touched,
   * so a cancel can never cost the traveller the edition they were reading.
   */
  signal?: AbortSignal;
  /** Overridable for tests; never exposed in the UI. */
  maxBytes?: number;
  /** T15c-a: per-image download deadline. Overridable for tests only. */
  imageTimeoutMs?: number;
}

export interface PackResult {
  editionId: string;
  status: EditionStatus;
  articleCount: number;
  wordCount: number;
  totalBytes: number;
  verifiedImageCount: number;
  totalImages: number;
  /** T9a: verified gallery photos carried by this flight (0 for Image-lite). */
  galleryPhotos: number;
  /** Stale images removed from Cache Storage after the edition swap. */
  prunedImages: number;
  /** Photos still to be saved in the background (`photoBackfill.ts`). */
  laterPhotos: number;
  topics: string[];
  persisted: boolean;
  durationMs: number;
}

/**
 * Build one verified, offline-ready edition on this device.
 *
 * Replaces any previous edition (single active pack) so storage can never grow
 * past the ceiling across repeated packing. Bookmarked stories and unread
 * "Later" stories are the exception: their rows, bodies, reading state and
 * cached photos survive a repack (Issue #45), so changing a topic can never
 * silently lose something the traveller chose to keep.
 */
export async function packEdition(options: PackOptions = {}): Promise<PackResult> {
  const startedAt = Date.now();
  const maxBytes = options.maxBytes ?? MAX_PACK_BYTES;
  const report = options.onProgress ?? (() => {});
  const progress = emptyProgress();
  const signal = options.signal;
  // T18c-b: the ⚙ sheet can clear the edition while the card is still packing.
  // A module flag lets the sheet disable its destructive controls honestly.
  packInFlight = true;
  // T13a-c: the failure receipt is written in `catch`, after these two locals
  // would normally be out of scope. Remembering what the flight was configured
  // for is what makes a failed pack diagnosable without leaking anything.
  let failureContext: { flightMinutes: FlightMinutes | null; imageMode: ImageMode | null } = {
    flightMinutes: null,
    imageMode: null,
  };
  // Issue — mid-pack cancel: the pre-image-phase Cache Storage snapshot, read
  // inside `try` but needed by the cleanup in `catch`.
  let abortCache: { cache: Cache; before: Set<string> } | null = null;

  try {
    throwIfAborted(signal);
    const prefs = await getPreferences();
    const imageMode = options.imageMode ?? prefs.imageMode;
    const flightMinutes = options.flightMinutes ?? prefs.flightMinutes;
    const requested = options.topicIds ?? prefs.selectedTopics;
    failureContext = { flightMinutes, imageMode };

    report({ ...progress });

    const index = await fetchCatalogIndex(signal);
    const available = index.topics ?? [];
    const myFeedsMode = options.myFeedsMode ?? prefs.myFeedsMode;
    const chosen =
      requested.length || myFeedsMode === "only"
        ? available.filter((topic) => requested.includes(topic.id))
        : available;

    // v2.3d — enabled custom feeds ride the same download under `My Feeds`.
    // The local registry is read only when a feed proxy is actually configured,
    // so the public build (and any list with no enabled feed) makes zero extra
    // requests and leaves the catalog pack byte-for-byte unchanged.
    const customFeeds = myFeedsMode !== "off" && isCustomFeedProxyConfigured()
      ? readCustomFeeds().filter((feed) => feed.enabled)
      : [];
    const fetchingCustomFeeds = customFeeds.length > 0;

    if (chosen.length === 0 && !fetchingCustomFeeds) {
      throw new PackError("empty", "Pick at least one topic before downloading.");
    }

    progress.topicsTotal = chosen.length + (fetchingCustomFeeds ? 1 : 0);
    progress.phase = "topics";
    report({ ...progress });

    await trackEvent("pack_started", {
      topics: chosen.length,
      topicIds: chosen.map((topic) => topic.id).join(","),
      flightMinutes,
      imageMode,
    });

    // Fetch enabled custom feeds in parallel with the chosen catalog chapters.
    // Per-feed failures are isolated inside `fetchCustomFeeds()` (it never
    // rejects), and `.catch` is a last guard so an unexpected throw cannot
    // become an unhandled rejection if a cancel lands during the topic phase.
    const customFeedsPromise: Promise<CustomFeedsFetchResult | null> =
      fetchingCustomFeeds
        ? fetchCustomFeeds(customFeeds, { signal }).catch(() => null)
        : Promise.resolve(null);

    const settled = await Promise.allSettled(
      chosen.map((topic) =>
        readCatalogJson<TopicPayload>(
          topic.file || `./data/topics/${topic.id}.json`,
          isTopicPayloadShape,
          signal
        )
      )
    );

    const payloads: TopicPayload[] = [];
    let firstFailure: PackError | null = null;

    for (const outcome of settled) {
      if (outcome.status === "fulfilled") {
        payloads.push(outcome.value);
      } else if (!firstFailure && outcome.reason instanceof PackError) {
        firstFailure = outcome.reason;
      }

      progress.topicsDone += 1;
      report({ ...progress });
    }

    // A cancel during the topic phase beats the "nothing loaded" verdict: the
    // traveller stopped it on purpose, so it must not read as a network failure.
    throwIfAborted(signal);

    const customOutcome = await customFeedsPromise;
    throwIfAborted(signal);

    let customTopicPacked = false;
    if (customOutcome) {
      const customArticles = customOutcome.articles;
      customTopicPacked = customArticles.length > 0;
      recordCustomFeedStats(customOutcome.results);
      // Counts only — never feed URLs, titles or story text.
      await trackEvent("custom_feeds_packed", {
        feeds: customFeeds.length,
        articles: customArticles.length,
        failed: customOutcome.results.filter((result) => !result.ok).length,
      });
      if (customTopicPacked) {
        payloads.push({ topic: customOutcome.topic, articles: customArticles });
      }
      progress.topicsDone += 1;
      report({ ...progress });
    }

    if (payloads.length === 0) {
      // Keep the *real* reason (a captive-portal `invalid`, a dead `http`, a
      // `network` drop) so `pack_failed` is diagnosable, but keep the wording
      // human: the traveller only needs to know to try again on Wi-Fi.
      throw new PackError(
        firstFailure?.code ?? "empty",
        chosen.length === 0
          ? "No stories could be loaded from your feeds. Check My Feeds, or try again on Wi-Fi."
          : "No topic data could be loaded. Try again on Wi-Fi.",
        { cause: firstFailure ?? undefined }
      );
    }

    // A cancel between phases settles here, before any plan or device write.
    throwIfAborted(signal);

    // Issue #45: a repack must never cost the traveller what they deliberately
    // kept. Issue — repack freshness: these same rows tell `planPack()` which
    // stories were already finished, so the plan can deprioritise them. What to
    // *keep* is decided later, inside the write, because the traveller can still
    // bookmark or finish stories while the photos download.
    let previousReadIds = new Set<string>();
    try {
      const rows = await db.articles.toArray();
      previousReadIds = new Set(rows.filter((row) => row.isRead).map((row) => row.id));
    } catch {
      // Blocked storage simply means there is nothing to preserve.
    }

    const fewerPhotos = imageMode === "fewer";
    const plan = planPack(
      fewerPhotos
        ? payloads.map((payload) => ({
            ...payload,
            articles: payload.articles.map(withoutExtraPhotos),
          }))
        : payloads,
      flightMinutes,
      maxBytes,
      options.flightBuffer ?? FLIGHT_BUFFER,
      options.region ?? effectiveRegion(),
      // Issue — repack freshness: stories finished in the previous edition are
      // deprioritised, so the same word budget buys new reading first.
      { readIds: previousReadIds }
    );
    if (fewerPhotos) plan.articles = plan.articles.map(trimStoryPhotos);
    const feedPhotoSources =
      imageMode === "lite" ? new Map<string, string>() : assignFeedPhotos(plan.articles);
    const encoder = new TextEncoder();
    const jsonBytes = plan.articles.reduce(
      (sum, article) => sum + encoder.encode(JSON.stringify(article)).byteLength,
      0
    );
    // The meter, the "Flight ready" summary and the "Freed …" receipt must all
    // count the same two things: the story bodies written to IndexedDB plus the
    // images verified into Cache Storage. `jsonBytes` above stays the packing
    // budget (it includes metadata and is slightly larger); this is the figure
    // the traveller sees and later reclaims.
    const contentBytes = plan.articles.reduce(
      (sum, article) => sum + textByteLength(article.html),
      0
    );

    // T9a: the photo gallery is provisioned with the edition, but it is a
    // bonus. Only photos that really reached Cache Storage are recorded, and a
    // missing gallery photo never downgrades a full article pack to `partial`
    // (the boarding card's "images missing" warning is about stories).
    const galleryEntries = imageMode === "lite" ? [] : await readGallery(index, signal);
    const galleryUrls = galleryEntries.map((entry) => entry.src).filter(Boolean);

    const articleImageUrls =
      imageMode === "lite"
        ? []
        : [...new Set(plan.articles.flatMap((article) => article.imageUrls ?? []))];

    progress.phase = "images";
    // Article photos first: they are what the traveller came for, so the byte
    // budget can never be spent on gallery pictures ahead of a story's hero.
    // Deduplicated because the same file can appear under two stories (and the
    // gallery may reuse a story photo) — counting it twice would spend the
    // budget twice for one set of bytes.
    // Catalog photos before feed photos: those are already sized and budgeted.
    const isFeedPhoto = (url: string) => feedPhotoSources.has(url);
    const imageCache =
      articleImageUrls.length + galleryUrls.length > 0 ? await openCache(IMAGE_CACHE_NAME) : null;
    // Snapshot before the first byte lands, so a cancel can tell this run's
    // downloads apart from photos the traveller already owned.
    if (imageCache) {
      try {
        abortCache = {
          cache: imageCache,
          before: new Set((await imageCache.keys()).map((request) => request.url)),
        };
      } catch {
        abortCache = null;
      }
    }

    const onPhone = abortCache?.before ?? new Set<string>();
    const isNew = (url: string) => !onPhone.has(resolveUrl(url));

    // The traveller waits for the first few photos of every story and of the
    // gallery. The rest are saved while they read (`photoBackfill.ts`), except
    // the ones already on the device, which cost no wait at all.
    const leadPhotos = new Set([
      ...plan.articles.flatMap((article) => [
        ...(article.imageUrls ?? []).slice(0, FIRST_PHOTOS),
        ...(article.heroImage ? [article.heroImage] : []),
      ]),
      ...galleryUrls.slice(0, FIRST_PHOTOS),
    ]);
    const isLater = (url: string) =>
      imageCache !== null && !leadPhotos.has(url) && !isFeedPhoto(url) && isNew(url);
    const imageQueue = [
      ...new Set([
        ...articleImageUrls.filter((url) => !isFeedPhoto(url) && leadPhotos.has(url)),
        ...feedPhotoSources.keys(),
        ...articleImageUrls,
        ...galleryUrls,
      ]),
    ].filter((url) => !isLater(url));
    progress.imagesTotal = imageQueue.length;
    const imagesStartedAt = Date.now();
    report({ ...progress });

    const budget = createImageBudget(maxBytes - jsonBytes);
    const articleImageSet = new Set(articleImageUrls.filter((url) => !isLater(url)));
    const verified = new Map<string, boolean>();
    const verifiedArticleImages = { count: 0 };
    let missingArticleImages = 0;
    // A photo that did not come through now is tried again in the background,
    // unless there was no room for it.
    const retryLater = new Set<string>();
    const isPending = (url: string) => isLater(url) || retryLater.has(url);

    // Progress and the time left follow the size of the photos, not their count:
    // the big ones come first, so a count would promise a far longer wait.
    const weights = new Map<string, number>();
    for (const url of galleryUrls) weights.set(url, PHOTO_WEIGHT.gallery);
    for (const article of plan.articles) {
      (article.imageUrls ?? []).forEach((url, place) => {
        weights.set(
          url,
          place === 0
            ? PHOTO_WEIGHT.lead
            : place < SMALL_AFTER
              ? PHOTO_WEIGHT.later
              : PHOTO_WEIGHT.small
        );
      });
    }
    for (const url of feedPhotoSources.keys()) weights.set(url, PHOTO_WEIGHT.feed);
    const weightOf = (url: string) => weights.get(url) ?? PHOTO_WEIGHT.later;
    const totalWeight = imageQueue.reduce((sum, url) => sum + weightOf(url), 0);
    const newWeight = imageQueue
      .filter(isNew)
      .reduce((sum, url) => sum + weightOf(url), 0);
    let doneWeight = 0;
    let newDoneWeight = 0;
    let lanes = IMAGE_CONCURRENCY;

    // The ceiling is enforced by the budget meter, so concurrency can never
    // overshoot it. Progress is reported as each image settles.
    await runWithConcurrency(
      imageQueue,
      IMAGE_CONCURRENCY,
      async (url) => {
        // Stop before a cancelled run starts another download.
        if (signal?.aborted) return;

        try {
          const verdict = imageCache
            ? await verifyImage(
                url,
                imageCache,
                budget,
                options.imageTimeoutMs ?? IMAGE_TIMEOUT_MS,
                signal,
                feedPhotoSources.get(url)
              )
            : { ok: false, bytes: 0 };

          verified.set(url, verdict.ok);
          if (!verdict.ok && verdict.reason !== "full" && imageCache && !isFeedPhoto(url)) {
            retryLater.add(url);
          }
          if (verdict.fetchMs !== undefined) lanes = nextLaneCount(lanes, verdict.fetchMs);
          doneWeight += weightOf(url);
          if (isNew(url)) newDoneWeight += weightOf(url);

          if (verdict.ok) {
            if (articleImageSet.has(url)) verifiedArticleImages.count += 1;
          } else if (isFeedPhoto(url)) {
            // Someone else's site may refuse or drop a photo at any time. The
            // story is complete without it, so nothing is reported missing.
            articleImageSet.delete(url);
          } else if (articleImageSet.has(url)) {
            missingArticleImages += 1;
          }

          progress.imagesDone += 1;
          progress.secondsLeft = estimateSecondsLeft(
            newDoneWeight,
            newWeight,
            Date.now() - imagesStartedAt
          );
          progress.imagesShare = totalWeight > 0 ? doneWeight / totalWeight : 1;
          progress.verifiedImageCount = verifiedArticleImages.count;
          progress.totalBytes = contentBytes + budget.used;
          report({ ...progress });
        } catch (error) {
          // A cancel is not a missing photo: it stops the whole pack once every
          // other in-flight image has settled (the `throwIfAborted` below).
          if (!isPackCancelled(error)) throw error;
        }
      },
      signal,
      () => lanes
    );

    // Every in-flight image has settled, so the cleanup below cannot race a
    // late cache write. A cancel between topics and images is caught here too.
    throwIfAborted(signal);

    const imageBytes = budget.used;

    const verifiedGallery = galleryEntries.filter((entry) => verified.get(entry.src));
    const verifiedImageCount = verifiedArticleImages.count;

    // Exactly what the edition owns in Cache Storage: verified story photos
    // plus verified gallery photos. `pruneImageCache()` keeps this set only.
    const imageUrls = [
      ...new Set([
        ...articleImageUrls.filter((url) => verified.get(url)),
        ...verifiedGallery.map((entry) => entry.src),
      ]),
    ];

    const packedAt = Date.now();
    const editionId = `flight-${packedAt}`;
    const status: EditionStatus =
      plan.articles.length === 0 ? "failed" : missingArticleImages > 0 ? "partial" : "ready";

    // The last gate: nothing below may touch IndexedDB, so a cancel that landed
    // during the image phase stops here with the previous edition still intact.
    throwIfAborted(signal);

    progress.phase = "saving";
    progress.totalBytes = contentBytes + imageBytes;
    report({ ...progress });

    const persisted = await requestPersistence();

    // T4a: the readable body lives in IndexedDB, so the cover and the offline
    // search work with the radios off and never re-fetch a topic payload.
    const topicNames = new Map(payloads.map((payload) => [payload.topic.id, payload.topic.name]));
    const edition: EditionRow = {
      id: editionId,
      packedAt,
      flightMinutes,
      totalBytes: contentBytes + imageBytes,
      articleCount: plan.articles.length,
      verifiedImageCount,
      status,
      imageUrls,
      gallery: verifiedGallery,
      pendingGallery: galleryEntries.filter((entry) => isPending(entry.src)),
    };

    let keptBookmarks = 0;
    let keptImageUrls: string[] = [];

    const tables = [db.editions, db.articles, db.articleContent, db.highlights, db.queuedLinks];
    await db.transaction("rw", tables, async () => {
      // Read the current rows inside the same transaction that replaces them, so
      // a bookmark or read mark made at any point during the download counts.
      const [previousArticles, previousContents] = await Promise.all([
        db.articles.toArray(),
        db.articleContent.toArray(),
      ]);
      const articleRows: ArticleRow[] = [];
      const contentRows: ArticleContentRow[] = [];

      keptBookmarks = previousArticles.filter((row) => row.isBookmarked).length;
      // "Later" is a promise too: those stories stay in Saved until they are read,
      // so a repack that no longer carries them must not delete them. Once read,
      // they leave with the old edition, which keeps storage from growing forever.
      // The story open in the reader stays as well, so it can still be bookmarked.
      const triage = readTriageMap();
      const openStoryId = getOpenStoryId();
      const keptArticleIds = new Set(
        previousArticles
          .filter(
            (row) =>
              row.isBookmarked ||
              row.id === openStoryId ||
              (triage[row.id] === "later" && !row.isRead)
          )
          .map((row) => row.id)
      );
      const previousById = new Map(previousArticles.map((row) => [row.id, row]));

      for (const article of plan.articles) {
        const readMinutes =
          article.readMinutes ??
          Math.max(1, Math.round((article.wordCount ?? 0) / DEFAULT_WPM));
        const verifiedImages = (article.imageUrls ?? []).filter((url) => verified.get(url));
        const heroImage =
          article.heroImage && verified.get(article.heroImage)
            ? article.heroImage
            : (verifiedImages[0] ?? null);
        const pendingImages = [
          ...new Set([
            ...(article.heroImage && imageMode !== "lite" ? [article.heroImage] : []),
            ...(article.imageUrls ?? []),
          ]),
        ].filter(isPending);
        // A story that is bookmarked in both editions keeps its reading state.
        const previous = previousById.get(article.id);

        articleRows.push({
          id: article.id,
          editionId,
          topicId: article.topicId,
          readMinutes,
          isRead: previous?.isRead ?? false,
          scrollProgress: previous?.scrollProgress ?? 0,
          scrollAnchor: previous?.scrollAnchor,
          lastReadAt: previous?.lastReadAt,
          isBookmarked: previous?.isBookmarked ?? false,
          // Legacy T8b-b column; the Edition view no longer reads it.
          isDismissed: false,
          verifiedOffline: true,
          verifiedImageCount: (article.imageUrls ?? []).filter((url) => verified.get(url)).length,
          pendingImages,
          pendingHero:
            article.heroImage && pendingImages.includes(article.heroImage)
              ? article.heroImage
              : null,
          packedAt,
        });

        contentRows.push(
          toContentRow(
            article,
            editionId,
            topicNames.get(article.topicId) ?? article.topicId,
            readMinutes,
            heroImage
          )
        );
      }

      // Photos belonging to a kept story must survive the prune below, whether
      // or not that story made it into this edition.
      keptImageUrls = previousContents
        .filter((content) => keptArticleIds.has(content.id))
        .flatMap((content) => [content.heroImage, ...(content.imageUrls ?? [])])
        .filter((url): url is string => typeof url === "string" && url.length > 0);

      // One active edition: repeated packs can never accumulate past 45 MB.
      // Issue #45: bookmarked rows (and their bodies) are the exception — only
      // everything the traveller did *not* keep is deleted here.
      const removeArticleIds = previousArticles
        .filter((row) => !keptArticleIds.has(row.id))
        .map((row) => row.id);
      const removeContents = previousContents.filter((row) => !keptArticleIds.has(row.id));
      const removeContentIds = removeContents.map((row) => row.id);
      await keepStoryNames(removeContents);

      if (removeArticleIds.length > 0) await db.articles.bulkDelete(removeArticleIds);
      if (removeContentIds.length > 0) await db.articleContent.bulkDelete(removeContentIds);
      await db.editions.clear();
      await db.editions.put(edition);
      await db.articles.bulkPut(articleRows);
      await db.articleContent.bulkPut(contentRows);
    });

    // Only now that the swap committed may the old flight's images go: a failed
    // pack must never leave the traveller with an edition whose bytes vanished.
    // Kept bookmarks' photos ride along with the new edition's own images.
    const prunedImages = await pruneImageCache([...imageUrls, ...keptImageUrls]);
    notifyEditionReplaced();

    await Promise.all([
      // `my-feeds` is not a catalog chapter: its choice lives in `myFeedsMode`
      // and must never enter the catalog topic selection preference.
      ...(chosen.length > 0
        ? [setPreference("selectedTopics", chosen.map((topic) => topic.id)).catch(() => {})]
        : []),
      setPreference("flightMinutes", flightMinutes).catch(() => {}),
      setPreference("imageMode", imageMode).catch(() => {}),
    ]);

    const durationMs = Date.now() - startedAt;

    // Exactly twelve props: the optional collector blueprint drops any event
    // with more keys, and `failedImagesCount`, `prunedImages` and `flightBuffer`
    // are all derivable from the counts kept here (Issue #45).
    await trackEvent("pack_completed", {
      status,
      articleCount: plan.articles.length,
      topicCount: chosen.length + (customTopicPacked ? 1 : 0),
      verifiedImageCount,
      totalImages: articleImageSet.size,
      galleryPhotos: verifiedGallery.length,
      totalBytes: edition.totalBytes,
      wordCount: plan.wordCount,
      flightMinutes,
      imageMode,
      packDurationMs: durationMs,
      // Issue #45: how many kept stories survived this repack (a count only).
      keptBookmarks,
    });

    progress.phase = "done";
    report({ ...progress });

    return {
      editionId,
      status,
      articleCount: plan.articles.length,
      wordCount: plan.wordCount,
      totalBytes: edition.totalBytes,
      verifiedImageCount,
      totalImages: articleImageSet.size,
      galleryPhotos: verifiedGallery.length,
      prunedImages,
      laterPhotos: new Set([...articleImageUrls, ...galleryUrls].filter(isPending)).size,
      topics: [
        ...chosen.map((topic) => topic.id),
        ...(customTopicPacked ? [MY_FEEDS_TOPIC_ID] : []),
      ],
      persisted,
      durationMs,
    };
  } catch (error) {
    // Issue — mid-pack cancel: a deliberate stop is not a failure. No
    // `pack_failed` receipt, no IndexedDB write, and only this run's own new
    // downloads are removed — the previous edition keeps every byte it had.
    if (isPackCancelled(error)) {
      try {
        // Only the previous edition's *verified* image set (stories + gallery)
        // is protected on top of the snapshot; unverified URLs listed on a
        // text-only story row never claim a cache entry of their own.
        const keep: string[] = [];
        try {
          const priorEdition = await db.editions.orderBy("packedAt").last();
          if (priorEdition) keep.push(...(priorEdition.imageUrls ?? []));
        } catch {
          // Blocked storage means there is nothing to protect beyond the cache.
        }
        await dropAbortedImageWrites(abortCache, keep);
      } catch {
        // A cleanup hiccup must never turn a quiet cancel into an error.
      }
      throw error;
    }

    // `reason` is the legacy alias kept so older receipts stay comparable;
    // `errorCode` is the canonical name for new analysis.
    await trackEvent("pack_failed", {
      errorCode: error instanceof PackError ? error.code : "unknown",
      reason: error instanceof PackError ? error.code : "unknown",
      flightMinutes: failureContext.flightMinutes,
      imageMode: failureContext.imageMode,
      packDurationMs: Date.now() - startedAt,
    });

    if (error instanceof Error) throw error;
    throw new PackError("network", "Downloading failed for an unknown reason.");
  } finally {
    packInFlight = false;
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

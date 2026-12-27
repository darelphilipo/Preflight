import { db, getPreference, type EditionRow } from "../db/preflightDb";
import { trackEvent } from "./analytics";
import {
  IMAGE_CACHE_NAME,
  IMAGE_CONCURRENCY,
  MAX_PACK_BYTES,
  createImageBudget,
  isPackCancelled,
  isSiteReachable,
  openCache,
  verifyImage,
} from "./flightPacker";
import type { GalleryEntry } from "./gallery";
import { getOpenStoryId } from "./openStory";
import { isConnected, subscribeOnlineStatus } from "./useOnlineStatus";

/**
 * Saves the photos a download left for later, while the traveller reads.
 *
 * `packEdition()` hands over as soon as every story has its text and first few
 * photos. What is left is listed on the rows themselves
 * (`ArticleRow.pendingImages`, `EditionRow.pendingGallery`), so closing the app,
 * losing signal or bookmarking a story never loses track of it.
 *
 * Anything that replaces or clears the edition must take a hold first
 * (`holdPhotoBackfill()`), so no photo is written behind its back.
 */

export interface PhotoBackfillStatus {
  /**
   * `starting`: the app just opened and has not looked yet. `waiting`: photos
   * are left, but there is no connection to fetch them.
   */
  phase: "starting" | "idle" | "saving" | "waiting" | "done";
  /** Photos dealt with so far, out of `total`. */
  settled: number;
  total: number;
  /** Photos the site no longer has, or that did not fit. */
  missed: number;
  /** The part of `missed` that did not fit. */
  noRoom: number;
  /** Why it is waiting while online; it tries again by itself. */
  trouble: "connection" | "photos" | null;
}

const IDLE: PhotoBackfillStatus = {
  phase: "idle",
  settled: 0,
  total: 0,
  missed: 0,
  noRoom: 0,
  trouble: null,
};

/** Results are written in batches: a row per photo would be hundreds of writes. */
const FLUSH_EVERY_MS = 1_000;
/** This many failures in a row means the connection is gone, not the photo. */
const LOST_AFTER_MISSES = 6;
/** A photo that keeps failing while the site works is given up after this many rounds. */
const MAX_ROUNDS = 3;
/** Rounds closer together than this count as one: a short outage is one failure. */
const ROUND_GAP_MS = 20_000;
const RETRY_MS = 30_000;
const MAX_RETRY_MS = 5 * 60_000;
/** Lets the first screen paint before a leftover download resumes. */
const BOOT_DELAY_MS = 1_500;

let status: PhotoBackfillStatus = { ...IDLE, phase: "starting" };
let editionId: string | null = null;
let holds = 0;
let run: { controller: AbortController; finished: Promise<void> } | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryDelay = RETRY_MS;
const rounds = new Map<string, { count: number; at: number }>();
const statusListeners = new Set<() => void>();
const savedListeners = new Set<() => void>();

export function getPhotoBackfillStatus(): PhotoBackfillStatus {
  return status;
}

export function subscribePhotoBackfill(listener: () => void): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

/** Told after each batch is on the device and off the pending lists. */
export function subscribePhotosSaved(listener: () => void): () => void {
  savedListeners.add(listener);
  return () => savedListeners.delete(listener);
}

function setStatus(next: PhotoBackfillStatus): void {
  status = next;
  for (const listener of [...statusListeners]) listener();
}

interface Settled {
  saved: Map<string, number>;
  dropped: Set<string>;
}

/** Record a batch: the rows only ever claim photos that are really stored. */
async function writeSettled({ saved, dropped }: Settled): Promise<void> {
  await db.transaction("rw", db.editions, db.articles, async () => {
    const edition = await db.editions.orderBy("packedAt").last();
    const owned = new Set<string>();
    let storyPhotos = 0;

    for (const row of await db.articles.toArray()) {
      const pending = row.pendingImages ?? [];
      const left = pending.filter((url) => !saved.has(url) && !dropped.has(url));
      if (left.length === pending.length) continue;

      const arrived = pending.filter((url) => saved.has(url));
      await db.articles.update(row.id, {
        pendingImages: left,
        verifiedImageCount: row.verifiedImageCount + arrived.length,
      });
      if (row.editionId !== edition?.id) continue;
      for (const url of arrived) {
        if (!owned.has(url)) storyPhotos += 1;
        owned.add(url);
      }
    }
    if (!edition) return;

    const pendingGallery = edition.pendingGallery ?? [];
    const gallery = pendingGallery.filter((entry) => saved.has(entry.src));
    for (const entry of gallery) owned.add(entry.src);
    const known = new Set(edition.imageUrls ?? []);
    const added = [...owned].filter((url) => !known.has(url));
    await db.editions.update(edition.id, {
      totalBytes: added.reduce((sum, url) => sum + (saved.get(url) ?? 0), edition.totalBytes),
      verifiedImageCount: edition.verifiedImageCount + storyPhotos,
      imageUrls: [...known, ...added],
      gallery: [...(edition.gallery ?? []), ...gallery],
      pendingGallery: pendingGallery.filter(
        (entry) => !saved.has(entry.src) && !dropped.has(entry.src)
      ),
    } satisfies Partial<EditionRow>);
  });
}

async function work(signal: AbortSignal): Promise<void> {
  // "Text only" and "Fewer photos" are a wish to save data: nothing extra then.
  if ((await getPreference("imageMode")) !== "full") {
    setStatus(IDLE);
    return;
  }

  const edition = await db.editions.orderBy("packedAt").last();
  const byStory = new Map<string, string[]>();
  for (const row of await db.articles.toArray()) {
    if (row.pendingImages?.length) byStory.set(row.id, row.pendingImages);
  }
  const gallery: GalleryEntry[] = edition?.pendingGallery ?? [];
  const left = new Set([...gallery.map((entry) => entry.src), ...[...byStory.values()].flat()]);

  if ((edition?.id ?? null) !== editionId) {
    editionId = edition?.id ?? null;
    status = IDLE;
    rounds.clear();
  }
  if (left.size === 0) {
    const finished = edition && status.total > 0;
    setStatus(finished ? { ...status, phase: "done", settled: status.total } : IDLE);
    return;
  }

  const total = Math.max(status.total, left.size);
  const cache = isConnected() ? await openCache(IMAGE_CACHE_NAME) : null;
  if (signal.aborted) return;
  setStatus({
    ...status,
    phase: cache ? "saving" : "waiting",
    total,
    settled: total - left.size,
    trouble: null,
  });
  if (!cache) return;

  const budget = createImageBudget(MAX_PACK_BYTES - (edition?.totalBytes ?? 0));
  let batch: Settled = { saved: new Map(), dropped: new Set() };
  let lastFlush = Date.now();
  let flushing: Promise<void> = Promise.resolve();
  let misses = 0;
  let refused = 0;
  const failed: string[] = [];
  let sawGone = false;
  let connected = true;

  const flush = (): Promise<void> => {
    const ready = batch;
    if (ready.saved.size + ready.dropped.size === 0) return flushing;
    batch = { saved: new Map(), dropped: new Set() };
    lastFlush = Date.now();
    flushing = flushing.then(async () => {
      await writeSettled(ready);
      for (const listener of [...savedListeners]) listener();
    });
    return flushing;
  };

  const take = (): string | undefined => {
    if (signal.aborted || misses >= LOST_AFTER_MISSES) return undefined;
    // The story being read goes first.
    const open = byStory.get(getOpenStoryId() ?? "")?.find((url) => left.has(url));
    const url = open ?? left.values().next().value;
    if (url !== undefined) left.delete(url);
    return url;
  };

  const settle = (url: string, bytes: number | null, noRoom = false) => {
    if (bytes === null) batch.dropped.add(url);
    else batch.saved.set(url, bytes);
    setStatus({
      ...status,
      settled: Math.min(status.total, status.settled + 1),
      missed: status.missed + (bytes === null ? 1 : 0),
      noRoom: status.noRoom + (noRoom ? 1 : 0),
    });
  };

  const lane = async () => {
    for (let url = take(); url !== undefined; url = take()) {
      const verdict = await verifyImage(url, cache, budget, undefined, signal);
      if (verdict.ok) {
        misses = 0;
        refused = 0;
        settle(url, verdict.bytes);
      } else if (verdict.reason === "gone") {
        sawGone = true;
        failed.push(url);
      } else if (verdict.reason === "full") {
        settle(url, null, true);
        refused += 1;
        // The device or the 45 MB allowance is full: stop downloading for nothing.
        if (refused >= 3) {
          for (const rest of left) settle(rest, null, true);
          left.clear();
        }
      } else {
        misses += 1;
        failed.push(url);
      }
      if (Date.now() - lastFlush >= FLUSH_EVERY_MS) await flush();
    }
  };

  try {
    const lanes = await Promise.allSettled(Array.from({ length: IMAGE_CONCURRENCY }, lane));
    connected = misses < LOST_AFTER_MISSES && (!sawGone || (await isSiteReachable(signal)));
    if (connected && !signal.aborted) {
      const now = Date.now();
      for (const url of failed) {
        const last = rounds.get(url);
        if (last && now - last.at < ROUND_GAP_MS) continue;
        const count = (last?.count ?? 0) + 1;
        rounds.set(url, { count, at: now });
        if (count >= MAX_ROUNDS) settle(url, null);
      }
    }
    for (const outcome of lanes) {
      if (outcome.status === "rejected" && !isPackCancelled(outcome.reason)) throw outcome.reason;
    }
  } finally {
    // Also when stopped: what arrived is on the device and must be recorded.
    await flush();
  }
  if (signal.aborted) return;

  if (status.settled < status.total) {
    setStatus({ ...status, phase: "waiting", trouble: connected ? "photos" : "connection" });
    retryTimer = setTimeout(wakePhotoBackfill, retryDelay);
    retryDelay = Math.min(MAX_RETRY_MS, retryDelay * 2);
    return;
  }
  retryDelay = RETRY_MS;
  setStatus({ ...status, phase: "done" });
  void trackEvent("extra_photos_saved", {
    photos: status.total - status.missed,
    missed: status.missed,
  });
}

/** Start saving, unless it is already running or something holds it back. */
export function wakePhotoBackfill(): void {
  if (run || holds > 0) return;
  if (retryTimer !== null) clearTimeout(retryTimer);
  retryTimer = null;

  const controller = new AbortController();
  const finished = work(controller.signal)
    .catch(() => {
      // Blocked storage: the stories stay readable with the photos they have.
      setStatus(IDLE);
    })
    .then(() => {
      run = null;
      // Stopped halfway: look again, to say honestly what is left and why.
      if (controller.signal.aborted) wakePhotoBackfill();
    });
  run = { controller, finished };
}

/** Stop, wait until nothing is being written, and stay stopped until released. */
export async function holdPhotoBackfill(): Promise<() => void> {
  holds += 1;
  run?.controller.abort();
  await run?.finished;

  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds -= 1;
    wakePhotoBackfill();
  };
}

/** The photo setting changed: look again at what may be downloaded. */
export function recheckPhotoBackfill(): void {
  if (run) run.controller.abort();
  else wakePhotoBackfill();
}

/** Keep saving for as long as the app is open. Returns the function that stops it. */
export function startPhotoBackfill(): () => void {
  const boot = setTimeout(wakePhotoBackfill, BOOT_DELAY_MS);
  // Also fires when the app comes back to the foreground.
  const unsubscribe = subscribeOnlineStatus(() => {
    if (isConnected()) wakePhotoBackfill();
    else recheckPhotoBackfill();
  });
  return () => {
    clearTimeout(boot);
    unsubscribe();
  };
}

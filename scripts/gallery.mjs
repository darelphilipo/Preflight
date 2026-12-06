import { decodeEntities, stripTags } from "./feed-cleanup.mjs";

/**
 * T9a — Wikimedia Commons "Picture of the Day" gallery pipeline.
 *
 * The magazine needs one calm visual break per flight. Reddit and most photo
 * hosts answer 403 to a plain bot, so the gallery is built from Wikimedia's
 * free daily featured-content feed instead: one freely licensed Commons
 * Picture of the Day per day with a credit line and a source page.
 *
 * The endpoint is the **English Wikipedia** featured feed
 * (`/wikipedia/en/featured/YYYY/MM/DD`), whose `payload.image` is the Commons
 * Picture of the Day. The retired `/wikipedia/commons/featured` path answers
 * 404, which silently produced an empty `gallery.json`.
 *
 * Everything here is pure and side-effect free so `e2e/gallery.spec.ts` can
 * prove the normaliser against a Wikimedia-shaped fixture without a deploy or
 * any network access. `scripts/build-feeds.mjs` owns the fetching + WebP
 * re-encode and calls these helpers.
 */

/**
 * Wikimedia REST featured-content endpoint (free, no key, daily archive).
 *
 * The date is a path, not a query string: `/feed/v1/wikipedia/en/featured/2026/11/30`.
 */
export const GALLERY_API_URL = "https://api.wikimedia.org/feed/v1/wikipedia/en/featured";
/** Attribution shown under every photo (no publisher branding in the way). */
export const GALLERY_SOURCE_NAME = "Wikimedia Commons";
/** How many pictures one flight's gallery can carry. */
export const GALLERY_MAX_ENTRIES = 18;
export const GALLERY_MAX_TITLE_CHARS = 120;
export const GALLERY_MAX_CAPTION_CHARS = 240;
export const GALLERY_MAX_CREDIT_CHARS = 120;

/**
 * The builder re-encodes every photo to 960px, so it must never download a 40 MP
 * original when Commons offers a usable thumbnail. Anything narrower than this
 * is treated as too soft to upscale.
 */
export const GALLERY_MIN_SOURCE_WIDTH_PX = 480;

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_GALLERY_DAYS = 31;

function clampText(value, max) {
  const text = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return "";
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…` : text;
}

/** Flatten wiki markup + entities into one readable line. */
function cleanWikiText(value, max) {
  return clampText(stripTags(decodeEntities(String(value ?? ""))), max);
}

/** `2026-11-30`, or `""` for anything that is not a real date. */
export function galleryDayKey(value) {
  const source = value instanceof Date ? value : new Date(String(value ?? ""));
  if (Number.isNaN(source.getTime())) return "";
  return source.toISOString().slice(0, 10);
}

/**
 * The days to ask Commons for, newest first.
 *
 * Newest first matters: `normalizeGalleryEntries()` keeps the first entry it
 * sees for a repeated picture, so today's photo wins over yesterday's.
 */
export function galleryDayKeys(endDate, count = GALLERY_MAX_ENTRIES) {
  const end = galleryDayKey(endDate);
  if (!end) return [];

  const requested = Number(count);
  const total =
    Number.isFinite(requested) && requested > 0
      ? Math.min(Math.round(requested), MAX_GALLERY_DAYS)
      : GALLERY_MAX_ENTRIES;

  const anchor = Date.parse(`${end}T00:00:00.000Z`);
  return Array.from({ length: total }, (_, index) =>
    new Date(anchor - index * DAY_MS).toISOString().slice(0, 10)
  );
}

/** The exact REST URL for one archive day (invalid days fall back to the feed root). */
export function galleryRequestUrl(day) {
  const key = galleryDayKey(day || new Date());
  if (!key) return GALLERY_API_URL;
  const [year, month, date] = key.split("-");
  return `${GALLERY_API_URL}/${year}/${month}/${date}`;
}

/**
 * Tag one day's featured payload with the day it was requested for.
 *
 * The featured feed answers `tfa` / `mostread` / `image` / `onthisday` and
 * carries **no** `date` field, so the caller's day is the only source of truth
 * for the photo's date. Without this tag `parseGalleryEntry()` (correctly)
 * refuses the payload and the gallery ships empty.
 */
export function tagGalleryPayload(payload, day) {
  const key = galleryDayKey(day);
  if (!key || !payload || typeof payload !== "object") return payload;
  return { ...payload, date: key };
}

/**
 * Commons file names often end with the photographer's camera numbering, e.g.
 * `Harbour at dawn -- 2025 -- 9137.jpg` or `Sparrow (d.j.b.) 08.jpg`. That is
 * archive bookkeeping, not part of the picture's name, so it is stripped before
 * the title reaches a traveller. The patterns are deliberately narrow: a year
 * and sequence separated by `--`, or initials in parentheses followed by a
 * short frame number. A legitimate parenthetical (`River (North) 2`) survives.
 */
const CAMERA_FILE_SUFFIXES = [
  /\s+--\s*\d{4}\s*--\s*\d{2,6}\s*$/i,
  /\s*\(\s*(?:[a-z]\.){1,4}\s*\)\s*\d{1,4}\s*$/i,
];

function stripCameraFileNumber(text) {
  let out = text;
  for (const pattern of CAMERA_FILE_SUFFIXES) out = out.replace(pattern, "");
  out = out.replace(/\s+/g, " ").trim();
  return out || text;
}

/**
 * Commons file titles arrive as `File:Sunset_over_the_Baltic_Sea.jpg`.
 *
 * A traveller should read "Sunset over the Baltic Sea", so the namespace, the
 * extension and the underscores all go.
 */
export function galleryEntryTitle(value) {
  const decoded = decodeEntities(String(value ?? "")).replace(/^file:/i, "").trim();
  const withoutExtension = decoded.replace(/\.(?:jpe?g|png|gif|webp|tiff?|svg)$/i, "");
  return clampText(
    stripCameraFileNumber(withoutExtension.replace(/_/g, " ")),
    GALLERY_MAX_TITLE_CHARS
  );
}

/** Stable, readable id so a repeated picture is never listed twice. */
export function galleryEntryId(title) {
  const slug = String(title ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return slug ? `commons-${slug}` : "";
}

/**
 * Pick the source photo to download.
 *
 * The smallest candidate that is still wide enough wins, because the builder
 * re-encodes to 960px regardless — downloading a multi-megabyte original only
 * to shrink it would slow the deploy and waste the image budget.
 */
export function pickGalleryImageSource(image) {
  const candidates = [image?.thumbnail, image?.image]
    .map((candidate) => ({
      source: typeof candidate?.source === "string" ? candidate.source.trim() : "",
      width: Number(candidate?.width) || 0,
      height: Number(candidate?.height) || 0,
    }))
    .filter((candidate) => /^https?:\/\//i.test(candidate.source));

  if (candidates.length === 0) return null;

  const usable = candidates.filter(
    (candidate) => candidate.width >= GALLERY_MIN_SOURCE_WIDTH_PX
  );
  if (usable.length > 0) {
    return [...usable].sort((a, b) => a.width - b.width)[0];
  }

  // Every candidate is small: the original is still the best of the two.
  return candidates[candidates.length - 1];
}

/**
 * Normalise one day of the Commons featured feed into a gallery entry.
 *
 * Returns `null` for anything that cannot become an honest photo card: no
 * image, no title, or no fetchable source. The build then simply skips that day
 * instead of shipping a broken frame into airplane mode.
 */
export function parseGalleryEntry(payload, options = {}) {
  const day = galleryDayKey(payload?.date ?? options.date);
  if (!day) return null;

  const image = payload?.image;
  if (!image) return null;

  const title = galleryEntryTitle(image.title);
  const id = galleryEntryId(title);
  const source = pickGalleryImageSource(image);
  if (!title || !id || !source) return null;

  const filePage =
    typeof image.file_page === "string" && /^https?:\/\//i.test(image.file_page)
      ? image.file_page.trim()
      : "";

  return {
    id,
    date: day,
    title,
    caption: cleanWikiText(
      image.description?.text ?? image.description?.html ?? "",
      GALLERY_MAX_CAPTION_CHARS
    ),
    artist: cleanWikiText(image.artist?.text ?? image.artist?.html ?? "", GALLERY_MAX_CREDIT_CHARS),
    credit: cleanWikiText(image.credit?.text ?? "", GALLERY_MAX_CREDIT_CHARS),
    filePage,
    /** Remote source; the builder replaces it with the local WebP path. */
    src: source.source,
    width: source.width,
    height: source.height,
  };
}

/**
 * Turn several days of payloads into one newest-first, de-duplicated gallery.
 *
 * A picture can be featured on more than one day; the newest occurrence wins so
 * the spread never repeats a photo.
 */
export function normalizeGalleryEntries(payloads, options = {}) {
  const requested = Number(options.maxEntries);
  const maxEntries =
    Number.isFinite(requested) && requested > 0
      ? Math.min(Math.round(requested), GALLERY_MAX_ENTRIES)
      : GALLERY_MAX_ENTRIES;

  const parsed = [];
  for (const payload of Array.isArray(payloads) ? payloads : []) {
    const entry = parseGalleryEntry(payload, { date: payload?.date });
    if (entry) parsed.push(entry);
  }

  parsed.sort((a, b) => b.date.localeCompare(a.date));

  const seen = new Set();
  const entries = [];
  for (const entry of parsed) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    entries.push(entry);
  }

  return entries.slice(0, maxEntries);
}

/**
 * T9a — the client half of the Wikimedia Commons photo gallery.
 *
 * `scripts/gallery.mjs` builds `public/data/gallery.json` at deploy time; this
 * module is the only place the app reads it. Keeping the payload validation
 * here (rather than in the packer or the component) means a captive portal's
 * HTML 200, an absent file or a stale payload all degrade to "no gallery"
 * instead of a broken photo frame in airplane mode.
 *
 * Nothing here touches the network: the packer caches the JSON + photos, and
 * the gallery renders from `edition.gallery` (T9b).
 */

/**
 * How many pictures one flight's gallery can carry.
 *
 * Mirrors `GALLERY_MAX_ENTRIES` in `scripts/gallery.mjs` (the script cannot
 * import app TS, and the browser must not bundle a Node script), so
 * `e2e/gallery.spec.ts` asserts the two values stay equal.
 */
export const MAX_GALLERY_ENTRIES = 6;

export interface GalleryEntry {
  id: string;
  /** `YYYY-MM-DD` the picture was featured on Commons. */
  date: string;
  title: string;
  caption?: string;
  artist?: string;
  credit?: string;
  /** Same-origin Commons file page (never required for offline viewing). */
  filePage?: string;
  /** Catalog-relative path, e.g. `./data/images/ab12cd34ef56.webp`. */
  src: string;
  width?: number;
  height?: number;
  bytes?: number;
}

export interface GalleryPayload {
  version?: number;
  generatedAt?: string;
  source?: string;
  entries: GalleryEntry[];
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asNumber(value: unknown): number | undefined {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

function asOptional(value: unknown): string | undefined {
  const text = asString(value);
  return text.length > 0 ? text : undefined;
}

/** Structural guard. `response.ok` proves nothing behind a captive portal. */
export function isGalleryPayload(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  return Array.isArray((value as { entries?: unknown }).entries);
}

/**
 * Validate + de-duplicate a gallery payload into renderable entries.
 *
 * An entry that cannot be drawn honestly (no id, title or local `src`) is
 * dropped, and the list is capped at `MAX_GALLERY_ENTRIES` so a hand-edited
 * payload cannot turn the spread into an endless scroll.
 */
export function galleryEntriesFrom(payload: unknown): GalleryEntry[] {
  if (!isGalleryPayload(payload)) return [];

  const seen = new Set<string>();
  const entries: GalleryEntry[] = [];

  for (const raw of (payload as GalleryPayload).entries) {
    if (!raw || typeof raw !== "object") continue;

    const entry = raw as Partial<GalleryEntry>;
    const id = asString(entry.id);
    const src = asString(entry.src);
    const title = asString(entry.title);
    if (!id || !src || !title || seen.has(id)) continue;

    seen.add(id);
    entries.push({
      id,
      date: asString(entry.date),
      title,
      caption: asOptional(entry.caption),
      artist: asOptional(entry.artist),
      credit: asOptional(entry.credit),
      filePage: asOptional(entry.filePage),
      src,
      width: asNumber(entry.width),
      height: asNumber(entry.height),
      bytes: asNumber(entry.bytes),
    });

    if (entries.length >= MAX_GALLERY_ENTRIES) break;
  }

  return entries;
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** `2026-11-30` → `30 Nov 2026` (UTC, so the label never shifts by timezone). */
export function formatGalleryDate(date: string): string {
  const parsed = Date.parse(`${asString(date)}T00:00:00.000Z`);
  if (!Number.isFinite(parsed)) return "";

  const value = new Date(parsed);
  return `${value.getUTCDate()} ${MONTHS[value.getUTCMonth()]} ${value.getUTCFullYear()}`;
}

/**
 * The line under a photo. A missing description falls back to a calm, honest
 * sentence instead of leaving the picture unexplained.
 */
export function galleryCaption(entry: GalleryEntry): string {
  return (
    entry.caption?.trim() ||
    `A freely licensed photograph published by Wikimedia Commons${
      entry.date ? ` on ${formatGalleryDate(entry.date)}` : ""
    }.`
  );
}

/** `Jane Doe · CC BY-SA 4.0 · Wikimedia Commons`, without duplicate parts. */
export function galleryCredit(entry: GalleryEntry): string {
  const parts = [entry.artist, entry.credit, "Wikimedia Commons"]
    .map((part) => (part ?? "").trim())
    .filter((part, index, all) => part.length > 0 && all.indexOf(part) === index);
  return parts.join(" · ");
}

/** Aspect ratio for a stable layout before the WebP has decoded. */
export function galleryAspectRatio(entry: GalleryEntry): number {
  if (!entry.width || !entry.height || entry.height <= 0) return 4 / 3;
  return entry.width / entry.height;
}

/** The edition's gallery, or an empty list for builds that shipped none. */
export function galleryFromEdition(gallery: GalleryEntry[] | undefined): GalleryEntry[] {
  return Array.isArray(gallery) ? gallery.slice(0, MAX_GALLERY_ENTRIES) : [];
}

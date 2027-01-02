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
export const MAX_GALLERY_ENTRIES = 18;

/**
 * T9d — how many pictures the back-of-the-magazine spread can carry once the
 * Wikimedia photos are joined by the flight's memes and comics.
 *
 * Deliberately larger than `MAX_GALLERY_ENTRIES`: that cap protects the
 * Wikimedia payload (18 featured photos), while this one leaves room for the
 * flight's comics and memes on top without letting the rail become an endless
 * strip. Wikimedia photos come first so the bonus photo spread is never pushed
 * out by a chatty meme chapter.
 */
export const MAX_SPREAD_ENTRIES = 24;

export interface GalleryEntry {
  id: string;
  /** `YYYY-MM-DD` the picture was featured on Commons. */
  date: string;
  title: string;
  caption?: string;
  artist?: string;
  credit?: string;
  /**
   * T9d — where the picture came from. Wikimedia entries leave this empty (the
   * credit line defaults to Wikimedia Commons); a packed meme or comic carries
   * its source name so the credit never misattributes it.
   */
  source?: string;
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
      source: asOptional(entry.source),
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
 * T19b-c — the timeless tile label.
 *
 * A wall tile names *where* the picture came from, never the day it was featured:
 * a `29 NOV 2026` stamp made a favourites wall read like a stale archive, and
 * several packed memes and comics share one date, so the stamp said nothing the
 * traveller could use. Wikimedia entries carry no `source` field (they are the
 * default), so they fall back to the Commons label; the full date and credit are
 * still shown inside the lightbox viewer.
 */
export function gallerySourceLabel(entry: GalleryEntry): string {
  return entry.source?.trim() || "Wikimedia Commons";
}

/**
 * The line under a photo. A missing description falls back to a calm, honest
 * sentence instead of leaving the picture unexplained.
 */
export function galleryCaption(entry: GalleryEntry): string {
  const source = gallerySourceLabel(entry);
  return (
    entry.caption?.trim() ||
    `A freely licensed picture published by ${source}${
      entry.date ? ` on ${formatGalleryDate(entry.date)}` : ""
    }.`
  );
}

/** `Jane Doe · CC BY-SA 4.0 · Wikimedia Commons`, without duplicate parts. */
export function galleryCredit(entry: GalleryEntry): string {
  const parts = [entry.artist, entry.credit, gallerySourceLabel(entry)]
    .map((part) => (part ?? "").trim())
    .filter((part, index, all) => part.length > 0 && all.indexOf(part) === index);
  return parts.join(" · ");
}

/** The edition's gallery, or an empty list for builds that shipped none. */
export function galleryFromEdition(gallery: GalleryEntry[] | undefined): GalleryEntry[] {
  return Array.isArray(gallery) ? gallery.slice(0, MAX_GALLERY_ENTRIES) : [];
}

/* -------------------------------------------------------------------------- */
/*  T9d — memes and comics join the back-of-the-magazine spread.              */
/* -------------------------------------------------------------------------- */

/** The old chapter that held nothing but single-image posts. */
const VISUAL_TOPIC_IDS = new Set(["visuals"]);

/**
 * Feeds whose posts *are* the picture. Matched by source name because the packed
 * body keeps the display name, not the feed id. Light & Fun as a whole does not
 * count: it also carries articles (Bored Panda, Mental Floss, Atlas Obscura),
 * whose lead photo says nothing on its own.
 */
const PICTURE_SOURCE_NAMES = new Set([
  "lemmy memes",
  "lemmy photography",
  "nasa image of the day",
  "xkcd",
  "smbc",
  "existential comics",
  "war and peas",
  "loading artist",
  "poorly drawn lines",
]);

/** The slice of an edition story the gallery needs (keeps this module pure). */
export interface GalleryStoryContent {
  topicId?: string;
  sourceName?: string;
  title?: string;
  excerpt?: string;
  url?: string;
  publishedAt?: string;
  heroImage?: string | null;
}

export interface GalleryStory {
  article: { id: string };
  content: GalleryStoryContent | null;
}

/** A meme, photo post or comic strip — never the lead photo of an article. */
export function isVisualGalleryStory(story: GalleryStory): boolean {
  const content = story.content;
  if (!content) return false;
  if (VISUAL_TOPIC_IDS.has(content.topicId ?? "")) return true;
  return PICTURE_SOURCE_NAMES.has((content.sourceName ?? "").trim().toLowerCase());
}

/** `2026-11-30T10:00:00.000Z` → `2026-11-30`, or `""` when unparseable. */
function galleryDateOf(publishedAt: string | undefined): string {
  const text = asString(publishedAt);
  if (!/^\d{4}-\d{2}-\d{2}/.test(text) || !Number.isFinite(Date.parse(text))) return "";
  return text.slice(0, 10);
}

/**
 * Turn packed memes/comics into gallery entries.
 *
 * Only the packer-verified `heroImage` may be used (ADR-008/012): a story whose
 * photo failed verification has no picture to show in airplane mode, so it is
 * simply not part of the spread. The story's title, excerpt and source become
 * the caption and credit, and its link is the source page.
 */
export function visualGalleryEntries(stories: GalleryStory[]): GalleryEntry[] {
  const entries: GalleryEntry[] = [];

  for (const story of stories) {
    const content = story.content;
    if (!content || !isVisualGalleryStory(story)) continue;

    const src = asString(content.heroImage);
    const title = asString(content.title);
    if (!src || !title) continue;

    entries.push({
      id: `visual-${story.article.id}`,
      date: galleryDateOf(content.publishedAt),
      title,
      caption: asOptional(content.excerpt),
      // A visual with no source name must never fall back to the Wikimedia
      // credit; "Preflight visual" is the honest generic label.
      source: asOptional(content.sourceName) ?? "Preflight visual",
      filePage: asOptional(content.url),
      src,
    });
  }

  return entries;
}

/**
 * The combined spread: verified Wikimedia photos first, then the flight's memes
 * and comics, de-duplicated by image path and capped so the rail stays calm.
 *
 * Issue #27 — an entry without a real `src` (or a title to caption it) is not a
 * picture and must never reserve an empty tile in the wall or an interlude.
 */
export function mergeGalleryEntries(
  editionGallery: GalleryEntry[] | undefined,
  stories: GalleryStory[] = []
): GalleryEntry[] {
  const seen = new Set<string>();
  const merged: GalleryEntry[] = [];

  for (const entry of [...galleryFromEdition(editionGallery), ...visualGalleryEntries(stories)]) {
    if (!asString(entry.id) || !asString(entry.src) || !asString(entry.title)) continue;
    if (seen.has(entry.src)) continue;
    seen.add(entry.src);
    merged.push(entry);
  }

  return merged.slice(0, MAX_SPREAD_ENTRIES);
}

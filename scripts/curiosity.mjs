import { clampExcerpt, decodeEntities, stripTags } from "./feed-cleanup.mjs";
import { summariseTopicStats } from "./feed-regions.mjs";
import { galleryDayKeys } from "./gallery.mjs";

/**
 * T9c — Wikipedia "curiosity reads".
 *
 * News feeds go quiet on a long flight (or a holiday), so the magazine carries
 * an evergreen chapter as well: Wikimedia's featured-content feed is free,
 * keyless and archives every day, and it hands us a Featured Article plus the
 * day's On This Day entries — exactly the "rabbit hole" a traveller wants when
 * there is nothing new to read.
 *
 * The build normalises them into ordinary topic articles and folds them into
 * `public/data/topics/light.json`, so the boarding card, packer, cover, reader
 * and offline search need no special case at all.
 *
 * Everything here is pure and side-effect free so `e2e/curiosity.spec.ts` can
 * prove the normaliser against a Wikimedia-shaped fixture without a deploy or
 * any network access. `scripts/build-feeds.mjs` owns the fetching, Readability
 * extraction and WebP re-encode.
 */

/** Wikimedia REST featured-content endpoint (free, no key, daily archive). */
export const CURIOSITY_API_URL = "https://api.wikimedia.org/feed/v1/wikipedia/en/featured";
/** Attribution for the chapter and every card. */
export const CURIOSITY_SOURCE_NAME = "Wikipedia";
/**
 * Issue — Wikipedia reads are folded into the **Light & Fun** chapter so the
 * boarding card stays at eleven mainstream pills instead of advertising a
 * separate twelfth "Curiosity" chapter.
 */
export const CURIOSITY_TOPIC_ID = "light";
export const CURIOSITY_TOPIC_NAME = "Light & Fun";
/** How many stories one build may add to the chapter. */
export const CURIOSITY_MAX_ARTICLES = 6;
/** How many archive days a build may ask for (today first). */
export const CURIOSITY_MAX_DAYS = 7;
export const CURIOSITY_DEFAULT_DAYS = 2;
export const CURIOSITY_MAX_TITLE_CHARS = 140;
export const CURIOSITY_MAX_EXCERPT_CHARS = 220;
/** Below this a Wikipedia stub is not worth a chapter slot. */
export const CURIOSITY_MIN_WORDS = 150;
/**
 * Above this a single entry would swallow a short flight edition.
 *
 * Wikimedia's featured articles are routinely 5,000–9,000 words (a 44-minute
 * read), which is more than a 1-hour flight packs in total. A read longer than
 * ~3,000 words (~14 minutes at 220 wpm) is skipped rather than shipped.
 */
export const CURIOSITY_MAX_WORDS = 3000;

/** True when a curiosity read is too long to keep in the chapter. */
export function isCuriosityTooLong(wordCount) {
  const words = Number(wordCount);
  return Number.isFinite(words) && words > CURIOSITY_MAX_WORDS;
}

/**
 * How many reads a build may keep in total.
 *
 * `feeds.json` calls the knob `maxArticles`; older configs (and the per-day
 * picker) call it `maxItems`. Reading only `maxItems` silently ignored the
 * declared 10 and fell back to the 6 default, so both names are honoured before
 * the shared fallback. Non-positive junk is treated as "not set".
 */
export function resolveCuriosityLimit(settings) {
  const requested = Number(settings?.maxArticles ?? settings?.maxItems);
  return Number.isFinite(requested) && requested > 0
    ? Math.round(requested)
    : CURIOSITY_MAX_ARTICLES;
}

function clampText(value, max) {
  const text = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return "";
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…` : text;
}

/** `2026-11-30`, or `""` for anything that is not a real date. */
export function curiosityDayKey(value) {
  const source = value instanceof Date ? value : new Date(String(value ?? ""));
  if (Number.isNaN(source.getTime())) return "";
  return source.toISOString().slice(0, 10);
}

/**
 * The archive days to ask for, newest first.
 *
 * Delegates to the gallery's day helper because both archives are keyed by the
 * same UTC date; only the count ceiling differs.
 */
export function curiosityDayKeys(endDate, count = CURIOSITY_DEFAULT_DAYS) {
  const requested = Number(count);
  const total =
    Number.isFinite(requested) && requested > 0
      ? Math.min(Math.round(requested), CURIOSITY_MAX_DAYS)
      : CURIOSITY_DEFAULT_DAYS;
  return galleryDayKeys(endDate, total);
}

/** The REST URL for one archive day, e.g. `/featured/2026/11/30`. */
export function curiosityFeedUrl(day) {
  const key = curiosityDayKey(day || new Date());
  if (!key) return CURIOSITY_API_URL;
  const [year, month, date] = key.split("-");
  return `${CURIOSITY_API_URL}/${year}/${month}/${date}`;
}

/** The human-readable article URL (what the reader links to / exports). */
export function curiosityArticleUrl(title) {
  const cleaned = String(title ?? "").replace(/\s+/g, "_").trim();
  return cleaned ? `https://en.wikipedia.org/wiki/${encodeURIComponent(cleaned)}` : "";
}

/** The REST HTML endpoint the builder extracts the readable body from. */
export function curiosityArticleHtmlUrl(title) {
  const cleaned = String(title ?? "").replace(/\s+/g, "_").trim();
  return cleaned
    ? `https://en.wikipedia.org/api/rest_v1/page/html/${encodeURIComponent(cleaned)}`
    : "";
}

/** Wikimedia titles arrive underscored and occasionally entity-encoded. */
export function curiosityTitle(value) {
  const decoded = decodeEntities(stripTags(String(value ?? "")))
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return clampText(decoded, CURIOSITY_MAX_TITLE_CHARS);
}

/** One clamped, entity-decoded line for the card preview. */
export function curiosityExcerpt(value) {
  const text = decodeEntities(stripTags(String(value ?? "")))
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return "";
  // One honest ellipsis: a sentence that already ends in a full stop must not
  // ship as "graves.…".
  return clampExcerpt(text, CURIOSITY_MAX_EXCERPT_CHARS);
}

/** A featured payload must carry at least one usable section. */
export function isFeaturedPayload(payload) {
  if (!payload || typeof payload !== "object") return false;
  const hasTfa = Boolean(payload.tfa) && typeof payload.tfa === "object";
  const hasOnThisDay = Array.isArray(payload.onthisday) && payload.onthisday.length > 0;
  return hasTfa || hasOnThisDay;
}

function httpUrl(value) {
  return typeof value === "string" && /^https?:\/\//i.test(value.trim())
    ? value.trim()
    : "";
}

function normalizePage(page, day, kind) {
  if (!page || typeof page !== "object") return null;

  const title = curiosityTitle(
    page.titles?.normalized || page.titles?.display || page.titles?.canonical || ""
  );
  if (!title) return null;

  const url = httpUrl(page.content_urls?.desktop?.page) || curiosityArticleUrl(title);
  if (!url) return null;

  const summary = curiosityExcerpt(page.extract || page.description || "");
  const imageSrc = httpUrl(page.thumbnail?.source);

  return {
    title,
    url,
    summary,
    imageSrc,
    kind,
    year: Number(page.year) || 0,
    // Equal timestamps keep the payload's own order (Featured Article first),
    // because `Array.prototype.sort` is stable.
    publishedAt: `${day}T00:00:00.000Z`,
  };
}

/**
 * Turn one archive day into ordered, de-duplicated curiosity items.
 *
 * The Featured Article leads, then the day's On This Day entries (newest year
 * first). Anything without a title or a readable link is skipped rather than
 * shipped as a blank card.
 */
export function pickCuriosityItems(payload, options = {}) {
  const day = curiosityDayKey(options.day ?? payload?.date);
  if (!day || !isFeaturedPayload(payload)) return [];

  const requested = Number(options.maxItems);
  const maxItems =
    Number.isFinite(requested) && requested > 0
      ? Math.min(Math.round(requested), CURIOSITY_MAX_ARTICLES)
      : CURIOSITY_MAX_ARTICLES;

  const items = [];
  const featured = normalizePage(payload.tfa, day, "featured");
  if (featured) items.push(featured);

  const onThisDay = Array.isArray(payload.onthisday) ? [...payload.onthisday] : [];
  onThisDay.sort((a, b) => (Number(b?.year) || 0) - (Number(a?.year) || 0));

  for (const entry of onThisDay) {
    const page = Array.isArray(entry?.pages) ? entry.pages[0] : entry;
    const item = normalizePage(page, day, "onthisday");
    if (!item) continue;
    if (!item.year) item.year = Number(entry?.year) || 0;
    items.push(item);
  }

  const seen = new Set();
  const picked = [];
  for (const item of items) {
    const key = item.url.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(item);
    if (picked.length >= maxItems) break;
  }

  return picked;
}

/** The exact payload `scripts/build-feeds.mjs` writes for the chapter. */
export function curiosityTopicPayload(articles, generatedAt) {
  return {
    generatedAt,
    topic: { id: CURIOSITY_TOPIC_ID, name: CURIOSITY_TOPIC_NAME },
    articles: Array.isArray(articles) ? articles : [],
  };
}

/** The index entry that makes the chapter an ordinary boarding-card pill. */
export function curiosityIndexEntry(articles) {
  const list = Array.isArray(articles) ? articles : [];
  const stats = summariseTopicStats(list);
  return {
    id: CURIOSITY_TOPIC_ID,
    name: CURIOSITY_TOPIC_NAME,
    articleCount: stats.articleCount,
    wordCount: stats.wordCount,
    estimatedBytes: stats.estimatedBytes,
    extraPhotoBytes: stats.extraPhotoBytes,
    regions: stats.regions,
    file: `./data/topics/${CURIOSITY_TOPIC_ID}.json`,
  };
}

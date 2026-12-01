import { decodeEntities, stripTags } from "../feed-cleanup.mjs";

/**
 * T11a — shared helpers for the source-adapter layer.
 *
 * A "source" is one entry in `feeds.json`. Every source, whatever it speaks
 * (RSS/Atom, JSON Feed 1.1, or a future static list), is normalised here into a
 * single `RawItem` before `scripts/build-feeds.mjs` runs the shared pipeline:
 * Readability → `cleanArticleHtml` → DOMPurify → the 640px WebP re-encode →
 * the flight budget.
 *
 * Keeping `RawItem` narrow is deliberate. An adapter answers exactly three
 * questions — *what is this story, where does it live, what text did the
 * publisher actually give us* — and adds no policy. Word counts, paywall
 * detection, promo filtering, image localisation and the byte budget all stay
 * in the builder, so a new adapter can never invent a second content model or
 * a second definition of "a story that ships".
 *
 * Everything here is pure and side-effect free: no network, no filesystem, no
 * `process.cwd()`. That is what lets `e2e/feed-adapters.spec.ts` prove the
 * normaliser in Node on both viewports without a deploy.
 */

/**
 * One normalised story, before any cleaning, budget or filtering.
 *
 * @typedef {object} RawItem
 * @property {string} title       Decoded, whitespace-collapsed headline ("" when absent).
 * @property {string} url         Absolute-ish story URL as published ("" when absent).
 * @property {string} html        Publisher body/content markup, *unsanitized*.
 * @property {string} summary     The publisher's own subtitle/dek, *unsanitized*.
 * @property {string} byline      Author name as published ("" when absent).
 * @property {string} publishedAt Raw date string as published ("" when absent).
 * @property {string|null} imageUrl  Publisher-supplied hero image, if any.
 * @property {string|null} titleAttribute Alt/title text of the body's first image
 *   (xkcd puts the joke in `title="…"`, so the caption needs it).
 * @property {string|null} externalUrl Canonical off-site URL when the item points
 *   somewhere other than its own `url` (JSON Feed `external_url`).
 */

/** A malformed feed. `code` is stable so callers (and partners) can act on it. */
export class FeedParseError extends Error {
  /**
   * @param {"unknown-type"|"invalid-json"|"invalid-jsonfeed"|"invalid-static"|"invalid-rss"|"http"|"network"|"not-found"} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = "FeedParseError";
    this.code = code;
  }
}

/** Always an array: XML/JSON feeds freely mix "one" and "many". */
export function asArray(value) {
  if (!value) return [];
  return Array.isArray(value) ? value : [value];
}

/**
 * Flatten a fast-xml-parser node to a string.
 * Text nodes arrive as `"…"`, `{ "#text": "…" }` or `{ "@_href": "…" }`.
 */
export function extractText(value) {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (typeof value === "object") {
    if (typeof value["#text"] === "string") return value["#text"];
    if (typeof value["@_href"] === "string") return value["@_href"];
  }
  return "";
}

/**
 * One-line headline: decode entities (`Alaska&#039;s` → `Alaska's`) and collapse
 * whitespace. Decoding happens *before* the collapse so `&nbsp;` cannot survive
 * as a literal 6-character string in a card.
 */
export function normalizeTitle(value) {
  /**
   * Collapsing after decoding is what turns `A&nbsp;story` into `A story`
   * instead of leaving the entity in the headline.
   */
  return decodeEntities(String(value ?? ""))
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Keep only absolute `http(s)` URLs. A feed that publishes `javascript:alert(1)`
 * as a story link must not reach the catalog at all — the reader treats `url`
 * as data, but the packer and the Saved tab will happily render it.
 */
export function safeExternalUrl(value, base) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  try {
    const resolved = base ? new URL(raw, base) : new URL(raw);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return "";
    return resolved.toString();
  } catch {
    return "";
  }
}

/**
 * Return an ISO timestamp only when the published date is real.
 * `publishedAt` feeds newest-first ordering across the whole topic, so a garbage
 * date must be visibly absent rather than a `NaN` that sorts unpredictably.
 */
export function toIsoDate(value) {
  const raw = extractText(value) || String(value ?? "");
  if (!raw.trim()) return "";
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? "" : new Date(parsed).toISOString();
}

/** The alt/title of the body's first image — used for comic captions. */
export function firstImageTitle(html) {
  // Quote-aware: an apostrophe inside a `"…"` attribute (xkcd's jokes are full
  // of them) must not end the capture early.
  const match = String(html ?? "").match(
    /<img\b[^>]*?\b(?:title|alt)\s*=\s*(?:"([^"]{3,300})"|'([^']{3,300})')/i
  );
  const raw = match?.[1] ?? match?.[2] ?? "";
  if (!raw) return null;
  const cleaned = normalizeTitle(raw);
  return cleaned || null;
}

/** The `src` of the body's first image, as a usable absolute URL. */
export function firstImageSource(html, base) {
  const match = String(html ?? "").match(
    /<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')/i
  );
  const raw = match?.[1] ?? match?.[2] ?? "";
  if (!raw) return null;
  return safeExternalUrl(decodeEntities(raw), base) || null;
}

/** Escape text so a plain-text body can become safe paragraph markup. */
export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

/**
 * Turn a plain-text body into paragraph markup.
 * JSON Feed allows `content_text` instead of `content_html`; the shared pipeline
 * only understands HTML, and an unmarked wall of text would lose its breaks.
 */
export function textToParagraphs(value) {
  return String(value ?? "")
    .split(/\n{2,}|\r\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => `<p>${escapeHtml(block).replace(/\n/g, "<br />")}</p>`)
    .join("");
}

/** Word count of a raw body, used only for the adapter's own sanity checks. */
export function rawWordCount(value) {
  return stripTags(String(value ?? ""))
    .split(/\s+/)
    .filter(Boolean).length;
}

/**
 * Build the one shape every adapter must return.
 * Callers pass whatever they have; missing pieces become `""`/`null` so the
 * builder never sees `undefined` and never has to null-check an adapter.
 *
 * @returns {RawItem}
 */
export function createRawItem({
  title = "",
  url = "",
  html = "",
  summary = "",
  byline = "",
  publishedAt = "",
  imageUrl = null,
  titleAttribute = null,
  externalUrl = null,
} = {}) {
  const body = String(html ?? "");
  const link = safeExternalUrl(url);
  return {
    title: normalizeTitle(title),
    url: link,
    html: body,
    summary: String(summary ?? ""),
    byline: normalizeTitle(byline),
    publishedAt: toIsoDate(publishedAt),
    imageUrl: safeExternalUrl(imageUrl) || null,
    titleAttribute: titleAttribute ?? firstImageTitle(body),
    externalUrl: safeExternalUrl(externalUrl) || null,
  };
}

/**
 * Drop items a traveller could not read: no headline, or no legal story link.
 * Every adapter funnels through this so the rule exists exactly once.
 *
 * @param {RawItem[]} items
 * @returns {RawItem[]}
 */
export function usableRawItems(items) {
  return asArray(items).filter((item) => Boolean(item?.title) && Boolean(item?.url));
}

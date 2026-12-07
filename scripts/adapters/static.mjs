import {
  asArray,
  createRawItem,
  extractText,
  FeedParseError,
  safeExternalUrl,
  textToParagraphs,
  usableRawItems,
} from "./lib.mjs";

/**
 * T11b — the `static` adapter: a hand-written JSON story list with no feed.
 *
 * Not every chapter has a publisher with RSS or JSON Feed. An editor may want a
 * handful of evergreen pieces (a "best of the archive", a set of public-domain
 * essays, a launch issue written by hand) that must ship in a flight like any
 * other story. This adapter reads one small document and returns the same
 * `RawItem[]` the RSS and JSON Feed adapters do, so the shared pipeline
 * (Readability → DOMPurify → 840px WebP → 45 MB budget) never learns a third
 * content model.
 *
 * Accepted document shapes:
 *
 *   { "version": 1, "sourceName": "Editor's Picks", "stories": [ … ] }
 *   [ { … }, { … } ]
 *
 * Each story (every field except `title` + `url` is optional):
 *
 *   { "title": "…", "url": "https://…",
 *     "html": "<p>…</p>"        // or "content_html"
 *     "text": "para\n\npara"    // or "content_text" — becomes paragraphs
 *     "dek": "one-line subtitle"// or "summary"
 *     "byline": "Ada Whitlock", // or "author"
 *     "publishedAt": "2026-11-28T07:15:00.000Z",
 *     "heroImage": "https://…"  // or "image"
 *   }
 *
 * The document is only ever *data*. It cannot introduce a second story shape:
 * the links pass through `safeExternalUrl()` (so a `javascript:` story link
 * dies here, before the catalog) and items without a headline or a legal link
 * are dropped by `usableRawItems()`.
 */

/** The scalar `version` this adapter understands. */
export const STATIC_VERSION = 1;

/** Loopback marker for the source name, exported so the CLI/spec agree. */
export const STATIC_SOURCE_NAME_KEY = "sourceName";

/**
 * Structural check. A captive portal's `200 text/html` never parses as JSON at
 * all; a hand-edited file can still be `{ "stories": "soon" }`, which is not an
 * empty list and must fail loudly instead of shipping an empty chapter.
 *
 * @param {unknown} payload
 */
export function isStaticStoryList(payload) {
  if (Array.isArray(payload)) return true;
  if (!payload || typeof payload !== "object") return false;
  const doc = /** @type {Record<string, unknown>} */ (payload);
  return Array.isArray(doc.stories);
}

/** First non-empty value among aliases, as text. */
function firstValue(source, keys) {
  for (const key of keys) {
    const text = extractText(/** @type {Record<string, unknown>} */ (source)?.[key]);
    if (text) return text;
  }
  return "";
}

/**
 * Parse one static story list into normalised `RawItem`s.
 *
 * @param {unknown} payload Parsed JSON (an object/array when the caller has it) or a string.
 * @param {{ maxItems?: number }} [options]
 */
export function parseStaticFeed(payload, { maxItems = 5 } = {}) {
  let document = payload;
  if (typeof document === "string") {
    try {
      document = JSON.parse(document);
    } catch {
      throw new FeedParseError(
        "invalid-json",
        "Response is not JSON — a captive portal or an HTML error page answered instead."
      );
    }
  }
  if (!isStaticStoryList(document)) {
    throw new FeedParseError(
      "invalid-static",
      'Not a static story list: expected a `{ "stories": [ … ] }` object or a bare array.'
    );
  }

  const list = Array.isArray(document) ? document : document.stories;
  const limit = Math.max(0, maxItems);
  const stories = asArray(list).slice(0, limit);

  const items = stories.map((story) => {
    const entry = /** @type {Record<string, unknown>} */ (story || {});
    const htmlBody = firstValue(entry, ["html", "content_html", "body"]);
    const textBody = firstValue(entry, ["text", "content_text"]);
    const summary = firstValue(entry, ["dek", "summary", "subtitle"]);
    const html = htmlBody || textToParagraphs(textBody) || textToParagraphs(summary);

    return createRawItem({
      title: firstValue(entry, ["title", "headline"]),
      url: firstValue(entry, ["url", "link"]),
      html,
      summary,
      byline: firstValue(entry, ["byline", "author"]),
      publishedAt: firstValue(entry, ["publishedAt", "date", "date_published"]),
      imageUrl: firstValue(entry, ["heroImage", "image"]) || null,
    });
  });

  return usableRawItems(items);
}

/** The editor's own display name, when the document declares one. */
export function staticSourceName(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return "";
  const doc = /** @type {Record<string, unknown>} */ (payload);
  return (
    extractText(doc[STATIC_SOURCE_NAME_KEY]) || extractText(doc.title) || ""
  );
}

/**
 * Does this URL need the network? A static list may live in the repository
 * (e.g. `content/editor-picks.json`), so the builder reads it from disk instead
 * of asking a server. `validate-feed` uses the same rule.
 *
 * @param {unknown} target
 */
export function isRemoteTarget(target) {
  return Boolean(safeExternalUrl(target));
}

import {
  asArray,
  createRawItem,
  extractText,
  FeedParseError,
  safeExternalUrl,
  textToParagraphs,
  toIsoDate,
  usableRawItems,
} from "./lib.mjs";

/**
 * T11a — the JSON Feed 1.1 adapter (plus an optional `_preflight` extension).
 *
 * Most newsrooms already have RSS, but a publisher without one (a newsletter, a
 * small Indian newsroom, a hand-written newsroom CMS) can satisfy this contract
 * with a single static JSON document. The point is that the *flight* pipeline
 * never learns a second content model: this adapter returns the same `RawItem`
 * shape the RSS adapter does, so cleaning, image re-encoding, de-duplication
 * and the 45 MB budget are identical for both.
 *
 * Supported core fields (JSON Feed 1.1 — https://www.jsonfeed.org/version/1.1/):
 *   version, title, home_page_url, items[].id/title/url/external_url/
 *   content_html/content_text/summary/image/banner_image/date_published/
 *   date_modified/authors[].name/author.name/attachments[]
 *
 * Optional `_preflight` extension (both levels, item wins):
 *   { "dek": "One-line subtitle for the card",
 *     "heroImage": "./assets/lead.webp",
 *     "sourceName": "The Newsroom" }
 *
 * `_preflight` is deliberately additive and optional: a document that carries
 * none of it is still a perfectly valid partner feed, it just gets a less
 * polished card preview. Unknown `_preflight` keys are ignored rather than
 * rejected, so the contract can grow without breaking an already-onboarded
 * publisher.
 */

/** The JSON Feed versions this adapter accepts (1.0 and 1.1). */
export const JSONFEED_VERSION_PATTERN = /^https:\/\/jsonfeed\.org\/version\/1(?:\.[01])?$/;

/** Loopback marker for the extension key, exported so the CLI/spec agree. */
export const PREFLIGHT_EXTENSION_KEY = "_preflight";

/**
 * Structural check. A captive portal answers `200 text/html`, and a partner can
 * publish `{}` by mistake — neither may be mistaken for an empty feed.
 *
 * @param {unknown} payload
 */
export function isJsonFeed(payload) {
  if (!payload || typeof payload !== "object") return false;
  const doc = /** @type {Record<string, unknown>} */ (payload);
  if (typeof doc.version !== "string" || !JSONFEED_VERSION_PATTERN.test(doc.version.trim())) {
    return false;
  }
  return Array.isArray(doc.items);
}

/** Read the optional extension bag without trusting its shape. */
function preflightExtension(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const bag = /** @type {Record<string, unknown>} */ (value);
  return {
    dek: typeof bag.dek === "string" ? bag.dek : "",
    heroImage: typeof bag.heroImage === "string" ? bag.heroImage : "",
    sourceName: typeof bag.sourceName === "string" ? bag.sourceName : "",
  };
}

/**
 * Author name. JSON Feed 1.1 made `authors` the canonical field and kept the
 * singular `author` for 1.0 compatibility, so both are read.
 */
function jsonFeedAuthor(item) {
  const authors = asArray(item?.authors);
  for (const author of authors) {
    const name = extractText(author?.name);
    if (name) return name;
  }
  return extractText(item?.author?.name);
}

/**
 * The first image attachment, used only as a declared hero.
 * `image`/`banner_image` win because they are the publisher's explicit choice.
 */
function jsonFeedImage(item, baseUrl) {
  const direct =
    safeExternalUrl(item?.image, baseUrl) || safeExternalUrl(item?.banner_image, baseUrl);
  if (direct) return direct;

  const attachment = asArray(item?.attachments).find((entry) =>
    String(entry?.mime_type || entry?.mimeType || "").startsWith("image/")
  );
  return safeExternalUrl(attachment?.url, baseUrl) || null;
}

/**
 * Parse one JSON Feed document into normalised `RawItem`s.
 *
 * @param {unknown} payload Parsed JSON (an object when the caller has one) or a string.
 * @param {{ maxItems?: number }} [options]
 */
export function parseJsonFeed(payload, { maxItems = 5 } = {}) {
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
  if (!isJsonFeed(document)) {
    throw new FeedParseError(
      "invalid-jsonfeed",
      "Not a JSON Feed 1.1 document: expected `version: \"https://jsonfeed.org/version/1.1\"` and an `items` array."
    );
  }

  const doc = /** @type {Record<string, any>} */ (document);
  const documentExtension = preflightExtension(doc[PREFLIGHT_EXTENSION_KEY]);
  const homePage = safeExternalUrl(doc.home_page_url);
  const baseUrl = safeExternalUrl(doc.feed_url) || homePage || undefined;

  const rawItems = asArray(doc.items).slice(0, Math.max(0, maxItems));

  const items = rawItems.map((item) => {
    const extension = preflightExtension(item?.[PREFLIGHT_EXTENSION_KEY]);
    const contentHtml = extractText(item?.content_html);
    const contentText = extractText(item?.content_text);
    const summary = extractText(item?.summary);

    // `content_html` is the live body. `content_text` is legal per the spec but
    // the builder understands HTML, so it becomes paragraphs (escaped).
    const html = contentHtml || textToParagraphs(contentText) || textToParagraphs(summary);

    return createRawItem({
      title: extractText(item?.title),
      url: extractText(item?.url) || extractText(item?.external_url),
      html,
      summary: extension.dek || summary,
      byline: jsonFeedAuthor(item),
      publishedAt: toIsoDate(item?.date_published) || toIsoDate(item?.date_modified),
      imageUrl: extension.heroImage
        ? safeExternalUrl(extension.heroImage, baseUrl)
        : jsonFeedImage(item, baseUrl),
      externalUrl: extractText(item?.external_url),
    });
  });

  return usableRawItems(items);
}

/** The publisher's own display name, when the document declares one. */
export function jsonFeedSourceName(payload) {
  if (!payload || typeof payload !== "object") return "";
  const doc = /** @type {Record<string, any>} */ (payload);
  const extension = preflightExtension(doc[PREFLIGHT_EXTENSION_KEY]);
  return extension.sourceName || extractText(doc.title);
}

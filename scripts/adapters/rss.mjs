import { XMLParser } from "fast-xml-parser";
import {
  asArray,
  createRawItem,
  extractText,
  safeExternalUrl,
  toIsoDate,
  usableRawItems,
} from "./lib.mjs";

/**
 * T11a — the RSS/Atom adapter.
 *
 * This is the behaviour `scripts/build-feeds.mjs` has shipped since T0, lifted
 * into a pure function: fast-xml-parser → `RawItem[]`. Nothing about article
 * cleaning, images or the byte budget lives here, so routing a source through
 * the adapter registry (`./index.mjs`) cannot change what a flight contains.
 *
 * `ignoreAttributes: false` is load-bearing: Atom carries the story URL in
 * `<link rel="alternate" href="…"/>` and xkcd carries the joke in
 * `<img title="…">`, so dropping attributes would strip both the link and the
 * caption from every feed that uses them.
 */
const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  trimValues: true,
  processEntities: { maxTotalExpansions: 50000 },
});

/** `"https://example.com/story"`, `[{"@_href": "…"}]`, or Atom's alternate link. */
export function extractFeedLink(item) {
  if (typeof item?.link === "string") return item.link;
  const links = asArray(item?.link);
  const alternate = links.find((l) => l?.["@_rel"] === "alternate" && l?.["@_href"]);
  if (alternate) return alternate["@_href"];
  const first = links.find((l) => l?.["@_href"]);
  return first ? first["@_href"] : "";
}

/**
 * Every item element a parsed document might hold, newest-first ordering left to
 * the builder: RSS 2.0 (`rss.channel.item`), Atom (`feed.entry`) and RSS 1.0 /
 * RDF (`rdf:RDF.item`, which is how Deutsche Welle publishes).
 */
export function extractRssItems(parsed) {
  const candidates = [
    parsed?.rss?.channel?.item,
    parsed?.feed?.entry,
    parsed?.["rdf:RDF"]?.item,
    parsed?.RDF?.item,
  ];
  for (const candidate of candidates) {
    const items = asArray(candidate);
    if (items.length > 0) return items;
  }
  return [];
}

/**
 * A declared hero image, when the feed publishes one.
 * `enclosure` is only honoured for `image/*` — a podcast's `audio/mpeg`
 * enclosure must never be handed to `sharp` as a photo.
 */
function mediaImageUrl(item) {
  const media = asArray(item?.["media:content"]).find(
    (entry) => entry?.["@_url"] && (!entry?.["@_medium"] || entry["@_medium"] === "image")
  );
  const fromMedia = safeExternalUrl(media?.["@_url"]);
  if (fromMedia) return fromMedia;

  const enclosure = asArray(item?.enclosure).find((entry) =>
    String(entry?.["@_type"] || "").startsWith("image/")
  );
  return safeExternalUrl(enclosure?.["@_url"]) || null;
}

/**
 * Parse one RSS/Atom document into normalised `RawItem`s.
 *
 * @param {string} xml Raw response body.
 * @param {{ maxItems?: number }} [options]
 */
export function parseRssFeed(xml, { maxItems = 5 } = {}) {
  const parsed = xmlParser.parse(String(xml ?? ""));
  const rawItems = extractRssItems(parsed).slice(0, Math.max(0, maxItems));

  const items = rawItems.map((item) => {
    // The body: `content:encoded` is the full text, `description`/`summary` is
    // the fallback a link-blog uses.
    const html =
      extractText(item["content:encoded"]) ||
      extractText(item.content) ||
      extractText(item.description) ||
      extractText(item.summary);

    // The publisher's own subtitle. Kept separate from the body so the builder
    // can prefer a short dek over the first 220 characters of paragraph 1
    // (and so the de-duplication pass can spot a repeated lead).
    const summary = extractText(item.description) || extractText(item.summary);

    return createRawItem({
      title: extractText(item.title),
      url: extractFeedLink(item),
      html,
      summary,
      byline:
        extractText(item["dc:creator"]) ||
        extractText(item.author?.name) ||
        extractText(item["dc:author"]),
      publishedAt:
        toIsoDate(item.pubDate) ||
        toIsoDate(item.published) ||
        toIsoDate(item.updated) ||
        toIsoDate(item["dc:date"]),
      imageUrl: mediaImageUrl(item),
    });
  });

  return usableRawItems(items);
}

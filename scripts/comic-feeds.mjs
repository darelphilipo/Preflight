/**
 * Feeds whose story *is* an image.
 *
 * Comic strips (xkcd, SMBC, Existential Comics, War and Peas, Loading Artist,
 * Poorly Drawn Lines) and NASA's Image of the Day ship a picture in the feed
 * description and little or no readable prose on the page. Scraping them with
 * Readability threw the picture away and left a body too short to pass the
 * chapter's word floor, so these feeds are trusted to keep their own RSS HTML
 * and are allowed into a chapter on the strength of their image alone.
 *
 * One list, imported by both `build-feeds.mjs` and the E2E gate, so a new comic
 * feed can never be wired into one half of the pipeline and forgotten in the
 * other.
 */
export const IMAGE_ONLY_FEED_IDS = Object.freeze([
  "xkcd",
  "smbc",
  "existential-comics",
  "war-and-peas",
  "loading-artist",
  "poorly-drawn-lines",
  "nasa-iotd",
]);

const IMAGE_ONLY = new Set(IMAGE_ONLY_FEED_IDS);

/** True when `feedId` is a feed whose story is already the picture. */
export function isImageOnlyFeed(feedId) {
  return typeof feedId === "string" && IMAGE_ONLY.has(feedId.trim());
}

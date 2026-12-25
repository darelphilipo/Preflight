/**
 * Why a story does not make the edition.
 *
 * `build-feeds.mjs` asks here and logs the answer, so every skipped story shows
 * up in the build log with its reason. Pure on purpose: no network, no clock.
 */

import { findOfflineTitleSignals, findOfflineValueSignals, findPromoSignals } from "./promo-patterns.mjs";

/** A story with this many photos is worth packing with fewer words. */
export const PHOTO_STORY_MIN_PHOTOS = 3;
export const PHOTO_STORY_MIN_WORDS = 80;
/** Long-read chapters promise length, so photos do not lower their floor. */
const PHOTO_STORY_MAX_FLOOR = 150;

/** Extra feed items read so a skipped title does not cost the feed a slot. */
export const SPARE_FEED_ITEMS = 10;

const VIDEO_OR_LIVE_URL = /\/(?:videos?|tv-shows?|programmes?|live)\//i;

/**
 * Titles that sell. Each needs the shape of a shopping post, because "gift
 * guide" and "Black Friday" also turn up in real business reporting.
 */
const SHOPPING_TITLE = [
  /\bbest\b[^.!?]{0,40}\bdeals\b/i,
  /\b(?:black friday|cyber monday|prime day)\b[^.!?]{0,40}\bdeals\b/i,
  /\bdeals\b[^.!?]{0,40}\b(?:black friday|cyber monday|prime day)\b/i,
  /\bgift\s+(?:guides?|picks|ideas)\s*(?:$|[:|,–—-]|for\b|\d{4})/i,
];

/**
 * Only checked in a story's opening. Many publishers put the same line in every
 * footer, where it says nothing about the story itself.
 */
const COMMISSION_OPENING =
  /\bmay\s+(?:earn|receive|get)\s+(?:an?\s+)?(?:small\s+)?(?:affiliate\s+)?commissions?\b/i;

const PAYWALL = [
  /subscribe to continue reading/i,
  /create a free account to read/i,
  /this article is for subscribers only/i,
  /sign in to read the full/i,
];

/** Decided from the feed alone, before the page or its photos are fetched. */
export function headlineSkipReason({ title = "", url = "" } = {}) {
  if (VIDEO_OR_LIVE_URL.test(url)) return "video or live page";
  if (SHOPPING_TITLE.some((pattern) => pattern.test(title))) return "shopping post";
  return findOfflineTitleSignals(title)[0]?.label ?? null;
}

/** The fewest words this story may have. */
export function wordFloor(minWords, photoCount = 0) {
  return minWords <= PHOTO_STORY_MAX_FLOOR && photoCount >= PHOTO_STORY_MIN_PHOTOS
    ? Math.min(minWords, PHOTO_STORY_MIN_WORDS)
    : minWords;
}

/** Decided once the full text and photos are in. */
export function storySkipReason({
  title = "",
  html = "",
  text = "",
  wordCount = 0,
  minWords = 0,
  photoCount = 0,
  isNavDump = false,
  isComic = false,
} = {}) {
  const opening = text.slice(0, 1200);
  const promo = findPromoSignals(opening)[0];
  if (promo) return promo.label;
  if (COMMISSION_OPENING.test(opening)) return "affiliate commission disclosure";
  // A comic is often wrapped in a link, so its caption counts as "links".
  if (isComic) return null;
  if (isNavDump) return "mostly links";
  const offline = findOfflineValueSignals({ title, html, wordCount })[0];
  if (offline) return offline.label;
  const floor = wordFloor(minWords, photoCount);
  if (wordCount < floor) return `too short, needs ${floor} words`;
  return PAYWALL.some((pattern) => pattern.test(text)) ? "paywalled" : null;
}

/**
 * T19b-a — news freshness caps for the feed builder.
 *
 * A 24/7 RSS feed happily serves a three-week-old "breaking" story if it is
 * still the newest thing in its channel. That is fine for an essay, wrong for
 * a flight that lands tomorrow. Each topic can therefore declare
 * `maxAgeDays` in `feeds.json`; this module resolves that cap and decides
 * whether a raw feed item is still worth packing.
 *
 * Pure on purpose: no network, no clock reads unless the caller passes one.
 * `scripts/build-feeds.mjs` owns fetching, and `e2e/freshness.spec.ts` proves
 * the policy directly against this module.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Safe defaults for the chapters where stale copy is a product bug. A topic
 * that forgets to declare `maxAgeDays` still gets capped, so a new news feed
 * can never quietly ship fortnight-old headlines. Evergreen chapters are
 * absent here and therefore uncapped.
 */
export const NEWS_TOPIC_MAX_AGE_DAYS = Object.freeze({
  world: 2,
  sports: 2,
  business: 2,
  // Slower-moving chapters keep longer: an investigative piece (The Markup) is
  // still worth a flight three weeks on, and the Light & Fun comic/photo
  // chapter (Poorly Drawn Lines) publishes too rarely for a seven-day cap.
  tech: 21,
  light: 30,
});

/** Parse a feed date without ever throwing. Returns epoch ms or null. */
export function parsePublishedMs(value) {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  const ms = Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
}

/**
 * The cap a topic should enforce, in days, or `null` when it is evergreen.
 *
 * - `maxAgeDays: 2` (number > 0) wins over everything.
 * - `maxAgeDays: 0` / `null` / `false` is an explicit opt-out.
 * - Otherwise the id's safe default applies (`world` → 2, `tech` → 21, ...).
 */
export function resolveMaxAgeDays(topic) {
  if (!topic || typeof topic !== "object") return null;

  const declared = topic.maxAgeDays;
  if (typeof declared === "number") {
    if (!Number.isFinite(declared)) return null;
    return declared > 0 ? declared : null;
  }
  if (declared === false || declared === null) return null;

  const id = typeof topic.id === "string" ? topic.id : "";
  return NEWS_TOPIC_MAX_AGE_DAYS[id] ?? null;
}

/**
 * Is this item too old for a chapter with `maxAgeDays`?
 *
 * - An uncapped chapter (`null`/`0`) never drops anything.
 * - A missing or unreadable date is treated as stale **only** in a capped
 *   chapter: freshness cannot be proven, and a news chapter must not gamble on
 *   an undated item. Evergreen chapters keep undated essays as before.
 * - A future-dated item (clock skew, scheduled post) is kept; it is not stale.
 */
export function isStaleArticle(publishedAt, maxAgeDays, now = Date.now()) {
  const cap = Number(maxAgeDays);
  if (!Number.isFinite(cap) || cap <= 0) return false;

  const nowMs = typeof now === "number" ? now : parsePublishedMs(now);
  if (!Number.isFinite(nowMs)) return false;

  const publishedMs = parsePublishedMs(publishedAt);
  if (publishedMs === null) return true;

  return nowMs - publishedMs > cap * DAY_MS;
}

/** Count the items a topic's cap would drop — used only for the build log. */
export function countStaleArticles(items, maxAgeDays, now = Date.now()) {
  if (!Number.isFinite(Number(maxAgeDays)) || Number(maxAgeDays) <= 0) return 0;
  let stale = 0;
  for (const item of items || []) {
    const publishedAt =
      typeof item === "string" ? item : item?.publishedAt ?? item?.published ?? null;
    if (isStaleArticle(publishedAt, maxAgeDays, now)) stale += 1;
  }
  return stale;
}

/**
 * Shared promo/advertorial detection.
 *
 * Two very different jobs read these patterns and must never drift apart:
 *
 * - **Tier 1** (`scripts/filter-promos.mjs`, deploy): a zero-cost, deterministic
 *   scan of every packed article's full plain-text body. A match is dropped from
 *   the catalog (inside the existing 15% per-topic cap, failing open).
 * - **Tier 2** (`scripts/audit-feeds.mjs`, weekly Feed QA): the same scan, but
 *   only *reported* — a feed that turns a quarter of its posts into funnels is
 *   listed for a human to review, never auto-modified in `feeds.json`.
 *
 * Everything here is pure: no network, no clock, no build side effects. The E2E
 * gate imports it directly (`e2e/promo-filter.spec.ts`).
 */

import { decodeEntities, stripTags } from "./feed-cleanup.mjs";

/** A feed is a promo suspect at or above this share of flagged articles. */
export const PROMO_FLAG_MIN_RATE = 0.25;

/** …and only when at least this many articles were flagged (one mention is not a funnel). */
export const PROMO_FLAG_MIN_ARTICLES = 2;

/** Keep report samples short: enough to recognise the pitch, not a dump. */
export const PROMO_SAMPLE_LIMIT = 3;

/** Tier 1 sends the LLM only the closing words, where sales pitches live. */
export const PROMO_CLOSING_WORDS = 60;

/**
 * Explicit promotional/coaching/affiliate CTAs.
 *
 * These are deliberately narrow: a general word like "course" or "workshop"
 * appears in real reporting all the time, so each pattern needs the *selling*
 * shape (an imperative, a price code, a disclosure or a commission promise).
 */
export const PROMO_PATTERNS = [
  {
    id: "academy-funnel",
    label: "academy enrolment CTA",
    pattern:
      /\bjoin\b[^.!?]{0,60}\bacademy\b[^.!?]{0,40}\b(?:today|now|this\s+(?:week|month)|and\s+start)\b/i,
  },
  {
    id: "live-zoom-workshop",
    label: "live Zoom workshop",
    pattern: /\blive\s+zoom\s+(?:workshops?|classes?|sessions?|webinars?)\b/i,
  },
  {
    id: "enroll-now",
    label: "enrol-now CTA",
    pattern: /\benrol(?:l)?(?:ment)?\s+(?:now|today)\b/i,
  },
  {
    id: "paid-partnership",
    label: "paid partnership disclosure",
    pattern: /\bpaid\s+partnership\b/i,
  },
  {
    id: "sponsored-post",
    label: "sponsored/brought-to-you disclosure",
    pattern:
      /\bthis\s+(?:post|article|piece|story|newsletter)\s+is\s+(?:sponsored|brought\s+to\s+you)\s+by\b/i,
  },
  {
    id: "promo-code",
    label: "promo/discount code",
    pattern:
      /\buse\s+(?:promo\s+|discount\s+)?code\s+(?:[A-Z][A-Z0-9]{2,}|["“][A-Z0-9]{2,})/i,
  },
  {
    id: "named-promo-code",
    label: "promo/discount code",
    pattern: /\buse\s+(?:promo|discount)\s+code\b/i,
  },
  {
    id: "affiliate-commission",
    label: "affiliate commission CTA",
    pattern: /\bearn\s+(?:a\s+)?commission\s+(?:if|when)\s+you\b/i,
  },
  {
    id: "affiliate-links",
    label: "affiliate links disclosure",
    pattern: /\baffiliate\s+(?:links?|commissions?|partners?)\b/i,
  },
];

/**
 * Flatten an article body to plain text, exactly as the builder counts words.
 * Entities are decoded so `join our Academy&#8217;s …` still reads as prose.
 */
export function toPlainText(html) {
  if (!html) return "";
  return decodeEntities(stripTags(html)).replace(/\s+/g, " ").trim();
}

/** Every promo signal present in `text` (empty array = clean). */
export function findPromoSignals(text) {
  const hay = String(text ?? "");
  if (!hay) return [];
  return PROMO_PATTERNS.filter(({ pattern }) => pattern.test(hay)).map(({ id, label }) => ({
    id,
    label,
  }));
}

/** True when any explicit promotional CTA appears in `text`. */
export function isPromotionalText(text) {
  return findPromoSignals(text).length > 0;
}

/** Last `maxWords` words of `text` — Tier 1's flag-budget-sized LLM payload. */
export function lastWords(text, maxWords = PROMO_CLOSING_WORDS) {
  const words = String(text ?? "")
    .split(/\s+/)
    .filter(Boolean);
  return words.slice(-Math.max(1, maxWords)).join(" ");
}

/**
 * Per-feed promo hit rate.
 *
 * `articles` may carry an explicit `flagged` boolean (the audits already ran the
 * scan) or plain `text`, which is scanned here so the aggregation stays honest
 * for callers that have not pre-classified.
 */
export function aggregatePromoRates(articles, options = {}) {
  const minRate = Number.isFinite(options.minRate) ? options.minRate : PROMO_FLAG_MIN_RATE;
  const minCount = Number.isFinite(options.minCount)
    ? options.minCount
    : PROMO_FLAG_MIN_ARTICLES;

  const bySource = new Map();
  for (const article of articles ?? []) {
    if (!article) continue;
    const sourceId = String(article.sourceId ?? "unknown");
    const entry = bySource.get(sourceId) ?? {
      sourceId,
      total: 0,
      flagged: 0,
      samples: [],
    };

    entry.total += 1;
    const flagged =
      typeof article.flagged === "boolean"
        ? article.flagged
        : isPromotionalText(article.text ?? article.html ?? "");
    if (flagged) {
      entry.flagged += 1;
      if (entry.samples.length < PROMO_SAMPLE_LIMIT) {
        entry.samples.push({
          title: String(article.title ?? "").trim(),
          url: String(article.url ?? "").trim(),
        });
      }
    }
    bySource.set(sourceId, entry);
  }

  const feeds = [...bySource.values()]
    .map((entry) => ({
      ...entry,
      rate: entry.total > 0 ? entry.flagged / entry.total : 0,
    }))
    .sort(
      (a, b) =>
        b.rate - a.rate ||
        b.flagged - a.flagged ||
        a.sourceId.localeCompare(b.sourceId),
    );

  const offenders = feeds.filter(
    (feed) => feed.flagged >= minCount && feed.rate >= minRate,
  );

  return { feeds, offenders, minRate, minCount };
}

/** `0.25` -> `25%` (one decimal only when it adds information). */
export function formatPromoRate(rate) {
  const pct = Math.round((Number(rate) || 0) * 1000) / 10;
  return `${Number.isInteger(pct) ? pct : pct.toFixed(1)}%`;
}

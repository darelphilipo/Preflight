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

import { JSDOM } from "jsdom";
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
      /\bthis\s+(?:post|article|piece|story|newsletter)\s+is\s+(?:sponsored\b|brought\s+to\s+you\s+by\b)|^\s*sponsored\s+by\b/i,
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
    // A publisher's own disclosure, not a report about how affiliate links work.
    pattern:
      /\b(?:contains?|includes?|may\s+(?:use|have))\s+(?:\w+\s+)?affiliate\s+links?\b|\b(?:our|these|through|via)\s+(?:\w+\s+)?affiliate\s+(?:links?|partners?)\b|\baffiliate\s+links?\s+(?:in|on)\s+this\b|[([]\s*affiliate\s+links?\s*[)\]]|\baffiliate\s+(?:links?\s+)?disclosure\b/i,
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

/* ------------------------------------------------------------------------- *
 * Offline-value filter (Issue — link dumps, callouts, trailers)
 *
 * A packed edition has to be worth reading in airplane mode. Two shapes are
 * never worth a slot, no matter how reputable the publisher is:
 *
 *  1. **Link dumps** — a "Lit Hub Daily: December 7, 2026" roundup is 14
 *     bulleted outbound links and almost no prose. Offline, every one of those
 *     links is dead, so the story is an empty page with bullet points.
 *  2. **Interactive callouts / video trailers** — "Help Us Choose…",
 *     "Vote now", "Watch the … Trailer" ask the reader to do something that
 *     needs a live connection (a poll, a form, a player) and carry under 400
 *     words of their own.
 *
 * The rules are deterministic and live here so the deploy filter and the unit
 * gate cannot drift apart.
 * ------------------------------------------------------------------------- */

/** A roundup needs at least this many outbound-link list items to be a dump. */
export const LINK_DUMP_MIN_LINK_ITEMS = 5;

/** …and the link text must be this share of the article's words. */
export const LINK_DUMP_MIN_LINKED_SHARE = 0.45;

/** Interactive callouts/trailers longer than this may be real reported pieces. */
export const OFFLINE_USELESS_MAX_WORDS = 400;

/**
 * Titles that are link roundups by construction: a dated "Daily: Dec 7" column
 * or a named links digest. They never carry a story of their own.
 */
export const LINK_DUMP_TITLE_PATTERNS = [
  {
    id: "dated-link-roundup",
    label: "dated daily/weekly link roundup",
    pattern:
      /\b(?:daily|weekly)\s*:\s*(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i,
  },
  {
    id: "named-link-roundup",
    label: "link roundup title",
    pattern: /\b(?:link\s+roundup|daily\s+links|morning\s+links)\b/i,
  },
];

/**
 * Titles with nothing to read offline at any length: a puzzle without its grid,
 * a player without its sound, or an event notice.
 */
export const OFFLINE_TITLE_PATTERNS = [
  {
    id: "event-notice",
    label: "meetup notice",
    pattern:
      /\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\b[^.!?]{0,40}\bmeet-?up\b/i,
  },
  {
    id: "crossword",
    label: "crossword",
    pattern: /\bcrossword\s*(?:no\.?|number|#|:)?\s*\d+\s*$/i,
  },
  {
    id: "audio-or-video",
    label: "audio or video page",
    pattern: /[([](?:audio|video|podcast)[)\]]\s*$|^listen\s+to\s+(?:the|our)\s+latest\b/i,
  },
];

/**
 * Titles that ask the reader to interact or watch instead of read. Only applied
 * to short bodies, so a long reported piece that happens to say "Help us
 * report" in its headline is still kept.
 */
export const INTERACTIVE_TITLE_PATTERNS = [
  {
    id: "interactive-callout",
    label: "reader poll/callout",
    pattern: /^(?:help\s+us\s+(?:choose|report|vote|find)|vote\s+now|reader\s+poll)\b/i,
  },
  {
    id: "video-trailer",
    label: "video trailer",
    pattern: /\bwatch\s+(?:the|this)\b[^.!?]{0,80}\btrailer\b/i,
  },
  {
    id: "watch-or-listen",
    label: "audio or video page",
    pattern: /^(?:watch|listen)\s*:/i,
  },
  {
    // A long quiz carries its questions and answers, so only stubs go.
    id: "online-quiz",
    label: "online quiz",
    pattern: /\bquiz(?:zes)?\b(?:\s+(?:tournament|of\s+the\s+(?:day|week|year)))?\s*[?!]?\s*$/i,
  },
];

/** Word count with the same splitting the builder uses (`/\s+/`). */
export function countWords(value) {
  const text = String(value ?? "").trim();
  return text ? text.split(/\s+/).filter(Boolean).length : 0;
}

/** Absolute http(s) links are the only ones that can be dead offline. */
export function isOutboundHref(href) {
  const value = String(href ?? "").trim();
  return /^https?:\/\//i.test(value) || value.startsWith("//");
}

/**
 * Measure a body's link-dump shape.
 *
 * `linkedItems` counts `<li>` blocks that carry at least one outbound anchor,
 * `linkedWords` counts the text inside those anchors, and `linkedShare` is the
 * share of the article's words that live inside such links.
 */
export function listLinkDumpStats(html) {
  const body = String(html ?? "");
  const dom = new JSDOM(`<!doctype html><html><body>${body}</body></html>`);
  const doc = dom.window.document;

  let linkedItems = 0;
  let linkedWords = 0;

  for (const item of Array.from(doc.querySelectorAll("li"))) {
    const anchors = Array.from(item.querySelectorAll("a[href]")).filter((anchor) =>
      isOutboundHref(anchor.getAttribute("href"))
    );
    if (anchors.length === 0) continue;
    linkedItems += 1;
    linkedWords += anchors.reduce((sum, anchor) => sum + countWords(anchor.textContent), 0);
  }

  const words = countWords(toPlainText(body));
  return {
    linkedItems,
    linkedWords,
    words,
    linkedShare: words > 0 ? linkedWords / words : 0,
  };
}

/** Reasons a title alone rules the story out, whatever its length. */
export function findOfflineTitleSignals(title) {
  const text = String(title ?? "").replace(/\s+/g, " ").trim();
  return [...LINK_DUMP_TITLE_PATTERNS, ...OFFLINE_TITLE_PATTERNS]
    .filter(({ pattern }) => pattern.test(text))
    .map(({ id, label }) => ({ id, label }));
}

/**
 * Every reason this article has no offline value (empty array = keep it).
 *
 * @param {{ title?: string, html?: string, wordCount?: number }} article
 */
export function findOfflineValueSignals(article = {}) {
  const title = String(article.title ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const stats = listLinkDumpStats(article.html ?? "");
  const words =
    Number.isFinite(article.wordCount) && article.wordCount > 0
      ? Number(article.wordCount)
      : stats.words;

  const signals = [];
  const seen = new Set();
  const add = (id, label) => {
    if (seen.has(id)) return;
    seen.add(id);
    signals.push({ id, label });
  };

  for (const { id, label } of findOfflineTitleSignals(title)) add(id, label);

  if (
    stats.linkedItems >= LINK_DUMP_MIN_LINK_ITEMS &&
    stats.words > 0 &&
    stats.linkedShare >= LINK_DUMP_MIN_LINKED_SHARE
  ) {
    add("link-dump-body", "link-dump roundup");
  }

  if (words > 0 && words < OFFLINE_USELESS_MAX_WORDS) {
    for (const { id, label, pattern } of INTERACTIVE_TITLE_PATTERNS) {
      if (pattern.test(title)) add(id, label);
    }
  }

  return signals;
}

/** True when the article is a link dump, a poll/callout or a bare trailer. */
export function isOfflineUselessArticle(article = {}) {
  return findOfflineValueSignals(article).length > 0;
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

import { JSDOM } from "jsdom";

/**
 * P0 — article-body clean-up for the static feed pipeline.
 *
 * Readability is good at finding the story, but it still hands back publisher
 * chrome that has no place in an offline magazine:
 *
 *  1. **Boilerplate** — "Skip to main content…" links that become the first
 *     thing a traveller sees in the card preview.
 *  2. **Duplicate leads** — the feed subtitle repeated verbatim as paragraph 1,
 *     so the card and the reader say the same sentence twice.
 *  3. **Frozen widgets** — interactive embeds (counters, canvases, poll shells)
 *     whose JavaScript never runs offline, leaving dead "ORBITS TESTED 0" blocks.
 *
 * Everything here is pure and DOM-only so the E2E suite can prove it without
 * fetching a live feed.
 */

const BOILERPLATE_PREFIX =
  /^(?:skip\s+(?:to\s+)?(?:the\s+)?(?:main\s+)?(?:content|navigation)|jump\s+to\s+(?:the\s+)?(?:main\s+)?content|back\s+to\s+(?:main\s+)?content|back\s+to\s+top|go\s+to\s+main\s+content)\b[\s:.,;!?\u2013\u2014\u2026-]*/i;

const BOILERPLATE_LINE =
  /^(?:skip\s+(?:to\s+)?(?:the\s+)?(?:main\s+)?(?:content|navigation)|jump\s+to\s+(?:the\s+)?(?:main\s+)?content|back\s+to\s+(?:main\s+)?content|back\s+to\s+top|go\s+to\s+main\s+content)\b/i;

/**
 * Non-functional interactive shells. Scripts are already removed by DOMPurify,
 * so anything left from these tags is a dead frame the traveller cannot use.
 */
const WIDGET_SELECTOR = [
  "canvas",
  "object",
  "embed",
  "video",
  "audio",
  "template",
  "map",
  "area",
  "[role='progressbar']",
  "[role='slider']",
  "[role='spinbutton']",
  "[role='toolbar']",
  "[data-widget]",
  "[data-embed]",
  "[data-interactive]",
  "[class*='widget']",
  "[class*='interactive']",
  "[class*='embed-container']",
  "[id*='widget']",
].join(",");

/** Flatten markup to plain text (same behaviour the old pipeline used). */
export function stripTags(html) {
  return String(html ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Decode HTML entities, including the double-encoded ones some publishers emit.
 *
 * A feed can hand us `Alaska&amp;#039;s`, which one pass turns into
 * `Alaska&#039;s` — still visibly broken in a title or card. Two passes are
 * enough for real-world double encoding and stop as soon as the text settles,
 * so an ordinary `Tom &amp; Jerry` is decoded exactly once.
 */
export function decodeEntities(value) {
  if (!value) return "";
  let out = String(value);

  for (let pass = 0; pass < 2; pass += 1) {
    const decoded =
      new JSDOM(`<!doctype html><body>${out}</body>`).window.document.body.textContent || "";
    if (decoded === out) break;
    out = decoded;
  }

  return out;
}

/* Aeon closes every excerpt with "- by <Author> Read on Aeon". It is publisher
 * chrome, not the story's own words, so it must never reach a card preview. */
const AEON_BYLINE_SUFFIX = /\s*(?:[-–—|·]\s*)?by\s+.+?\s+read\s+on\s+aeon\s*$/i;
const AEON_SOURCE_SUFFIX = /\s*(?:[-–—|·]\s*)?read\s+on\s+aeon\s*$/i;

/** Remove trailing publisher/attribution chrome from an excerpt or preview. */
export function stripExcerptChrome(value) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(AEON_BYLINE_SUFFIX, "")
    .replace(AEON_SOURCE_SUFFIX, "")
    .replace(/\s*[-–—|·:,;]\s*$/, "")
    .trim();
}

/**
 * Remove publisher chrome that leads a text run.
 *
 * Applied repeatedly so "Skip to main content Skip to main content…" (which
 * some sites nest) cannot survive as a preview line.
 */
export function stripBoilerplateText(text) {
  let out = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();

  for (let guard = 0; guard < 8; guard += 1) {
    const next = out.replace(BOILERPLATE_PREFIX, "").trim();
    if (next === out) break;
    out = next;
  }

  return out;
}

function normalizeText(html) {
  return stripBoilerplateText(stripTags(html))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Clean one extracted article body.
 *
 * @param {string} html Raw Readability (or feed) HTML.
 * @param {string} baseUrl The article URL, used to resolve relative links.
 * @param {string} [dek] The feed subtitle/excerpt, used to drop a duplicated lead.
 * @returns {string} Cleaned HTML, still to be sanitized by DOMPurify.
 */
export function cleanArticleHtml(html, baseUrl, dek = "") {
  const dom = new JSDOM(`<!doctype html><html><body>${html ?? ""}</body></html>`, {
    url: baseUrl,
  });
  const doc = dom.window.document;

  // 1. Frozen interactive embeds: they cannot work in an offline edition.
  for (const node of Array.from(doc.querySelectorAll(WIDGET_SELECTOR))) node.remove();

  // 2. "Skip to main content" links and similar short chrome nodes.
  for (const node of Array.from(doc.querySelectorAll("a, button, span, p, div, li"))) {
    const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
    if (text && text.length <= 60 && BOILERPLATE_LINE.test(text)) node.remove();
  }

  // 3. A leading paragraph that repeats the subtitle or the next paragraph.
  const paragraphs = Array.from(doc.querySelectorAll("p"));
  const first = paragraphs[0];
  const second = paragraphs[1];

  if (first && second) {
    const firstText = normalizeText(first.innerHTML);
    const secondText = normalizeText(second.innerHTML);
    const dekText = normalizeText(dek);

    const repeatsNext = firstText.length > 0 && firstText === secondText;
    const repeatsDek =
      dekText.length >= 24 &&
      firstText.length > 0 &&
      (firstText === dekText || firstText.startsWith(dekText));

    if (repeatsNext || repeatsDek) first.remove();
  }

  // 4. Empty shells left behind by the removals above.
  for (const node of Array.from(doc.body.querySelectorAll("p, div, section, aside, figure"))) {
    if (!node.querySelector("img, picture") && stripTags(node.innerHTML).length === 0) {
      node.remove();
    }
  }

  return doc.body.innerHTML;
}

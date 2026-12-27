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

/**
 * Tags that really do end a word: a paragraph, a list item, a heading or a
 * `<br>` must leave a space behind or two blocks would run together.
 *
 * Everything else is inline (`<span>`, `<a>`, `<em>`…) and is removed without a
 * separator. Replacing *every* tag with a space used to split a drop cap
 * (`<span>L</span>ast week` → `L ast week`) and push punctuation away from its
 * word (`<a>2026</a>,` → `2026 ,`).
 */
const BLOCK_LEVEL_TAG =
  /<\/?(?:p|div|br|hr|li|ul|ol|dl|dt|dd|h[1-6]|blockquote|tr|td|th|thead|tbody|tfoot|table|section|article|header|footer|aside|main|nav|figure|figcaption|pre|form|fieldset)\b[^>]*>/gi;

/** Flatten markup to plain text, keeping block boundaries but not inline tags. */
export function stripTags(html) {
  return String(html ?? "")
    .replace(BLOCK_LEVEL_TAG, " ")
    .replace(/<[^>]+>/g, "")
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

/* WordPress appends "The post <title> appeared first on <site>." to its feed
 * excerpts. It is boilerplate, not a standfirst, so it never reaches a card. */
const WORDPRESS_SUFFIX = /[\s.]*the post\b.*?\bappeared first on\b.*$/i;
const READ_MORE_SUFFIX =
  /[\s…:–—-]*(?:continue reading|read more|read the full (?:story|article|post))\b[\s.:…–—-]*$/i;

/* Saturday Morning Breakfast Cereal publishes its strip through RSS as a link
 * to the bonus panel plus a "Hovertext:" label above the alt joke. Neither is
 * the comic, so a card preview must never open with "Click here to go see the
 * bonus panel! Hovertext: …". */
const COMIC_BONUS_PANEL =
  /\b(?:click|tap|go)\b[^.!?]{0,48}\b(?:see|view|read)\s+the\s+bonus\s+panel\b[^.!?]*[.!?]?/gi;
const COMIC_BONUS_PANEL_LINE = /^(?:click|tap)\b.*\bbonus\s+panel\b/i;
const COMIC_HOVERTEXT_LABEL = /\bhover\s*text\s*:\s*/gi;
const COMIC_HOVERTEXT_TEST = /\bhover\s*text\s*:/i;

/* A truncated excerpt must never end in "graves.…" — the sentence period and
 * the ellipsis are the same mark said twice. */
const TRAILING_DOTS = /[\s.…]+$/;

/* BBC (and a few syndication partners) emit concatenated bylines such as
 * "ByDan JohnsonKyiv correspondent". Repair the two missing spaces without
 * touching ordinary names: the split only fires after a 3+ letter lowercase
 * run, so "McDonald" and "iPhone" stay intact. */
const BYLINE_START = /^By(?=[A-Z])/;
const BYLINE_CAMEL_BOUNDARY = /([a-z]{3,})([A-Z][a-z]{2,})/g;

/* Captions sometimes lead with an orphaned label ("Figure caption, A rocket…"). */
const FIGURE_CAPTION_PREFIX = /^\s*figure\s+caption\s*[,:;–—-]\s*/i;

/* BBC prints a screen-reader credit line above/below every image ("Image
 * source, Getty Images") and labels its captions ("Image caption, A rocket…").
 * The source line is pure boilerplate; the caption label is chrome, not copy. */
const IMAGE_SOURCE_LINE = /^\s*image\s+source\b/i;
const IMAGE_CAPTION_PREFIX = /^\s*image\s+caption\s*[,:;–—-]\s*/i;

/* BBC closes the body with a "More on this story" related-links module. It is
 * navigation chrome, never the article, and its empty items leave dead bullets. */
const MORE_ON_THIS_STORY = /^more on this story\b/i;

/* Some publishers repeat a photo credit twice: the credit ends a caption
 * paragraph ("… Michael M. Santiago/Getty Images North America") and the exact
 * same string is emitted again as the next standalone paragraph. A credit is
 * short and names a person/photographer plus an agency or wire service, so it
 * is safe to drop the second copy while ordinary prose is left untouched. */
const CREDIT_AGENCY =
  /\b(?:getty\s+images?|associated\s+press|ap\s+photo|reuters|agence\s+france-presse|afp|epa|shutterstock|alamy|bloomberg|invision|zuma\s+press|icon\s+sportswire|sipa\s+usa|anadolu|vantor)\b/i;
const CREDIT_NAME_SLASH_AGENCY = /^[^/]{2,80}\/[^/]{2,80}$/;
/* Ars Technica labels its inline credits "Credit: Vantor"; the label is
 * furniture, the agency name is not. */
const CREDIT_LABEL = /^\s*(?:photo\s+)?credit\s*[:–—-]\s*/i;
const CREDIT_LABEL_TEST = /^\s*(?:photo\s+)?credit\s*[:–—-]\s*\S/i;

/** Drop a leading "Credit:" / "Photo credit:" label; keep the name after it. */
export function stripCreditLabel(value) {
  return String(value ?? "").replace(CREDIT_LABEL, "").trim();
}

/**
 * Is this short text run a photo credit rather than the story? Pure and
 * text-level so the E2E suite can prove it without a live feed.
 */
export function isPhotoCreditLine(value) {
  const text = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text || text.length > 140) return false;
  if (CREDIT_LABEL_TEST.test(text)) return true;
  if (CREDIT_AGENCY.test(text)) {
    return !/[.!?]\s*$/.test(text) && text.split(/\s+/).length <= 12;
  }
  return CREDIT_NAME_SLASH_AGENCY.test(text) && /[A-Z]/.test(text);
}

/* NPR renders every photo caption with a "hide caption" / "toggle caption"
 * button. Readability keeps the button's label as a plain text run, so a packed
 * caption ships as "Hulton Archive/Getty Images hide caption". The label is UI
 * chrome, never the caption's own words: only a phrase that leads or trails a
 * text run is removed, so ordinary prose ("you can hide caption text") stays. */
const NPR_CAPTION_CHROME = /\b(?:hide|toggle)\s+caption\b/gi;
const NPR_CAPTION_CHROME_TEST = /\b(?:hide|toggle)\s+caption\b/i;
const NPR_CAPTION_CHROME_LINE = /^(?:hide|toggle)\s+caption\b[\s:.,;!?…–—-]*$/i;
const NPR_CAPTION_TRAILING = /\s*\b(?:hide|toggle)\s+caption\b[\s:.,;!?…–—-]*$/i;
const NPR_CAPTION_LEADING = /^(?:hide|toggle)\s+caption\b[\s:.,;!?…–—-]*\s*/i;

/**
 * Remove NPR's caption-button chrome from a text run or card preview.
 *
 * Pure and text-level so the E2E suite can prove it without a live feed. Looping
 * handles a caption that kept both labels ("… hide caption toggle caption").
 */
export function stripCaptionChrome(value) {
  let out = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();

  for (let guard = 0; guard < 4; guard += 1) {
    const next = out.replace(NPR_CAPTION_TRAILING, "").replace(NPR_CAPTION_LEADING, "").trim();
    if (next === out) break;
    out = next;
  }

  return out;
}

/* Colossal (and other reader-funded publishers) append a membership/donation
 * ask to the story body and the feed excerpt: "Do stories and artists like this
 * matter to you? Become a Colossal Member today and support independent arts
 * publishing for as little as $5 per month." The ask is addressed to the
 * reader, needs a live site to act on, and is not part of the article — so it
 * must never reach an offline card or reader. Each pattern is deliberately
 * imperative/addressed-to-reader shaped: a reported sentence that merely
 * mentions members or a donation stays put. */
const MEMBERSHIP_PLEA_PATTERNS = [
  /\bdo\s+(?:stories|journalism|reporting|work|photos?|comics?)\s+(?:and\s+[^?]{1,48}?\s+)?like\s+this\s+matter\s+to\s+you\s*\?/i,
  /\bbecome\s+(?:a\s+|an\s+|our\s+)?(?:[\w’'&-]+\s+){0,2}member\b[^.!?]{0,200}\b(?:today|now)\b/i,
  /\b(?:join|become)\s+(?:a\s+|an\s+|our\s+)?(?:paying\s+|founding\s+|supporting\s+|monthly\s+)?member\b[^.!?]{0,140}\b(?:support|help|keep|independent|journalism)\b/i,
  /\bconsider\s+(?:becoming|joining)\b[^.!?]{0,80}\b(?:member|supporter)\b/i,
  /\b(?:please\s+|kindly\s+)?support\s+(?:our|independent|this|local)\s+(?:journalism|reporting|newsroom|arts\s+publishing)\b[^.!?]{0,140}\b(?:today|now|monthly|donat|member|subscribe)\b/i,
  /\b(?:help\s+)?support\s+our\s+programs?\b/i,
  /\byou['’]ll\s+(?:connect|join)\s+(?:with\s+)?(?:a|our)\s+community\b/i,
  /\bdonate\s+(?:today|now|here)\b/i,
  /\bmake\s+a\s+(?:one-?time\s+|monthly\s+|tax-deductible\s+)?donation\b/i,
  /\bbecome\s+a\s+(?:paid\s+|paying\s+|monthly\s+)?supporter\b/i,
  /\bgive\s+(?:a\s+)?(?:gift|donation)\s+(?:today|now)\b/i,
];

/** One union regex: does this text contain any membership/donation ask? */
const MEMBERSHIP_PLEA_RE = new RegExp(
  MEMBERSHIP_PLEA_PATTERNS.map((pattern) => `(?:${pattern.source})`).join("|"),
  "i"
);

/** Split prose into sentences, keeping the closing punctuation with its sentence. */
function splitSentences(text) {
  const source = String(text ?? "");
  const out = [];
  const boundary = /[.!?]+["'’”)\]]?(?=\s|$)/g;
  let start = 0;
  let match = boundary.exec(source);

  while (match) {
    out.push(source.slice(start, match.index + match[0].length).trim());
    start = match.index + match[0].length;
    match = boundary.exec(source);
  }

  const tail = source.slice(start).trim();
  if (tail) out.push(tail);
  return out.filter(Boolean);
}

/** Is this whole text run a membership/donation ask (rather than real prose)? */
export function isMembershipPleaText(value) {
  const text = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return Boolean(text) && MEMBERSHIP_PLEA_RE.test(text);
}

/**
 * Strip membership/donation ask sentences from an excerpt or a preview.
 *
 * Pure and text-level so the E2E suite can prove it without a live feed. A
 * sentence that carries real information survives; only the imperative ask is
 * removed, so an article that discusses a museum's membership drive keeps its
 * reporting.
 */
export function stripMembershipPleas(value) {
  const text = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text || !MEMBERSHIP_PLEA_RE.test(text)) return text;

  const kept = splitSentences(text).filter((sentence) => !MEMBERSHIP_PLEA_RE.test(sentence));
  return kept.join(" ").replace(/\s+/g, " ").trim();
}

/* NPR's Up First newsletter opens every story with the same lead-in:
 * "Good morning. You're reading the Up First newsletter. Subscribe here to get
 * it delivered to your inbox, and listen to the Up First podcast for all the
 * news you need to start your day." It is publisher chrome, not the story, and
 * it was reaching the reader as the first paragraph. */
const NPR_UP_FIRST_LEAD =
  /^(?:good\s+(?:morning|afternoon|evening)\s*[.,!—–-]*\s*)?(?:you['’]re\s+)?reading\s+the\s+up\s+first\s+newsletter\b/i;
const NPR_UP_FIRST_ASK =
  /(?:\bsubscribe\b|\bsign\s+up\b)[^.]{0,160}\blisten\s+to\s+the\s+up\s+first\s+podcast\b/i;

/** Is this block text NPR's newsletter preamble rather than the story? */
function isNprUpFirstChrome(text) {
  return NPR_UP_FIRST_LEAD.test(text) || NPR_UP_FIRST_ASK.test(text);
}

/* A drop cap is sometimes emitted as two tokens ("A s a student"), because the
 * publisher split the first letter into its own element. Re-join only the
 * unambiguous shape: one capital, then a single lower-case letter. "I am" is
 * two letters, so an ordinary sentence is left alone. */
const SPLIT_DROP_CAP = /^([A-Z])\s+([a-z])(?=\s)/;

/* Every image that survives the build must live in the packed image folder.
 * Anything else (an external CDN, a relative `/images/foo.jpg`) can only show
 * a broken frame in airplane mode, so it is removed. */
export const LOCAL_IMAGE_PREFIX = "./data/images/";

/**
 * Issue fix — inline `<svg>` icons are UI chrome, not article content.
 *
 * When a publisher's video player is stripped (DW News is the usual offender),
 * the play button's inline `<svg>` survives. With no width/height attributes it
 * expands to the full column width, painting a ~450px blank icon in the middle
 * of the story. Remove every inline `<svg>` (with its `<symbol>`/`<use>`
 * children) before the body reaches the reader. `localizeImages()` calls it
 * again as a belt-and-braces guarantee.
 *
 * Pure and DOM-only so the E2E suite can prove it without a network.
 */
export function stripInlineSvg(html) {
  const dom = new JSDOM(`<!doctype html><html><body>${html ?? ""}</body></html>`);
  const doc = dom.window.document;

  for (const node of Array.from(doc.querySelectorAll("svg"))) node.remove();

  // A player wrapper left holding only whitespace would print as a dead gap.
  for (const node of Array.from(doc.querySelectorAll("p, figure, div, span"))) {
    if (!node.querySelector("img, picture, video, audio") && stripTags(node.innerHTML).length === 0) {
      node.remove();
    }
  }

  return doc.body.innerHTML;
}

/**
 * Issue #37 — no unlocalized `<img>` may reach offline article HTML.
 *
 * `localizeImages()` downloads and re-encodes each picture, but a source that
 * failed (or a `<picture>` whose `<source>` still points at the publisher's
 * CDN) used to leave markup behind that the reader would try to fetch with no
 * network. This is the final guarantee: keep only images whose `src` is already
 * a packed `./data/images/...` file, drop every `<source>`/`srcset` that could
 * override it, and remove the empty `<picture>` shells left behind.
 *
 * Pure and DOM-only so `e2e/live-bugs.spec.ts` can prove it without a network.
 */
export function stripUnlocalizedImages(html, localPrefix = LOCAL_IMAGE_PREFIX) {
  const dom = new JSDOM(`<!doctype html><html><body>${html ?? ""}</body></html>`);
  const doc = dom.window.document;

  // A <source> can win over a localized <img> and point at an external URL.
  for (const source of Array.from(doc.querySelectorAll("source"))) source.remove();

  for (const img of Array.from(doc.querySelectorAll("img"))) {
    const src = (img.getAttribute("src") || "").trim();
    if (!src.startsWith(localPrefix)) {
      img.remove();
      continue;
    }
    img.removeAttribute("srcset");
    img.removeAttribute("sizes");
    // Strip every `data-*` attribute (data-src, data-lazy-src, data-original,
    // …) so no external fallback URL survives in the offline HTML.
    for (const attr of Array.from(img.attributes)) {
      if (attr.name.startsWith("data-")) img.removeAttribute(attr.name);
    }
  }

  // `<picture>` wrappers without a surviving <img> are dead shells.
  for (const picture of Array.from(doc.querySelectorAll("picture"))) {
    if (!picture.querySelector("img")) picture.remove();
  }

  // Empty shells left behind by the removals above would print as dead gaps.
  for (const node of Array.from(doc.querySelectorAll("p, figure, div, span"))) {
    if (!node.querySelector("img, picture") && stripTags(node.innerHTML).length === 0) {
      node.remove();
    }
  }

  return doc.body.innerHTML;
}

/* A Markdown link target may contain one level of nested parentheses
 * (`…/wiki/Foo_(bar)`), so a naive `[^)]*` would leave `(bar)` behind. */
const MD_TARGET = "(?:[^()\\s]|\\([^()]*\\))*";

const MD_IMAGE = new RegExp(`!\\[([^\\]]*)\\]\\(\\s*${MD_TARGET}\\s*\\)`, "g");
const MD_LINK = new RegExp(`\\[([^\\]]*)\\]\\(\\s*${MD_TARGET}\\s*\\)`, "g");
const MD_REFERENCE_LINK = /\[([^\]]+)\]\[[^\]]*\]/g;
const MD_BRACKET = /\[([^\]]+)\]/g;
const MD_AUTOLINK = /<((?:https?:\/\/|mailto:)[^>\s]+)>/gi;
const MD_INLINE_CODE = /`+([^`]+)`+/g;
const MD_BOLD = /(\*\*|__)(.+?)\1/g;
const MD_STRIKE = /~~(.+?)~~/g;
const MD_ITALIC = /(^|[\s(])[*_]([^*_\n]+)[*_](?=$|[\s).,;:!?])/g;
const MD_HEADING = /^\s{0,3}#{1,6}\s+/gm;
const MD_BLOCKQUOTE = /^\s{0,3}>\s?/gm;
const MD_BULLET = /^\s{0,3}[-*+]\s+/gm;
const BARE_URL = /(?:https?:\/\/|www\.)[^\s<>()[\]{}"']+/gi;

/**
 * Flatten raw Markdown into the plain sentence a card can actually show.
 *
 * Publishers (and Lemmy post bodies in particular) hand over Markdown
 * constantly: `[#TextureTuesday](https://…)` became a card preview verbatim.
 * A link keeps its label, an inline image is dropped entirely (its alt text is
 * not the story), emphasis / code / strike markers disappear, and a bare URL
 * that was never wrapped in a link is removed rather than shown as a string of
 * characters nobody can tap in a packed edition.
 *
 * Pure and text-level so the E2E suite can prove it without a live feed.
 */
export function stripMarkdown(value) {
  const out = String(value ?? "")
    .replace(MD_IMAGE, " ")
    .replace(MD_LINK, "$1")
    .replace(MD_REFERENCE_LINK, "$1")
    .replace(MD_BRACKET, "$1")
    .replace(MD_AUTOLINK, " ")
    .replace(MD_INLINE_CODE, "$1")
    .replace(MD_BOLD, "$2")
    .replace(MD_STRIKE, "$1")
    .replace(MD_HEADING, "")
    .replace(MD_BLOCKQUOTE, "")
    .replace(MD_BULLET, "")
    .replace(MD_ITALIC, "$1$2")
    .replace(BARE_URL, " ")
    .replace(/\(\s*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return out;
}

/**
 * Remove comic-strip RSS chrome (SMBC's bonus-panel link and `Hovertext:` label).
 *
 * The strip itself is the story; the link to the bonus panel and the label above
 * the alt joke are publisher furniture. Pure and text-level so the E2E suite can
 * prove it without a live feed.
 */
export function stripComicChrome(value) {
  return String(value ?? "")
    .replace(COMIC_BONUS_PANEL, " ")
    .replace(COMIC_HOVERTEXT_LABEL, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Clamp a preview to `max` characters with one honest ellipsis.
 *
 * The builder used to append `...` after a plain `slice()`, so a sentence that
 * ended on a full stop shipped as `graves.…`. Trailing dots (and any existing
 * ellipsis) are trimmed before the single mark is appended.
 */
export function clampExcerpt(value, max = 220) {
  const text = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return "";
  const limit = Number.isFinite(Number(max)) && Number(max) > 1 ? Math.round(Number(max)) : 220;
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit - 1).replace(TRAILING_DOTS, "").trimEnd();
  return `${cut}…`;
}

/**
 * Remove trailing publisher/attribution chrome from an excerpt or preview.
 *
 * Feeds hand over raw Markdown surprisingly often (`**bold**`, `[text](url)`),
 * and both WordPress and "Continue reading" footers are chrome rather than the
 * story's own words. Everything here is text-level so it can be proven without
 * a live feed.
 */
export function stripExcerptChrome(value) {
  let out = stripCaptionChrome(stripComicChrome(stripMarkdown(value)));

  out = out
    .replace(/\s+/g, " ")
    .trim()
    .replace(SPLIT_DROP_CAP, "$1$2")
    .replace(WORDPRESS_SUFFIX, "")
    .replace(READ_MORE_SUFFIX, "")
    .replace(AEON_BYLINE_SUFFIX, "")
    .replace(AEON_SOURCE_SUFFIX, "")
    .replace(/\s*[-–—|·:,;]\s*$/, "")
    .trim();

  // A caption label can sit before a trailing "Read more" suffix, so trim it
  // once more after the publisher chrome is gone.
  return stripMembershipPleas(stripCaptionChrome(out));
}

/**
 * Repair publisher byline artefacts.
 *
 * BBC hands over "ByDan JohnsonKyiv correspondent, BBC News" as one text run.
 * The fix is deliberately narrow: insert a space after a leading `By` and at a
 * concatenated capitalised word boundary. Ordinary bylines are left untouched.
 */
export function normalizeBylineText(value) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(BYLINE_START, "By ")
    .replace(BYLINE_CAMEL_BOUNDARY, "$1 $2");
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
 * Issue fix — drop a repeated consecutive photo credit/caption.
 *
 * NPR (and a few syndication partners) can end a caption paragraph with a
 * credit and then emit the exact same credit string as the next standalone
 * paragraph. The duplicate is removed when it repeats the immediately preceding
 * block's text or trails it verbatim; a first credit is always kept. A caption
 * that repeats the text of an image block directly before it is dropped too.
 *
 * Pure and DOM-only so the E2E suite can prove it without a network.
 */
export function dedupePhotoCredits(html) {
  const dom = new JSDOM(`<!doctype html><html><body>${html ?? ""}</body></html>`);
  const doc = dom.window.document;
  dedupePhotoCreditsIn(doc);
  return doc.body.innerHTML;
}

function dedupePhotoCreditsIn(doc) {
  for (const block of Array.from(doc.querySelectorAll("p, figcaption"))) {
    if (!block.isConnected) continue;

    const text = (block.textContent ?? "").replace(/\s+/g, " ").trim();
    const key = normalizeText(text);
    const previous = block.previousElementSibling;
    if (!key || !previous) continue;

    const previousText = (previous.textContent ?? "").replace(/\s+/g, " ").trim();
    const previousKey = normalizeText(previousText);
    if (!previousKey) continue;

    const credit = isPhotoCreditLine(text);
    const creditLabel = CREDIT_LABEL_TEST.test(text) || CREDIT_LABEL_TEST.test(previousText);
    const previousHasMedia = Boolean(previous.querySelector("img, picture"));

    // A caption/credit copied verbatim, either with or without its "Credit:"
    // label (Ars Technica emits the full caption twice, the second time with
    // `Credit: Vantor`). Compare the labelled forms too, so the label can never
    // make an exact duplicate look like new text.
    const repeatsPrevious =
      previousKey === key ||
      previousKey.endsWith(` ${key}`) ||
      (normalizeText(stripCreditLabel(previousText)) !== "" &&
        normalizeText(stripCreditLabel(previousText)) ===
          normalizeText(stripCreditLabel(text)));

    // Only caption-shaped duplication is removed: an image's own caption, a
    // credit, a "Credit:" line, or a short block repeating a `figcaption`.
    const captionShaped =
      credit ||
      creditLabel ||
      previousHasMedia ||
      (previous.tagName === "FIGCAPTION" && key.split(" ").length <= 120);

    if (repeatsPrevious && captionShaped) block.remove();
  }
}

/**
 * Remove inline membership/donation asks from an article body.
 *
 * Two passes, because reader-funded publishers ship the ask two ways:
 *
 *  1. **Its own short block** — Colossal's ask is one paragraph (sometimes with
 *     a donate link inside it), so a leaf block whose whole text is the ask is
 *     removed outright.
 *  2. **Trailing/inline sentences** — a real paragraph that drifts into "Become
 *     a member today…" keeps its reporting and loses only the ask sentence(s).
 *
 * Pure and DOM-only so the E2E suite can prove it without a network.
 */
export function stripMembershipPleasFromHtml(html) {
  const dom = new JSDOM(`<!doctype html><html><body>${html ?? ""}</body></html>`);
  stripMembershipPleasIn(dom.window.document, dom.window);
  return dom.body.innerHTML;
}

/** Every text node under `root`, with its offset in the concatenated text. */
function textNodeMap(root, window) {
  const walker = window.document.createTreeWalker(root, window.NodeFilter.SHOW_TEXT);
  const entries = [];
  let text = "";

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    entries.push({ node, start: text.length, end: text.length + node.data.length });
    text += node.data;
  }

  return { entries, text };
}

/**
 * Character ranges to delete for the ask(s) found in `text`.
 *
 * A match starts at the ask itself and runs to the end of its sentence, so a
 * trailing second sentence ("… support independent arts publishing") goes with
 * it while prose *before* the ask is never touched.
 */
function membershipPleaRanges(text) {
  const re = new RegExp(MEMBERSHIP_PLEA_RE.source, "gi");
  const ranges = [];
  let match = re.exec(text);

  while (match) {
    const sentenceEnd = /[.!?]+["'’”)\]]?(?=\s|$)/g;
    sentenceEnd.lastIndex = match.index + match[0].length;
    const boundary = sentenceEnd.exec(text);
    const stop = boundary ? boundary.index + boundary[0].length : text.length;

    ranges.push([match.index, stop]);
    re.lastIndex = Math.max(re.lastIndex, stop);
    match = re.exec(text);
  }

  return ranges;
}

/** Remove `ranges` from the text nodes, keeping the text outside them. */
function cutTextNodeRanges(entries, ranges) {
  if (ranges.length === 0) return;

  for (const { node, start, end } of entries) {
    let out = "";
    let cursor = start;

    for (const [rangeStart, rangeEnd] of ranges) {
      if (rangeEnd <= cursor || rangeStart >= end) continue;
      const cutStart = Math.max(rangeStart, cursor);
      const cutEnd = Math.min(rangeEnd, end);
      out += node.data.slice(cursor - start, cutStart - start);
      cursor = cutEnd;
    }

    out += node.data.slice(cursor - start);
    node.data = out;
  }
}

function stripMembershipPleasIn(doc, window) {
  const LEAF_BLOCK_SELECTOR =
    "p, li, figcaption, blockquote, aside, span, div, section, em, strong";

  for (const node of Array.from(doc.querySelectorAll(LEAF_BLOCK_SELECTOR))) {
    if (!node.isConnected) continue;
    if (node.querySelector("p, div, section, article, ul, ol, figure, blockquote, table")) continue;
    if (node.querySelector("img, picture")) continue;

    const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
    if (!text || text.length > 400 || !isMembershipPleaText(text)) continue;

    // Cut the ask out of the block's own text nodes, so an ask wrapped around a
    // donate link (`Become a <a>Colossal Member</a> today…`) cannot leave a
    // half-sentence behind. A block made only of the ask ends up empty.
    const { entries, text: raw } = textNodeMap(node, window);
    cutTextNodeRanges(entries, membershipPleaRanges(raw));

    if ((node.textContent ?? "").replace(/\s+/g, " ").trim() === "") node.remove();
  }
}

/** "Ann Lee is a writer at…", tested only on lines above the story itself. */
const WRITER_BIO =
  /^\p{Lu}[\p{L}.'’-]+(?: \p{Lu}[\p{L}.'’-]*){1,3} (?:is|was|has been) (?:a|an|the|our)\b.{0,80}\b(?:[Ww]riter|[Ee]ditor|[Rr]eporter|[Jj]ournalist|[Cc]ritic|[Cc]ontributor|[Aa]uthor|[Cc]olumnist)\b/u;

/** A line that holds nothing but when the story was published or updated. */
const DATE_LINE =
  /^(?:(?:first |last )?(?:published|updated|posted)(?: on)?:? *(?:[a-z]{3,9}\.? \d{1,2},? \d{4}|\d{1,2} [a-z]{3,9}\.? \d{4})(?:,? (?:at )?\d{1,2}:\d{2} ?(?:[ap]\.?m\.?)?(?: [a-z]{2,4})?)? *)+(?:https?:\/\/\S+)?$/i;

/**
 * Clean one extracted article body.
 *
 * @param {string} html Raw Readability (or feed) HTML.
 * @param {string} baseUrl The article URL, used to resolve relative links.
 * @param {string} [dek] The feed subtitle/excerpt, used to drop a duplicated lead.
 * @param {string} [title] The article headline, used to drop a repeated H1/H2.
 * @returns {string} Cleaned HTML, still to be sanitized by DOMPurify.
 */
export function cleanArticleHtml(html, baseUrl, dek = "", title = "") {
  const dom = new JSDOM(`<!doctype html><html><body>${html ?? ""}</body></html>`, {
    url: baseUrl,
  });
  const doc = dom.window.document;

  // 1. Frozen interactive embeds: they cannot work in an offline edition.
  for (const node of Array.from(doc.querySelectorAll(WIDGET_SELECTOR))) node.remove();

  // 1a. Issue fix — a stripped video player leaves its inline `<svg>` play icon
  // behind, and without dimensions it expands to the whole column. SVG is UI
  // chrome here, never article content.
  for (const svg of Array.from(doc.querySelectorAll("svg"))) svg.remove();

  // 1b. A leading headline that repeats the feed title would print the story
  // name twice above the hero image (BBC is the usual offender). Only the first
  // heading is considered, and only an exact normalized match is removed.
  const leadingHeading = doc.querySelector("h1, h2");
  if (leadingHeading) {
    const headingText = normalizeText(decodeEntities(leadingHeading.innerHTML));
    const titleText = normalizeText(decodeEntities(title));
    if (titleText.length > 0 && headingText === titleText) leadingHeading.remove();
  }

  // 1c. Issue #37 — the reader renders the story title as the page's only
  // <h1>, so any <h1> left in the body (Experimental History, Bored Panda,
  // Kagi Small Web) would print a second top-level heading. Demote it to <h2>,
  // keeping its classes and children intact.
  for (const h1 of Array.from(doc.querySelectorAll("h1"))) {
    const h2 = doc.createElement("h2");
    for (const attr of Array.from(h1.attributes)) h2.setAttribute(attr.name, attr.value);
    while (h1.firstChild) h2.appendChild(h1.firstChild);
    h1.replaceWith(h2);
  }

  // 2. "Skip to main content" links and similar short chrome nodes.
  for (const node of Array.from(doc.querySelectorAll("a, button, span, p, div, li"))) {
    const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
    if (text && text.length <= 60 && BOILERPLATE_LINE.test(text)) node.remove();
  }

  // 2a. What some sites print above the story: the date line, which the app
  // shows itself, and on Polygon and its sister sites the writer's biography
  // and a sign-in link.
  for (const node of Array.from(doc.querySelectorAll("p, div, span, time"))) {
    const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
    if (text.length <= 140 && DATE_LINE.test(text) && !node.querySelector("img")) node.remove();
  }
  const storyBody = doc.querySelector("#article-body");
  if (storyBody) {
    for (const node of Array.from(
      doc.querySelectorAll("[data-nosnippet], a[id^='login-button']")
    )) {
      if (!storyBody.contains(node) && !node.contains(storyBody) && !node.querySelector("img")) {
        node.remove();
      }
    }
    for (const node of Array.from(doc.querySelectorAll("p"))) {
      const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
      if (!storyBody.contains(node) && WRITER_BIO.test(text)) node.remove();
    }
  }
  // Deutsche Welle's share link and its "Prefer DW on Google" button.
  for (const node of Array.from(
    doc.querySelectorAll(
      "[data-tracking-name='sharing-icons-inline'], [data-tracking-name='content-google-preferred-source']"
    )
  )) {
    node.remove();
  }

  // 2b. Drop caps split into their own paragraph ("<p>A</p><p>s a student…</p>").
  // Re-join the lone letter so neither the reader nor the card excerpt starts
  // with "A s a student".
  const loneFirst = doc.querySelector("p");
  if (loneFirst) {
    const letter = (loneFirst.textContent ?? "").trim();
    const next = loneFirst.nextElementSibling;

    if (/^[A-Za-z]$/.test(letter) && next && next.tagName === "P") {
      next.insertBefore(doc.createTextNode(letter), next.firstChild);
      loneFirst.remove();
    }
  }

  // 2c. WordPress / "Continue reading" footers at the very end of the body.
  for (const node of Array.from(doc.querySelectorAll("p"))) {
    const text = normalizeText(node.innerHTML);
    if (text.length <= 320 && /^the post\b.*\bappeared first on\b/.test(text)) node.remove();
  }

  // 2d. Issue #27 — BBC bylines arrive concatenated. Repair short byline
  // containers only, so a normal paragraph is never re-spaced.
  for (const node of Array.from(doc.querySelectorAll("p, span, strong, em"))) {
    if (node.querySelector("p, div, section, figure, ul, ol, h1, h2, h3, h4, h5, h6")) continue;
    const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
    if (!/^By[A-Z]/.test(text) || text.length > 180) continue;
    const normalized = normalizeBylineText(text);
    if (normalized !== text) node.textContent = normalized;
  }

  // 2e. Issue #27 — orphaned "Figure caption," labels and empty bullets. The
  // label is removed from the start of its text node (structure and any image
  // stay intact) before the empty-shell sweep below.
  // Issue fix — BBC's "Image source, Getty Images" credit line is dropped
  // entirely, and "Image caption," loses its label while keeping the words.
  // NPR's "hide caption" / "toggle caption" buttons are UI chrome: the whole
  // button/span (or inline bold wrapper) goes, then any label left inside a
  // caption text run is trimmed.
  for (const node of Array.from(doc.querySelectorAll("button, span, a, strong, em, b, i"))) {
    if (node.querySelector("img, picture, p, div, section, figure, ul, ol")) continue;
    const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
    if (text && text.length <= 40 && NPR_CAPTION_CHROME_LINE.test(text)) node.remove();
  }

  const walker = doc.createTreeWalker(doc.body, dom.window.NodeFilter.SHOW_TEXT);
  for (let textNode = walker.nextNode(); textNode; textNode = walker.nextNode()) {
    const data = textNode.data;

    if (IMAGE_SOURCE_LINE.test(data)) {
      textNode.data = "";
      continue;
    }

    if (FIGURE_CAPTION_PREFIX.test(data)) {
      textNode.data = data.replace(FIGURE_CAPTION_PREFIX, "").trimStart();
    } else if (IMAGE_CAPTION_PREFIX.test(data)) {
      textNode.data = data.replace(IMAGE_CAPTION_PREFIX, "").trimStart();
    }

    // SMBC's strip body carries a "Hovertext:" label above the alt joke.
    if (COMIC_HOVERTEXT_TEST.test(textNode.data)) {
      textNode.data = textNode.data.replace(COMIC_HOVERTEXT_LABEL, "").trimStart();
    }

    // NPR's caption button label, e.g. "Hulton Archive/Getty Images hide caption".
    // Inside a real caption wrapper the label can also sit mid-sentence, so the
    // whole phrase goes there; elsewhere only a leading/trailing label is chrome.
    if (NPR_CAPTION_CHROME_TEST.test(textNode.data)) {
      const caption = textNode.parentElement?.closest(
        "figcaption, [class*='caption'], [class*='credit']"
      );
      textNode.data = caption
        ? textNode.data.replace(NPR_CAPTION_CHROME, " ").replace(/\s+/g, " ").trim()
        : stripCaptionChrome(textNode.data);
    }
  }

  // 2f. Issue #27 — BBC's trailing "More on this story" related-links module is
  // navigation chrome, not the article. Remove the heading with its list.
  for (const node of Array.from(
    doc.querySelectorAll("h1, h2, h3, h4, h5, h6, p, div, section, span, strong, a")
  )) {
    const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
    if (text.length > 40 || !MORE_ON_THIS_STORY.test(text)) continue;

    const list = node.closest("ul, ol");
    if (list && (list.textContent ?? "").trim().length <= 200) {
      list.remove();
      continue;
    }

    const next = node.nextElementSibling;
    node.remove();
    if (next && (next.tagName === "UL" || next.tagName === "OL")) next.remove();
  }

  for (const item of Array.from(doc.querySelectorAll("li"))) {
    if (!item.querySelector("img, picture") && stripTags(item.innerHTML).length === 0) {
      item.remove();
    }
  }

  // 2g. Issue #47 — NPR's Up First newsletter preamble. Only a block whose whole
  // text is the chrome is removed, so a paragraph that merely mentions the show
  // mid-story is left alone; the empty-shell sweep below tidies what remains.
  for (const node of Array.from(doc.querySelectorAll("p, li, div, section"))) {
    if (
      node.querySelector("p, div, section, article, ul, ol, h1, h2, h3, h4, h5, h6, img, figure")
    ) {
      continue;
    }
    const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
    if (text && text.length <= 600 && isNprUpFirstChrome(text)) node.remove();
  }

  // 2h. SMBC's RSS body is the comic plus a link to the bonus panel. The link
  // is publisher furniture, not the story, so the paragraph/anchor goes.
  for (const node of Array.from(doc.querySelectorAll("a, p, span, div, li, em, strong"))) {
    if (node.querySelector("img, picture")) continue;
    const text = (node.textContent ?? "").replace(/\s+/g, " ").trim();
    if (!text || text.length > 120) continue;
    if (COMIC_BONUS_PANEL_LINE.test(text)) node.remove();
  }

  // 2i. Issue fix — Colossal-style membership/donation asks. A short block that
  // is nothing but the ask is removed; a real paragraph loses only the ask
  // sentence(s), so the story keeps its reporting.
  stripMembershipPleasIn(doc, dom.window);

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

  // 3b. Issue fix — some publishers emit a photo credit twice: once at the end
  // of a caption paragraph, then again as the next standalone paragraph.
  dedupePhotoCreditsIn(doc);

  // 4. Empty shells left behind by the removals above.
  for (const node of Array.from(
    doc.body.querySelectorAll(
      "p, div, section, aside, figure, ul, ol, li, h1, h2, h3, h4, h5, h6, strong, em, b, i, a"
    )
  )) {
    if (!node.querySelector("img, picture") && stripTags(node.innerHTML).length === 0) {
      node.remove();
    }
  }

  return doc.body.innerHTML;
}

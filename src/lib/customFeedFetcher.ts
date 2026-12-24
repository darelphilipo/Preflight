import DOMPurifyFactory from "dompurify";
import { normalizeFeedUrl, normalizeRssProxyUrl, resolveRssProxyUrl } from "./customFeeds";
import { textByteLength } from "./format";
import type { CatalogArticle } from "./flightPacker";
import { DEFAULT_WPM } from "./readingSpeed";

/**
 * v2.3b — Client-side RSS 2.0 / Atom fetcher through the optional CORS proxy.
 *
 * No UI or packer wiring lives here yet: this module only turns a feed URL into
 * clean `CatalogArticle[]` records under the single `my-feeds` topic. The public
 * build leaves the proxy unset, so nothing here ever touches the network until
 * a self-hoster configures `VITE_RSS_PROXY_URL` (or the E2E seam) and explicitly
 * calls one of these functions.
 *
 * Safety rules:
 *  - XML is parsed with the browser's native `DOMParser` (no XML dependency).
 *  - Every article body is sanitized with `DOMPurify.sanitize()` before return;
 *    remote pictures/embeds are forbidden, because an offline pack cannot fetch
 *    cross-origin images and must never be downgraded to "partial" for them.
 *  - `imageUrls: []` and `heroImage: null` make that guarantee explicit.
 *  - A per-feed timeout, response-size cap and caller `AbortSignal` bound work;
 *    `fetchCustomFeeds()` isolates a failure to the feed that caused it.
 */

export const MY_FEEDS_TOPIC_ID = "my-feeds" as const;
export const MY_FEEDS_TOPIC_NAME = "My Feeds" as const;
export const MY_FEEDS_TOPIC: { id: typeof MY_FEEDS_TOPIC_ID; name: typeof MY_FEEDS_TOPIC_NAME } = {
  id: MY_FEEDS_TOPIC_ID,
  name: MY_FEEDS_TOPIC_NAME,
};

export const DEFAULT_FEED_TIMEOUT_MS = 15_000;
export const MAX_FEED_RESPONSE_BYTES = 1024 * 1024;
export const MAX_FEED_ARTICLES = 100;
export const FEED_EXCERPT_MAX_CHARS = 220;

export type CustomFeedErrorCode =
  | "unconfigured"
  | "invalid-url"
  | "network"
  | "timeout"
  | "aborted"
  | "http"
  | "too-large"
  | "invalid-xml";

export class CustomFeedFetchError extends Error {
  readonly code: CustomFeedErrorCode;
  readonly status?: number;

  constructor(code: CustomFeedErrorCode, message: string, status?: number) {
    super(message);
    this.name = "CustomFeedFetchError";
    this.code = code;
    this.status = status;
  }
}

export interface CustomFeedSource {
  id?: string;
  title?: string;
  url: string;
}

export interface CustomFeedParseOptions {
  feedUrl?: string;
  feedTitle?: string;
  sourceName?: string;
  feedId?: string;
  sourceId?: string;
  maxArticles?: number;
  now?: number;
}

export interface CustomFeedFetchOptions extends CustomFeedParseOptions {
  /** Explicit override; `null` disables even a build-time/env proxy URL. */
  proxyUrl?: string | null;
  timeoutMs?: number;
  maxResponseBytes?: number;
  signal?: AbortSignal;
  /** Test seam only; defaults to the platform `fetch`. */
  fetchImpl?: typeof fetch;
}

export interface CustomFeedFetchErrorInfo {
  code: CustomFeedErrorCode;
  message: string;
  status?: number;
}

export interface CustomFeedFetchResult {
  feed: CustomFeedSource;
  ok: boolean;
  articles: CatalogArticle[];
  error?: CustomFeedFetchErrorInfo;
}

export interface CustomFeedsFetchResult {
  topic: { id: typeof MY_FEEDS_TOPIC_ID; name: typeof MY_FEEDS_TOPIC_NAME };
  articles: CatalogArticle[];
  results: CustomFeedFetchResult[];
}

/* -------------------------------------------------------------------------- */
/*  Proxy request URL                                                         */
/* -------------------------------------------------------------------------- */

/** `${proxyUrl}/?url=${encodeURIComponent(feedUrl)}` without doubled slashes. */
export function buildRssProxyRequestUrl(proxyUrl: string, feedUrl: string): string {
  const base = String(proxyUrl ?? "").trim().replace(/\/+$/, "");
  return `${base}/?url=${encodeURIComponent(String(feedUrl ?? "").trim())}`;
}

export function isCustomFeedProxyConfigured(): boolean {
  return resolveRssProxyUrl() !== null;
}

/* -------------------------------------------------------------------------- */
/*  XML + HTML helpers                                                        */
/* -------------------------------------------------------------------------- */

function localNameOf(element: Element): string {
  return String(element.localName || element.nodeName || "").toLowerCase();
}

function childElements(parent: Element): Element[] {
  const out: Element[] = [];
  for (let index = 0; index < parent.childNodes.length; index += 1) {
    const node = parent.childNodes[index];
    if (node.nodeType === 1) out.push(node as Element);
  }
  return out;
}

function firstChildByNames(parent: Element, names: string[]): Element | null {
  const wanted = new Set(names.map((name) => name.toLowerCase()));
  for (const child of childElements(parent)) {
    if (wanted.has(localNameOf(child))) return child;
  }
  return null;
}

function descendantsByNames(root: Element | Document, names: string[]): Element[] {
  const wanted = new Set(names.map((name) => name.toLowerCase()));
  const all = root.getElementsByTagName("*");
  const out: Element[] = [];
  for (let index = 0; index < all.length; index += 1) {
    const element = all[index];
    if (wanted.has(localNameOf(element))) out.push(element);
  }
  return out;
}

function firstDescendantByNames(root: Element | Document, names: string[]): Element | null {
  return descendantsByNames(root, names)[0] ?? null;
}

function cleanText(value: string | null | undefined): string {
  return (value ?? "")
    .replace(/\u00a0/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function textOf(element: Element | null | undefined): string {
  return cleanText(element?.textContent ?? "");
}

function rawTextOf(element: Element | null | undefined): string {
  return element?.textContent ?? "";
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function serializeMarkupNode(node: Node): string {
  if (node.nodeType === 3) return escapeHtml(node.nodeValue ?? "");
  if (node.nodeType !== 1) return "";

  const element = node as Element;
  const tag = String(element.localName || element.nodeName || "").toLowerCase();
  if (!tag) return "";

  let attrs = "";
  const attributes = element.attributes;
  for (let index = 0; index < (attributes?.length ?? 0); index += 1) {
    const attr = attributes.item(index);
    if (attr) attrs += ` ${attr.name}="${escapeHtml(attr.value)}"`;
  }

  let children = "";
  for (let index = 0; index < node.childNodes.length; index += 1) {
    children += serializeMarkupNode(node.childNodes[index]);
  }
  return `<${tag}${attrs}>${children}</${tag}>`;
}

function innerMarkup(element: Element): string {
  const withInner = element as Element & { innerHTML?: string };
  if (typeof withInner.innerHTML === "string") return withInner.innerHTML;

  let out = "";
  for (let index = 0; index < element.childNodes.length; index += 1) {
    out += serializeMarkupNode(element.childNodes[index]);
  }
  return out;
}

function contentHtmlOf(element: Element | null): string {
  if (!element) return "";

  const type = (element.getAttribute("type") ?? "").toLowerCase();
  if (childElements(element).length > 0 || type.includes("xhtml")) {
    return innerMarkup(element);
  }
  return rawTextOf(element);
}

function getDomParser(): typeof DOMParser {
  const Ctor = (globalThis as { DOMParser?: typeof DOMParser }).DOMParser;
  if (typeof Ctor !== "function") throw new Error("DOMParser is unavailable in this environment.");
  return Ctor;
}

function isParserErrorDocument(doc: Document): boolean {
  const root = doc.documentElement;
  if (!root) return true;
  if (localNameOf(root) === "parsererror") return true;

  const all = doc.getElementsByTagName("*");
  for (let index = 0; index < all.length; index += 1) {
    if (localNameOf(all[index]) === "parsererror") return true;
  }
  return false;
}

interface ParsedFeedDocument {
  kind: "rss" | "atom";
  doc: Document;
  root: Element;
  channelTitle: string;
  items: Element[];
}

function parseFeedDocument(xml: string): ParsedFeedDocument | null {
  if (typeof xml !== "string" || !xml.trim()) return null;

  let doc: Document;
  try {
    const parser = new (getDomParser())();
    doc = parser.parseFromString(xml, "application/xml");
  } catch {
    return null;
  }

  if (!doc || !doc.documentElement || isParserErrorDocument(doc)) return null;

  const root = doc.documentElement;
  const rootName = localNameOf(root);

  if (rootName === "feed") {
    const title = textOf(firstChildByNames(root, ["title"]));
    return {
      kind: "atom",
      doc,
      root,
      channelTitle: title,
      items: descendantsByNames(root, ["entry"]),
    };
  }

  if (rootName === "rss" || rootName === "rdf") {
    const channel =
      firstChildByNames(root, ["channel"]) ?? firstDescendantByNames(root, ["channel"]);
    const title = textOf(
      (channel ? firstChildByNames(channel, ["title"]) : null) ??
        firstChildByNames(root, ["title"])
    );
    return {
      kind: "rss",
      doc,
      root,
      channelTitle: title,
      items: descendantsByNames(root, ["item"]),
    };
  }

  return null;
}

/* -------------------------------------------------------------------------- */
/*  Sanitizer (DOMPurify)                                                     */
/* -------------------------------------------------------------------------- */

type Purifier = {
  sanitize(dirty: string, config?: Record<string, unknown>): string;
};

const SANITIZE_OPTIONS: Record<string, unknown> = {
  // Custom feeds are text-first: remote pictures, video/audio, forms and SVG
  // can never become an offline image fetch or an executable surface.
  FORBID_TAGS: [
    "script",
    "style",
    "iframe",
    "frame",
    "frameset",
    "object",
    "embed",
    "applet",
    "form",
    "input",
    "button",
    "textarea",
    "select",
    "option",
    "link",
    "meta",
    "base",
    "img",
    "picture",
    "source",
    "track",
    "video",
    "audio",
    "svg",
    "math",
    "canvas",
    "dialog",
  ],
  FORBID_ATTR: ["style", "srcset", "sizes", "srcdoc", "formaction", "xlink:href"],
  ALLOW_DATA_ATTR: false,
};

let cachedPurifierWindow: unknown = null;
let cachedPurifier: Purifier | null = null;

function resolvePurifier(): Purifier {
  const imported = DOMPurifyFactory as unknown as Purifier &
    ((win: Window) => Purifier);

  if (typeof imported.sanitize === "function") return imported;

  const win = typeof window !== "undefined" ? window : undefined;
  if (win && typeof imported === "function") {
    if (cachedPurifier && cachedPurifierWindow === win) return cachedPurifier;

    const instance = imported(win);
    if (instance && typeof instance.sanitize === "function") {
      cachedPurifierWindow = win;
      cachedPurifier = instance;
      return instance;
    }
  }

  throw new Error("DOMPurify is unavailable in this environment.");
}

function sanitizeFeedHtml(rawHtml: string): string {
  if (typeof rawHtml !== "string" || !rawHtml.trim()) return "";
  return resolvePurifier().sanitize(rawHtml, SANITIZE_OPTIONS);
}

function plainTextFromHtml(html: string): string {
  if (!html) return "";
  try {
    const parser = new (getDomParser())();
    const doc = parser.parseFromString(`<!doctype html><html><body>${html}</body></html>`, "text/html");
    return cleanText(doc.body?.textContent ?? "");
  } catch {
    return cleanText(html.replace(/<[^>]*>/g, " "));
  }
}

function clampText(text: string, maxChars: number): string {
  const clean = cleanText(text);
  if (!clean || clean.length <= maxChars) return clean;

  const cut = clean.slice(0, maxChars);
  const lastSpace = cut.lastIndexOf(" ");
  const base = (
    lastSpace > Math.floor(maxChars * 0.6) ? cut.slice(0, lastSpace) : cut
  ).replace(/[.,;:!?…\s]+$/g, "");
  return `${base}…`;
}

/* -------------------------------------------------------------------------- */
/*  Article mapping                                                           */
/* -------------------------------------------------------------------------- */

function hashText(input: string): string {
  let hashA = 0x811c9dc5;
  let hashB = 0x9e3779b9;

  for (let index = 0; index < input.length; index += 1) {
    const code = input.charCodeAt(index);
    hashA ^= code;
    hashA = Math.imul(hashA, 0x01000193);
    hashB = Math.imul(hashB ^ code, 0x85ebca6b);
    hashB ^= hashB >>> 13;
  }

  return (
    (hashA >>> 0).toString(16).padStart(8, "0") +
    (hashB >>> 0).toString(16).padStart(8, "0")
  ).slice(0, 12);
}

function slugify(value: string): string {
  const slug = cleanText(value)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "custom-feed";
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname || "";
  } catch {
    return "";
  }
}

function normalizeArticleUrl(raw: string | null | undefined, baseUrl?: string): string | null {
  const value = cleanText(raw);
  if (!value) return null;

  try {
    const parsed = new URL(value, baseUrl || undefined);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return null;
  }
}

function publishedAtOf(raw: string, nowMs: number): string {
  const value = cleanText(raw);
  if (value) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return new Date(Number.isFinite(nowMs) ? nowMs : Date.now()).toISOString();
}

function rssLinkOf(item: Element, baseUrl: string): string | null {
  const linkText = textOf(firstChildByNames(item, ["link"]));
  const fromText = normalizeArticleUrl(linkText, baseUrl);
  if (fromText) return fromText;

  const atomLink = firstChildByNames(item, ["link"]);
  const href = atomLink?.getAttribute("href");
  const fromHref = normalizeArticleUrl(href, baseUrl);
  if (fromHref) return fromHref;

  const guid = firstChildByNames(item, ["guid", "id"]);
  if (guid) {
    const permalinkAttr = (guid.getAttribute("ispermalink") ?? "").toLowerCase();
    if (permalinkAttr !== "false") {
      const fromGuid = normalizeArticleUrl(textOf(guid), baseUrl);
      if (fromGuid) return fromGuid;
    }
  }

  return null;
}

function atomLinkOf(entry: Element, baseUrl: string): string | null {
  let fallback = "";

  for (const link of childElements(entry)) {
    if (localNameOf(link) !== "link") continue;
    const href = normalizeArticleUrl(link.getAttribute("href"), baseUrl);
    if (!href) continue;

    const rel = (link.getAttribute("rel") ?? "alternate").toLowerCase();
    if (rel === "alternate") return href;
    if (!fallback) fallback = href;
  }

  if (fallback) return fallback;

  const id = normalizeArticleUrl(textOf(firstChildByNames(entry, ["id"])), baseUrl);
  return id;
}

interface FeedContext {
  feedUrl: string;
  sourceId: string;
  sourceName: string;
  nowMs: number;
  maxArticles: number;
}

const BLOCK_TAG_RE =
  /<(?:p|div|h[1-6]|ul|ol|li|blockquote|pre|figure|figcaption|table|section|article|aside|header|footer|hr|dl|dt|dd)\b/i;
const TAG_RE = /<\/?[a-z][^>]*>/i;

function bodyHtmlOf(sanitizedHtml: string): string {
  const value = sanitizedHtml.trim();
  if (!value) return "";
  if (BLOCK_TAG_RE.test(value)) return value;
  if (!TAG_RE.test(value)) {
    const paragraphs = value
      .split(/\n\s*\n+/)
      .map((part) => part.replace(/\s*\n\s*/g, " ").trim())
      .filter(Boolean);
    if (paragraphs.length === 1) return `<p>${paragraphs[0]}</p>`;
    if (paragraphs.length > 1) {
      return paragraphs.map((part) => `<p>${part}</p>`).join("");
    }
  }
  return `<p>${value}</p>`;
}

function buildCatalogArticle(
  values: {
    title: string;
    url: string;
    guid: string;
    rawContent: string;
    rawSummary: string;
    rawByline: string;
    rawPublishedAt: string;
  },
  context: FeedContext
): CatalogArticle {
  const title = cleanText(values.title) || "Untitled";
  const sanitizedBody = sanitizeFeedHtml(values.rawContent);
  const sanitizedSummary = sanitizeFeedHtml(values.rawSummary);
  const summaryText = plainTextFromHtml(sanitizedSummary);

  let html = bodyHtmlOf(sanitizedBody);
  if (!html.trim()) {
    const fallbackText = clampText(summaryText || title, FEED_EXCERPT_MAX_CHARS);
    html = `<p>${escapeHtml(fallbackText)}</p>`;
  }

  const bodyText = plainTextFromHtml(html);
  const wordCount = bodyText ? bodyText.split(/\s+/).filter(Boolean).length : 0;
  const readMinutes = Math.max(1, Math.round(wordCount / DEFAULT_WPM));
  const excerpt = clampText(summaryText || bodyText, FEED_EXCERPT_MAX_CHARS);
  const byline = cleanText(values.rawByline);
  const seed = `${context.feedUrl}\n${values.guid || values.url}`;

  return {
    id: hashText(seed),
    topicId: MY_FEEDS_TOPIC_ID,
    sourceId: context.sourceId,
    sourceName: context.sourceName,
    title,
    ...(byline ? { byline } : {}),
    publishedAt: publishedAtOf(values.rawPublishedAt, context.nowMs),
    url: values.url,
    excerpt,
    html,
    // Custom feeds are never image-verified offline: keep both fields explicit
    // so a packer never fetches blocked cross-origin pictures or flags partial.
    heroImage: null,
    imageUrls: [],
    wordCount,
    readMinutes,
    estimatedBytes: textByteLength(html),
  };
}

function articleFromRssItem(item: Element, context: FeedContext): CatalogArticle | null {
  const url = rssLinkOf(item, context.feedUrl);
  if (!url) return null;

  const title = textOf(firstChildByNames(item, ["title"]));
  const guid = textOf(firstChildByNames(item, ["guid", "id"]));
  const rawContent =
    contentHtmlOf(firstChildByNames(item, ["encoded", "content"])) ||
    contentHtmlOf(firstChildByNames(item, ["description", "summary"]));
  const rawSummary = contentHtmlOf(
    firstChildByNames(item, ["description", "summary", "subtitle"])
  );
  const rawByline = textOf(
    firstChildByNames(item, ["creator", "author", "managingeditor"])
  );
  const dateElement =
    firstChildByNames(item, ["pubdate", "published", "date", "updated"]) ??
    firstDescendantByNames(item, ["pubdate", "published", "date", "updated"]);
  const rawPublishedAt = textOf(dateElement);

  return buildCatalogArticle(
    {
      title,
      url,
      guid,
      rawContent,
      rawSummary,
      rawByline,
      rawPublishedAt,
    },
    context
  );
}

function atomBylineOf(entry: Element): string {
  const author = firstChildByNames(entry, ["author", "contributor"]);
  if (!author) return "";
  const name = textOf(firstChildByNames(author, ["name"]));
  return name || textOf(author);
}

function articleFromAtomEntry(entry: Element, context: FeedContext): CatalogArticle | null {
  const url = atomLinkOf(entry, context.feedUrl);
  if (!url) return null;

  const title = textOf(firstChildByNames(entry, ["title"]));
  const guid = textOf(firstChildByNames(entry, ["id"]));
  const rawContent =
    contentHtmlOf(firstChildByNames(entry, ["content"])) ||
    contentHtmlOf(firstChildByNames(entry, ["summary"]));
  const rawSummary = contentHtmlOf(firstChildByNames(entry, ["summary", "subtitle"]));
  const rawByline = atomBylineOf(entry);
  const dateElement =
    firstChildByNames(entry, ["published", "updated", "issued", "date"]) ??
    firstDescendantByNames(entry, ["published", "updated", "issued", "date"]);
  const rawPublishedAt = textOf(dateElement);

  return buildCatalogArticle(
    {
      title,
      url,
      guid,
      rawContent,
      rawSummary,
      rawByline,
      rawPublishedAt,
    },
    context
  );
}

function articlesFromParsedFeed(
  parsed: ParsedFeedDocument,
  options: CustomFeedParseOptions
): CatalogArticle[] {
  const feedUrl = cleanText(options.feedUrl);
  const providedTitle = cleanText(options.feedTitle) || cleanText(options.sourceName);
  const sourceName =
    providedTitle || parsed.channelTitle || hostnameOf(feedUrl) || "Custom Feed";
  const sourceId = slugify(
    cleanText(options.sourceId) ||
      cleanText(options.feedId) ||
      sourceName ||
      hostnameOf(feedUrl)
  );
  const requestedMax = Number(options.maxArticles);
  const maxArticles =
    Number.isFinite(requestedMax) && requestedMax >= 0
      ? Math.min(MAX_FEED_ARTICLES, Math.floor(requestedMax))
      : MAX_FEED_ARTICLES;
  const nowMs = typeof options.now === "number" && Number.isFinite(options.now)
    ? options.now
    : Date.now();

  const context: FeedContext = {
    feedUrl,
    sourceId,
    sourceName,
    nowMs,
    maxArticles,
  };

  const articles: CatalogArticle[] = [];
  const seenIds = new Set<string>();
  const makeArticle = parsed.kind === "atom" ? articleFromAtomEntry : articleFromRssItem;

  for (const item of parsed.items) {
    if (articles.length >= maxArticles) break;

    const article = makeArticle(item, context);
    if (!article || seenIds.has(article.id)) continue;

    seenIds.add(article.id);
    articles.push(article);
  }

  return articles;
}

/**
 * Parse an RSS 2.0 or Atom XML document into sanitized catalog stories.
 *
 * Pure and defensive: malformed XML, a parser error, or a non-feed document
 * returns `[]` instead of throwing. Accepts a feed URL string or a full options
 * object for the feed's display name / stable source id.
 */
export function parseFeedXml(
  xml: string,
  options: string | CustomFeedParseOptions = {}
): CatalogArticle[] {
  const parsed = parseFeedDocument(xml);
  if (!parsed) return [];

  const normalized: CustomFeedParseOptions =
    typeof options === "string" ? { feedUrl: options } : options ?? {};

  return articlesFromParsedFeed(parsed, normalized);
}

/* -------------------------------------------------------------------------- */
/*  Network fetching (proxy, timeout, size cap, AbortSignal)                  */
/* -------------------------------------------------------------------------- */

function normalizeSource(feed: string | CustomFeedSource): CustomFeedSource {
  if (typeof feed === "string") return { url: feed };
  if (!feed || typeof feed !== "object") return { url: "" };

  return {
    ...(typeof feed.id === "string" && feed.id.trim() ? { id: feed.id.trim() } : {}),
    ...(typeof feed.title === "string" && feed.title.trim()
      ? { title: feed.title.trim() }
      : {}),
    url: typeof feed.url === "string" ? feed.url.trim() : "",
  };
}

function resolveProxyUrl(options: CustomFeedFetchOptions): string | null {
  if (options.proxyUrl === null) return null;
  if (options.proxyUrl !== undefined) return normalizeRssProxyUrl(options.proxyUrl);
  return resolveRssProxyUrl();
}

function positiveNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : fallback;
}

async function readResponseTextWithLimit(
  response: Response,
  maxBytes: number
): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new CustomFeedFetchError(
      "too-large",
      `Feed response exceeds the ${maxBytes}-byte limit.`
    );
  }

  const body = response.body;
  if (body && typeof body.getReader === "function") {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;

        total += value.byteLength;
        if (total > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // The limit is already decided; cancelling is best-effort.
          }
          throw new CustomFeedFetchError(
            "too-large",
            `Feed response exceeds the ${maxBytes}-byte limit.`
          );
        }
        chunks.push(value);
      }
    } finally {
      try {
        reader.releaseLock?.();
      } catch {
        // Ignore a lock already released by a cancel.
      }
    }

    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder("utf-8").decode(merged);
  }

  const text = await response.text();
  if (textByteLength(text) > maxBytes) {
    throw new CustomFeedFetchError(
      "too-large",
      `Feed response exceeds the ${maxBytes}-byte limit.`
    );
  }
  return text;
}

async function fetchFeedXml(
  requestUrl: string,
  options: CustomFeedFetchOptions
): Promise<string> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new CustomFeedFetchError("network", "No fetch implementation is available.");
  }

  const externalSignal = options.signal;
  if (externalSignal?.aborted) {
    throw new CustomFeedFetchError("aborted", "Feed request was cancelled.");
  }

  const timeoutMs = positiveNumber(options.timeoutMs, DEFAULT_FEED_TIMEOUT_MS);
  const maxBytes = positiveNumber(options.maxResponseBytes, MAX_FEED_RESPONSE_BYTES);

  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetchImpl(requestUrl, {
      method: "GET",
      signal: controller.signal,
      cache: "no-store",
      headers: {
        Accept:
          "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8",
      },
    });

    if (!response.ok) {
      throw new CustomFeedFetchError(
        "http",
        `Feed proxy returned HTTP ${response.status}.`,
        response.status
      );
    }

    return await readResponseTextWithLimit(response, maxBytes);
  } catch (error) {
    if (error instanceof CustomFeedFetchError) throw error;
    if (externalSignal?.aborted) {
      throw new CustomFeedFetchError("aborted", "Feed request was cancelled.");
    }
    if (timedOut) {
      throw new CustomFeedFetchError(
        "timeout",
        `Feed request timed out after ${timeoutMs} ms.`
      );
    }
    throw new CustomFeedFetchError("network", "Could not reach the feed proxy.");
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener("abort", onExternalAbort);
  }
}

/**
 * Fetch one custom feed through the configured proxy and return its sanitized
 * `CatalogArticle[]`. Throws a `CustomFeedFetchError` with a stable `code`;
 * use `fetchCustomFeedResult()` / `fetchCustomFeeds()` to keep a bad feed from
 * interrupting the others.
 */
export async function fetchCustomFeed(
  feed: string | CustomFeedSource,
  options: CustomFeedFetchOptions = {}
): Promise<CatalogArticle[]> {
  const source = normalizeSource(feed);
  const feedUrl = normalizeFeedUrl(source.url);
  if (!feedUrl) {
    throw new CustomFeedFetchError(
      "invalid-url",
      "Custom feed URL must be a valid http(s) URL."
    );
  }

  const proxyUrl = resolveProxyUrl(options);
  if (!proxyUrl) {
    throw new CustomFeedFetchError(
      "unconfigured",
      "No custom-feed RSS proxy is configured."
    );
  }

  const requestUrl = buildRssProxyRequestUrl(proxyUrl, feedUrl);
  const xml = await fetchFeedXml(requestUrl, options);
  const parsed = parseFeedDocument(xml);
  if (!parsed) {
    throw new CustomFeedFetchError(
      "invalid-xml",
      "Feed response was not valid RSS or Atom XML."
    );
  }

  return articlesFromParsedFeed(parsed, {
    ...options,
    feedUrl,
    sourceId: source.id ?? options.sourceId,
    sourceName: source.title ?? options.sourceName ?? options.feedTitle,
  });
}

function errorInfoOf(error: unknown): CustomFeedFetchErrorInfo {
  if (error instanceof CustomFeedFetchError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.status !== undefined ? { status: error.status } : {}),
    };
  }
  return {
    code: "network",
    message: error instanceof Error ? error.message : "Custom feed fetch failed.",
  };
}

/** Fetch one feed without throwing; failures ride the result object. */
export async function fetchCustomFeedResult(
  feed: string | CustomFeedSource,
  options: CustomFeedFetchOptions = {}
): Promise<CustomFeedFetchResult> {
  const source = normalizeSource(feed);
  try {
    const articles = await fetchCustomFeed(source, options);
    return { feed: source, ok: true, articles };
  } catch (error) {
    return {
      feed: source,
      ok: false,
      articles: [],
      error: errorInfoOf(error),
    };
  }
}

/**
 * Fetch every enabled custom feed and merge the successes under the one
 * `my-feeds` topic (`{ id: "my-feeds", name: "My Feeds" }`). A broken, timed-out
 * or malformed feed becomes an `ok: false` result while the others still land.
 * With no proxy configured this makes zero network calls and reports
 * `unconfigured` per feed.
 */
export async function fetchCustomFeeds(
  feeds: readonly (string | CustomFeedSource)[],
  options: CustomFeedFetchOptions = {}
): Promise<CustomFeedsFetchResult> {
  const list = Array.isArray(feeds) ? feeds : [];
  const results = await Promise.all(
    list.map((feed) => fetchCustomFeedResult(feed, options))
  );
  const articles = results
    .flatMap((result) => result.articles)
    .sort((a, b) => {
      const delta = (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0);
      return delta !== 0 ? delta : a.id.localeCompare(b.id);
    });

  return {
    topic: MY_FEEDS_TOPIC,
    articles,
    results,
  };
}

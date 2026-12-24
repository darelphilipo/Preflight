import { useSyncExternalStore } from "react";

/**
 * v2.3a — Custom feed registry, RSS proxy policy and OPML 2.0 parser/exporter
 * (pure logic, zero UI).
 *
 * A traveller's own feeds live under one namespaced `localStorage` key
 * (`preflight:customFeeds`, wiped automatically by `resetAllLocalData()`'s
 * `preflight:` prefix sweep) as a small validated JSON array capped at 25
 * entries. Only `http:` / `https:` feed URLs are accepted, duplicate URLs are
 * rejected, and every read/write degrades silently when storage is blocked or
 * corrupt. Nothing here touches the network: the optional RSS proxy URL is
 * resolved with the same HTTPS-only policy as `supportUrl`, so the public
 * build stays completely inert while unset.
 */

export interface CustomFeed {
  id: string;
  title: string;
  url: string;
  folder?: string;
  addedAt: number;
  enabled: boolean;
}

export interface CustomFeedInput {
  id?: string;
  title?: string;
  url: string;
  folder?: string;
  addedAt?: number;
  enabled?: boolean;
}

export interface CustomFeedPatch {
  title?: string;
  url?: string;
  folder?: string | null;
  enabled?: boolean;
}

export interface CustomFeedStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

/** The minimal feed shape OPML import/export reads and writes. */
export interface OpmlFeed {
  title: string;
  url: string;
  folder?: string;
}

export const CUSTOM_FEEDS_STORAGE_KEY = "preflight:customFeeds";
export const MAX_CUSTOM_FEEDS = 25;
export const OPML_FOLDER_SEPARATOR = " / ";

interface StoredRead {
  available: boolean;
  raw: string | null;
}

const EMPTY_FEEDS: CustomFeed[] = Object.freeze([]) as unknown as CustomFeed[];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cleanText(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.normalize("NFC").replace(/\s+/g, " ").trim();
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname || url;
  } catch {
    return url;
  }
}

/**
 * Only plain `http:` / `https:` feed URLs are allowed. The URL is normalized
 * and its fragment dropped so the registry's dedupe key stays stable.
 */
export function normalizeFeedUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;

  const trimmed = raw.trim();
  if (!trimmed) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (!parsed.hostname) return null;
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * RSS proxy policy, mirroring `supportUrl`: only a real `https://` URL counts.
 * An `http://` downgrade, `javascript:` payload, empty string or typo returns
 * `null` so the public build never makes a surprising cross-origin request.
 */
export function normalizeRssProxyUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;

  const trimmed = raw.trim();
  if (!trimmed) return null;

  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/** Resolve the optional proxy URL from the E2E seam or `VITE_RSS_PROXY_URL`. */
export function resolveRssProxyUrl(): string | null {
  const runtime = (globalThis as Record<string, unknown>).__PREFLIGHT_RSS_PROXY_URL__;
  const raw =
    typeof runtime === "string" && runtime.trim()
      ? runtime
      : (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env
          ?.VITE_RSS_PROXY_URL;

  return normalizeRssProxyUrl(raw);
}

function generateFeedId(existingIds: Set<string>): string {
  const cryptoObj = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const candidate = `feed-${cryptoObj.randomUUID()}`;
      if (!existingIds.has(candidate)) return candidate;
    }
  }

  const base = `feed-${Date.now().toString(36)}`;
  let suffix = 1;
  while (existingIds.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

function sanitizeStoredFeed(value: unknown): CustomFeed | null {
  if (!isRecord(value)) return null;

  const id = cleanText(value.id);
  if (!id) return null;

  const url = normalizeFeedUrl(value.url);
  if (!url) return null;

  const title = cleanText(value.title) || hostnameOf(url);
  const folder = cleanText(value.folder);
  const addedAt =
    typeof value.addedAt === "number" && Number.isFinite(value.addedAt) && value.addedAt >= 0
      ? Math.floor(value.addedAt)
      : Date.now();
  const enabled = value.enabled !== false;

  // Keep the public shape in field order with `folder` right after `url`.
  return folder
    ? { id, title, url, folder, addedAt, enabled }
    : { id, title, url, addedAt, enabled };
}

function parseFeeds(raw: string | null): CustomFeed[] {
  if (typeof raw !== "string" || raw.trim() === "") return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }

  if (!Array.isArray(parsed)) return [];

  const feeds: CustomFeed[] = [];
  const seenUrls = new Set<string>();
  const seenIds = new Set<string>();

  for (const item of parsed) {
    if (feeds.length >= MAX_CUSTOM_FEEDS) break;

    const feed = sanitizeStoredFeed(item);
    if (!feed || seenUrls.has(feed.url) || seenIds.has(feed.id)) continue;

    seenUrls.add(feed.url);
    seenIds.add(feed.id);
    feeds.push(feed);
  }

  return feeds;
}

function resolveStorage(): CustomFeedStorage | null {
  try {
    const globalCandidate = (globalThis as { localStorage?: CustomFeedStorage }).localStorage;
    if (globalCandidate) return globalCandidate;
    if (typeof window !== "undefined") return window.localStorage;
  } catch {
    // Accessing localStorage itself can throw in locked-down browsers.
  }

  return null;
}

function readRaw(storage: CustomFeedStorage | null = resolveStorage()): StoredRead {
  if (!storage) return { available: false, raw: null };

  try {
    const raw = storage.getItem(CUSTOM_FEEDS_STORAGE_KEY);
    return { available: true, raw: typeof raw === "string" ? raw : null };
  } catch {
    return { available: false, raw: null };
  }
}

function persistFeeds(feeds: CustomFeed[]): boolean {
  const storage = resolveStorage();
  if (!storage) return false;

  try {
    if (feeds.length === 0) {
      if (typeof storage.removeItem === "function") {
        storage.removeItem(CUSTOM_FEEDS_STORAGE_KEY);
      } else {
        storage.setItem(CUSTOM_FEEDS_STORAGE_KEY, "[]");
      }
    } else {
      storage.setItem(CUSTOM_FEEDS_STORAGE_KEY, JSON.stringify(feeds));
    }
    return true;
  } catch {
    return false;
  }
}

/* -------------------------------------------------------------------------- */
/*  Subscriptions + stable snapshot for `useSyncExternalStore`                */
/* -------------------------------------------------------------------------- */

const feedListeners = new Set<() => void>();

/**
 * Follow custom-feed writes without a reload; returns the unsubscribe
 * function. A throwing listener is isolated so one broken screen cannot block
 * the others.
 */
export function subscribeCustomFeeds(listener: () => void): () => void {
  feedListeners.add(listener);
  return () => {
    feedListeners.delete(listener);
  };
}

let cachedKey: string | null = null;
let cachedSnapshot: CustomFeed[] = EMPTY_FEEDS;

function snapshotKey(read: StoredRead): string {
  return read.available ? `raw:${read.raw ?? ""}` : "unavailable";
}

function getFeedsSnapshot(): CustomFeed[] {
  const read = readRaw();
  const key = snapshotKey(read);

  if (key === cachedKey) return cachedSnapshot;

  const parsed = parseFeeds(read.available ? read.raw : null);
  const next = Object.freeze(
    parsed.map((feed) => Object.freeze({ ...feed }))
  ) as unknown as CustomFeed[];

  cachedKey = key;
  cachedSnapshot = next;
  return next;
}

function getServerFeedsSnapshot(): CustomFeed[] {
  return EMPTY_FEEDS;
}

function notifyFeedsChange(): void {
  // Invalidate first so any listener's `getSnapshot()` reads the new value.
  cachedKey = null;
  cachedSnapshot = EMPTY_FEEDS;

  for (const listener of [...feedListeners]) {
    try {
      listener();
    } catch {
      // A broken subscriber must never turn a successful write into a throw.
    }
  }
}

/* -------------------------------------------------------------------------- */
/*  Public registry CRUD                                                      */
/* -------------------------------------------------------------------------- */

/** A fresh copy of every stored custom feed (sanitized and capped at 25). */
export function readCustomFeeds(): CustomFeed[] {
  const read = readRaw();
  return parseFeeds(read.available ? read.raw : null);
}

/**
 * Add one custom feed. Returns the stored entry, or `null` when the URL is not
 * `http(s)://`, the URL is already registered, the 25-feed cap is reached, or
 * storage refuses the write.
 */
export function addCustomFeed(input: CustomFeedInput): CustomFeed | null {
  if (!isRecord(input)) return null;

  const url = normalizeFeedUrl(input.url);
  if (!url) return null;

  const feeds = readCustomFeeds();
  if (feeds.length >= MAX_CUSTOM_FEEDS) return null;
  if (feeds.some((feed) => feed.url === url)) return null;

  const ids = new Set(feeds.map((feed) => feed.id));
  const requestedId = cleanText(input.id);
  const id = requestedId && !ids.has(requestedId) ? requestedId : generateFeedId(ids);
  const title = cleanText(input.title) || hostnameOf(url);
  const folder = cleanText(input.folder);
  const addedAt =
    typeof input.addedAt === "number" && Number.isFinite(input.addedAt) && input.addedAt >= 0
      ? Math.floor(input.addedAt)
      : Date.now();
  const enabled = input.enabled !== false;

  const feed: CustomFeed = folder
    ? { id, title, url, folder, addedAt, enabled }
    : { id, title, url, addedAt, enabled };

  feeds.push(feed);
  if (!persistFeeds(feeds)) return null;

  notifyFeedsChange();
  return { ...feed };
}

/**
 * Update one custom feed's title, URL, folder or enabled flag. Returns the
 * updated entry, or `null` when the id is missing, the patch is invalid, the
 * new URL collides with another feed, or storage refuses the write.
 */
export function updateCustomFeed(id: string, patch: CustomFeedPatch): CustomFeed | null {
  const cleanId = cleanText(id);
  if (!cleanId || !isRecord(patch)) return null;

  const feeds = readCustomFeeds();
  const index = feeds.findIndex((feed) => feed.id === cleanId);
  if (index === -1) return null;

  const current = feeds[index];
  let title = current.title;
  let url = current.url;
  let folder = current.folder;
  let enabled = current.enabled;

  if (patch.title !== undefined) {
    const nextTitle = cleanText(patch.title);
    if (!nextTitle) return null;
    title = nextTitle;
  }

  if (patch.url !== undefined) {
    const nextUrl = normalizeFeedUrl(patch.url);
    if (!nextUrl) return null;
    if (feeds.some((feed, feedIndex) => feedIndex !== index && feed.url === nextUrl)) {
      return null;
    }
    url = nextUrl;
  }

  if (patch.folder !== undefined) {
    const nextFolder = patch.folder === null ? "" : cleanText(patch.folder);
    folder = nextFolder || undefined;
  }

  if (patch.enabled !== undefined) {
    if (typeof patch.enabled !== "boolean") return null;
    enabled = patch.enabled;
  }

  const updated: CustomFeed = folder
    ? { id: current.id, title, url, folder, addedAt: current.addedAt, enabled }
    : { id: current.id, title, url, addedAt: current.addedAt, enabled };

  feeds[index] = updated;
  if (!persistFeeds(feeds)) return null;

  notifyFeedsChange();
  return { ...updated };
}

/** Remove one custom feed; returns `true` only when it was present and persisted. */
export function removeCustomFeed(id: string): boolean {
  const cleanId = cleanText(id);
  if (!cleanId) return false;

  const feeds = readCustomFeeds();
  const next = feeds.filter((feed) => feed.id !== cleanId);
  if (next.length === feeds.length) return false;

  if (!persistFeeds(next)) return false;
  notifyFeedsChange();
  return true;
}

/** Enable or disable one custom feed; a no-op change returns `false`. */
export function setCustomFeedEnabled(id: string, enabled: boolean): boolean {
  if (typeof enabled !== "boolean") return false;

  const cleanId = cleanText(id);
  if (!cleanId) return false;

  const feeds = readCustomFeeds();
  const index = feeds.findIndex((feed) => feed.id === cleanId);
  if (index === -1 || feeds[index].enabled === enabled) return false;

  feeds[index] = { ...feeds[index], enabled };
  if (!persistFeeds(feeds)) return false;

  notifyFeedsChange();
  return true;
}

/** Remove every custom feed (retires the storage key). */
export function clearCustomFeeds(): boolean {
  const feeds = readCustomFeeds();
  if (feeds.length === 0) return false;

  const read = readRaw();
  if (!read.available) return false;
  if (!persistFeeds([])) return false;

  notifyFeedsChange();
  return true;
}

/** React hook: the current custom feeds, stable between storage changes. */
export function useCustomFeeds(): CustomFeed[] {
  return useSyncExternalStore(
    subscribeCustomFeeds,
    getFeedsSnapshot,
    getServerFeedsSnapshot,
  );
}

/* -------------------------------------------------------------------------- */
/*  Pure OPML 2.0 parser & exporter                                           */
/* -------------------------------------------------------------------------- */

const XML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decodeXmlEntities(value: string): string {
  if (!value.includes("&")) return value;

  return value.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith("#")) {
      const isHex = entity[1] === "x" || entity[1] === "X";
      const code = Number.parseInt(isHex ? entity.slice(2) : entity.slice(1), isHex ? 16 : 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return match;
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }

    return XML_ENTITIES[entity] ?? match;
  });
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Find the closing `>` of a tag while ignoring `>` inside quoted attributes. */
function findTagEnd(xml: string, start: number): number {
  let quote: string | null = null;

  for (let index = start; index < xml.length; index += 1) {
    const char = xml[index];
    if (quote) {
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === ">") {
      return index;
    }
  }

  return -1;
}

function parseAttributes(source: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const pattern =
    /([A-Za-z_:][A-Za-z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;

  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    const name = match[1].toLowerCase();
    const rawValue = match[2] ?? match[3] ?? match[4] ?? "";
    if (!attrs.has(name)) attrs.set(name, decodeXmlEntities(rawValue));
  }

  return attrs;
}

/**
 * Pure OPML 2.0 parser. Nested `<outline>` folders are flattened into a
 * `folder` path joined by `" / "`, only `http(s)://` `xmlUrl`s are kept, and
 * malformed/truncated XML never throws — it simply yields the feeds parsed so
 * far (or an empty array).
 */
export function parseOpml(xml: string): OpmlFeed[] {
  if (typeof xml !== "string" || !xml.trim()) return [];

  const feeds: OpmlFeed[] = [];
  const stack: Array<{ label: string }> = [];

  try {
    let cursor = 0;

    while (cursor < xml.length) {
      const open = xml.indexOf("<", cursor);
      if (open === -1) break;

      if (xml.startsWith("<!--", open)) {
        const close = xml.indexOf("-->", open + 4);
        if (close === -1) break;
        cursor = close + 3;
        continue;
      }

      if (xml.startsWith("<![CDATA[", open)) {
        const close = xml.indexOf("]]>", open + 9);
        if (close === -1) break;
        cursor = close + 3;
        continue;
      }

      const end = findTagEnd(xml, open + 1);
      if (end === -1) break;

      let tag = xml.slice(open + 1, end).trim();
      cursor = end + 1;

      if (!tag || tag.startsWith("?") || tag.startsWith("!")) continue;

      if (tag.startsWith("/")) {
        const isOutline = /^\/\s*outline\b/i.test(tag);
        if (isOutline && stack.length > 0) stack.pop();
        continue;
      }

      const nameMatch = /^([A-Za-z_:][A-Za-z0-9_.:-]*)/.exec(tag);
      if (!nameMatch || nameMatch[1].toLowerCase() !== "outline") continue;

      tag = tag.slice(nameMatch[0].length).trim();
      const selfClosing = tag.endsWith("/");
      if (selfClosing) tag = tag.slice(0, -1).trim();

      const attrs = parseAttributes(tag);
      const xmlUrl = attrs.get("xmlurl");

      if (xmlUrl !== undefined) {
        const url = normalizeFeedUrl(xmlUrl);
        if (url) {
          const title =
            cleanText(attrs.get("title")) ||
            cleanText(attrs.get("text")) ||
            hostnameOf(url);
          const folder =
            stack
              .map((entry) => entry.label)
              .filter((label) => label.length > 0)
              .join(OPML_FOLDER_SEPARATOR) || undefined;

          feeds.push(folder ? { title, url, folder } : { title, url });
        }

        if (!selfClosing) stack.push({ label: "" });
        continue;
      }

      const label = cleanText(attrs.get("text")) || cleanText(attrs.get("title"));
      if (!selfClosing) stack.push({ label });
    }
  } catch {
    // Malformed XML must never throw into an import path.
    return feeds;
  }

  return feeds;
}

interface FolderNode {
  name: string;
  feeds: OpmlFeed[];
  children: Map<string, FolderNode>;
}

function nodeFor(root: FolderNode, name: string): FolderNode {
  let child = root.children.get(name);
  if (!child) {
    child = { name, feeds: [], children: new Map() };
    root.children.set(name, child);
  }
  return child;
}

function renderOutlineLines(node: FolderNode, depth: number, lines: string[]): void {
  const indent = "  ".repeat(depth);

  for (const feed of node.feeds) {
    const escapedTitle = escapeXmlAttr(feed.title);
    const escapedUrl = escapeXmlAttr(feed.url);
    lines.push(
      `${indent}<outline type="rss" text="${escapedTitle}" title="${escapedTitle}" xmlUrl="${escapedUrl}" />`,
    );
  }

  for (const child of node.children.values()) {
    const escapedName = escapeXmlAttr(child.name);
    lines.push(`${indent}<outline text="${escapedName}" title="${escapedName}">`);
    renderOutlineLines(child, depth + 1, lines);
    lines.push(`${indent}</outline>`);
  }
}

/**
 * Pure OPML 2.0 exporter. Feeds are grouped into nested folder outlines, every
 * attribute is XML-escaped, and invalid URLs are skipped quietly so the output
 * can always be re-imported by `parseOpml`.
 */
export function exportOpml(feeds: readonly OpmlFeed[]): string {
  const root: FolderNode = { name: "", feeds: [], children: new Map() };

  if (Array.isArray(feeds)) {
    for (const feed of feeds) {
      if (!isRecord(feed)) continue;

      const url = normalizeFeedUrl(feed.url);
      if (!url) continue;

      const title = cleanText(feed.title) || hostnameOf(url);
      const folderParts = cleanText(feed.folder)
        .split(OPML_FOLDER_SEPARATOR)
        .map((part) => part.trim())
        .filter((part) => part.length > 0);

      let node = root;
      for (const part of folderParts) {
        node = nodeFor(node, part);
      }
      node.feeds.push({ title, url });
    }
  }

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    "  <head>",
    "    <title>Preflight custom feeds</title>",
    "  </head>",
    "  <body>",
  ];

  renderOutlineLines(root, 2, lines);

  lines.push("  </body>", "</opml>");
  return `${lines.join("\n")}\n`;
}

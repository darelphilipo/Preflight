import { useSyncExternalStore } from "react";

/**
 * v2.2a — Offline content filter store (zero UI).
 *
 * A traveller can keep unwanted words and publishers out of the magazine
 * without an account, a server or a Dexie schema bump. The whole state lives
 * under one namespaced `localStorage` key (`preflight:contentFilters`, wiped
 * automatically by `resetAllLocalData()`'s `preflight:` prefix sweep) as a
 * small validated JSON document:
 *
 *   { "blockedWords": string[], "mutedSources": string[] }
 *
 * Blocked words are matched case-insensitively on whole-word/phrase boundaries
 * against a story's title and excerpt only (`"art"` never hides `"article"`),
 * and muted sources compare normalized publisher keys. The module never touches
 * the network, never stores identifiers, and degrades silently: a blocked,
 * missing or corrupt `localStorage` reads as empty filters and writes become a
 * safe no-op, so callers never need a try/catch around it.
 */

export interface ContentFilters {
  blockedWords: string[];
  mutedSources: string[];
}

export interface ContentFiltersStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

/** The minimal article shape the matcher reads; extra fields are ignored. */
export interface FilterableArticle {
  title?: string | null;
  excerpt?: string | null;
  sourceName?: string | null;
  sourceId?: string | null;
  source?: string | null;
}

export const CONTENT_FILTERS_STORAGE_KEY = "preflight:contentFilters";

interface StoredRead {
  available: boolean;
  raw: string | null;
}

const EMPTY_FILTERS: ContentFilters = Object.freeze({
  blockedWords: Object.freeze([]) as unknown as string[],
  mutedSources: Object.freeze([]) as unknown as string[],
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Canonical storage/matching form for a source: trimmed, lower-cased,
 * Unicode-normalized and single-spaced. Safe on anything at runtime.
 */
export function normalizeSourceKey(source: string): string {
  if (typeof source !== "string") return "";
  return source.normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ");
}

/** Canonical form for a blocked word or phrase (same rules as a source key). */
function cleanBlockedWord(word: unknown): string {
  if (typeof word !== "string") return "";
  return word.normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ");
}

function cleanStringList(
  value: unknown,
  cleaner: (item: unknown) => string,
): string[] {
  if (!Array.isArray(value)) return [];

  const seen = new Set<string>();
  const cleaned: string[] = [];

  for (const item of value) {
    const key = cleaner(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    cleaned.push(key);
  }

  return cleaned;
}

function emptyFilters(): ContentFilters {
  return { blockedWords: [], mutedSources: [] };
}

function parseFilters(raw: string | null): ContentFilters {
  if (typeof raw !== "string" || raw.trim() === "") return emptyFilters();

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return emptyFilters();
  }

  if (!isRecord(parsed)) return emptyFilters();

  return {
    blockedWords: cleanStringList(parsed.blockedWords, cleanBlockedWord),
    mutedSources: cleanStringList(parsed.mutedSources, (value) =>
      normalizeSourceKey(typeof value === "string" ? value : ""),
    ),
  };
}

function resolveStorage(): ContentFiltersStorage | null {
  try {
    const globalCandidate = (globalThis as { localStorage?: ContentFiltersStorage })
      .localStorage;
    if (globalCandidate) return globalCandidate;
    if (typeof window !== "undefined") return window.localStorage;
  } catch {
    // Accessing localStorage itself can throw in locked-down browsers.
  }

  return null;
}

function readRaw(storage: ContentFiltersStorage | null = resolveStorage()): StoredRead {
  if (!storage) return { available: false, raw: null };

  try {
    const raw = storage.getItem(CONTENT_FILTERS_STORAGE_KEY);
    return { available: true, raw: typeof raw === "string" ? raw : null };
  } catch {
    return { available: false, raw: null };
  }
}

function readPersistedFilters(): ContentFilters {
  const read = readRaw();
  return parseFilters(read.available ? read.raw : null);
}

function persistFilters(filters: ContentFilters): boolean {
  const storage = resolveStorage();
  if (!storage) return false;

  const isEmpty =
    filters.blockedWords.length === 0 && filters.mutedSources.length === 0;

  try {
    if (isEmpty) {
      if (typeof storage.removeItem === "function") {
        storage.removeItem(CONTENT_FILTERS_STORAGE_KEY);
      } else {
        storage.setItem(
          CONTENT_FILTERS_STORAGE_KEY,
          JSON.stringify({ blockedWords: [], mutedSources: [] }),
        );
      }
    } else {
      storage.setItem(
        CONTENT_FILTERS_STORAGE_KEY,
        JSON.stringify({
          blockedWords: filters.blockedWords,
          mutedSources: filters.mutedSources,
        }),
      );
    }
    return true;
  } catch {
    return false;
  }
}

/* -------------------------------------------------------------------------- */
/*  Whole-word / phrase matching                                              */
/* -------------------------------------------------------------------------- */

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesWholeWord(haystack: string, phrase: string): boolean {
  if (!haystack || !phrase) return false;

  // Treat every Unicode letter/number/underscore as a word character, so
  // `art` hits `art fair` and `art.` but never `article`, `smart` or `art_class`.
  const parts = phrase.split(/\s+/).map(escapeRegExp);
  const pattern = `(?:^|[^\\p{L}\\p{N}_])${parts.join("\\s+")}(?=$|[^\\p{L}\\p{N}_])`;
  return new RegExp(pattern, "iu").test(haystack);
}

/* -------------------------------------------------------------------------- */
/*  Subscriptions + stable snapshot for `useSyncExternalStore`                */
/* -------------------------------------------------------------------------- */

const filtersListeners = new Set<() => void>();

/**
 * Follow content-filter writes without a reload; returns the unsubscribe
 * function. A throwing listener is isolated so one broken screen cannot block
 * the others.
 */
export function subscribeContentFilters(listener: () => void): () => void {
  filtersListeners.add(listener);
  return () => {
    filtersListeners.delete(listener);
  };
}

let cachedKey: string | null = null;
let cachedSnapshot: ContentFilters = EMPTY_FILTERS;

function snapshotKey(read: StoredRead): string {
  return read.available ? `raw:${read.raw ?? ""}` : "unavailable";
}

function getFiltersSnapshot(): ContentFilters {
  const read = readRaw();
  const key = snapshotKey(read);

  if (key === cachedKey) return cachedSnapshot;

  const parsed = parseFilters(read.available ? read.raw : null);
  const next = Object.freeze({
    blockedWords: Object.freeze(parsed.blockedWords) as unknown as string[],
    mutedSources: Object.freeze(parsed.mutedSources) as unknown as string[],
  }) as ContentFilters;

  cachedKey = key;
  cachedSnapshot = next;
  return next;
}

function getServerFiltersSnapshot(): ContentFilters {
  return EMPTY_FILTERS;
}

function notifyContentFiltersChange(): void {
  // Invalidate first so any listener's `getSnapshot()` reads the new value.
  cachedKey = null;
  cachedSnapshot = EMPTY_FILTERS;

  for (const listener of [...filtersListeners]) {
    try {
      listener();
    } catch {
      // A broken subscriber must never turn a successful write into a throw.
    }
  }
}

/* -------------------------------------------------------------------------- */
/*  Public content filter API                                                 */
/* -------------------------------------------------------------------------- */

/** A fresh copy of the stored filters (`{ blockedWords, mutedSources }`). */
export function readContentFilters(): ContentFilters {
  return readPersistedFilters();
}

/** Add one blocked word or phrase; returns `true` only on a real persisted change. */
export function addBlockedWord(word: string): boolean {
  const cleaned = cleanBlockedWord(word);
  if (!cleaned) return false;

  const filters = readPersistedFilters();
  if (filters.blockedWords.includes(cleaned)) return false;

  filters.blockedWords.push(cleaned);
  if (!persistFilters(filters)) return false;

  notifyContentFiltersChange();
  return true;
}

/** Remove one blocked word or phrase; returns `true` only when it was present. */
export function removeBlockedWord(word: string): boolean {
  const cleaned = cleanBlockedWord(word);
  if (!cleaned) return false;

  const filters = readPersistedFilters();
  const index = filters.blockedWords.indexOf(cleaned);
  if (index === -1) return false;

  filters.blockedWords.splice(index, 1);
  if (!persistFilters(filters)) return false;

  notifyContentFiltersChange();
  return true;
}

/** Mute one publisher source by its normalized key; duplicate/blank is a no-op. */
export function muteSource(source: string): boolean {
  const key = normalizeSourceKey(source);
  if (!key) return false;

  const filters = readPersistedFilters();
  if (filters.mutedSources.includes(key)) return false;

  filters.mutedSources.push(key);
  if (!persistFilters(filters)) return false;

  notifyContentFiltersChange();
  return true;
}

/** Unmute one publisher source; returns `true` only when it was muted. */
export function unmuteSource(source: string): boolean {
  const key = normalizeSourceKey(source);
  if (!key) return false;

  const filters = readPersistedFilters();
  const index = filters.mutedSources.indexOf(key);
  if (index === -1) return false;

  filters.mutedSources.splice(index, 1);
  if (!persistFilters(filters)) return false;

  notifyContentFiltersChange();
  return true;
}

/**
 * Does this article hit any active filter?
 *
 * - Muted sources compare normalized `sourceName`/`sourceId`/`source` keys.
 * - Blocked words/phrases are matched case-insensitively, on whole-word/phrase
 *   boundaries, against `title` and `excerpt` separately (never the body, URL
 *   or author), so `"art"` does not hide `"article"`.
 *
 * The filters argument is optional so a caller can filter a whole list from
 * one read; by default it reads the current persisted filters.
 */
export function isArticleFiltered(
  article: FilterableArticle | null | undefined,
  filters: ContentFilters = readContentFilters(),
): boolean {
  if (!article) return false;

  const muted = new Set<string>();
  for (const source of filters?.mutedSources ?? []) {
    const key = normalizeSourceKey(source);
    if (key) muted.add(key);
  }

  if (muted.size > 0) {
    for (const candidate of [article.sourceName, article.sourceId, article.source]) {
      if (typeof candidate !== "string") continue;
      const key = normalizeSourceKey(candidate);
      if (key && muted.has(key)) return true;
    }
  }

  const words: string[] = [];
  for (const word of filters?.blockedWords ?? []) {
    const cleaned = cleanBlockedWord(word);
    if (cleaned) words.push(cleaned);
  }
  if (words.length === 0) return false;

  const fields = [article.title, article.excerpt].filter(
    (field): field is string => typeof field === "string" && field.length > 0,
  );
  if (fields.length === 0) return false;

  return words.some((word) => fields.some((field) => matchesWholeWord(field, word)));
}

/** React hook: the current content filters, stable between storage changes. */
export function useContentFilters(): ContentFilters {
  return useSyncExternalStore(
    subscribeContentFilters,
    getFiltersSnapshot,
    getServerFiltersSnapshot,
  );
}

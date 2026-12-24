import { useSyncExternalStore } from "react";

/**
 * v2.1a — Offline story triage state store (zero UI).
 *
 * A traveller can mark a story for "later" or skip it without a server, an
 * account or a Dexie schema bump. The whole state lives under one namespaced
 * `localStorage` key (`preflight:triage`, wiped automatically by
 * `resetAllLocalData()`) as a small validated JSON document: the per-story map
 * plus a bounded undo stack. Only stable story ids and two fixed status words
 * are ever stored — no titles, URLs, notes or personal data — and nothing here
 * touches the network.
 *
 * Every operation degrades silently: a blocked, missing or corrupt
 * `localStorage` reads as an empty map and writes turn into a safe no-op, so
 * callers never need a try/catch around triage. Legacy `ArticleRow.isDismissed`
 * stays untouched; this module deliberately does not import Dexie.
 */

export type TriageStatus = "later" | "skipped" | null;
export type TriageValue = Exclude<TriageStatus, null>;
export type TriageMap = Record<string, TriageValue>;

export interface TriageUndoEntry {
  articleId: string;
  previous: TriageStatus;
}

export interface TriageStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export const TRIAGE_STORAGE_KEY = "preflight:triage";
export const TRIAGE_UNDO_LIMIT = 20;

const TRIAGE_STORAGE_VERSION = 1;

interface TriageState {
  statuses: TriageMap;
  undo: TriageUndoEntry[];
}

interface StoredRead {
  available: boolean;
  raw: string | null;
}

const EMPTY_MAP: TriageMap = Object.freeze({}) as TriageMap;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTriageValue(value: unknown): value is TriageValue {
  return value === "later" || value === "skipped";
}

function isTriageStatus(value: unknown): value is TriageStatus {
  return value === null || isTriageValue(value);
}

/** Reject blank ids and keys that could mutate the object prototype. */
function isSafeArticleId(value: unknown): value is string {
  if (typeof value !== "string" || value.trim().length === 0) return false;
  return value !== "__proto__" && value !== "constructor" && value !== "prototype";
}

function parseStatuses(raw: unknown): TriageMap {
  const statuses: TriageMap = {};
  if (!isRecord(raw)) return statuses;

  for (const [articleId, value] of Object.entries(raw)) {
    if (!isSafeArticleId(articleId) || !isTriageValue(value)) continue;
    Object.defineProperty(statuses, articleId, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }

  return statuses;
}

function parseUndo(raw: unknown): TriageUndoEntry[] {
  if (!Array.isArray(raw)) return [];

  const entries: TriageUndoEntry[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    if (!isSafeArticleId(item.articleId) || !isTriageStatus(item.previous)) continue;
    entries.push({ articleId: item.articleId, previous: item.previous });
  }

  return entries.slice(-TRIAGE_UNDO_LIMIT);
}

function parseState(raw: string | null): TriageState {
  if (typeof raw !== "string" || raw.trim() === "") {
    return { statuses: {}, undo: [] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { statuses: {}, undo: [] };
  }

  if (!isRecord(parsed)) return { statuses: {}, undo: [] };

  // Envelope shape, plus a tolerant read of a plain `{ [id]: status }` map.
  if (isRecord(parsed.statuses) || Array.isArray(parsed.undo)) {
    return { statuses: parseStatuses(parsed.statuses), undo: parseUndo(parsed.undo) };
  }

  return { statuses: parseStatuses(parsed), undo: [] };
}

function resolveStorage(): TriageStorage | null {
  try {
    const globalCandidate = (globalThis as { localStorage?: TriageStorage }).localStorage;
    if (globalCandidate) return globalCandidate;
    if (typeof window !== "undefined") return window.localStorage;
  } catch {
    // Accessing localStorage itself can throw in locked-down browsers.
  }

  return null;
}

function readRaw(storage: TriageStorage | null = resolveStorage()): StoredRead {
  if (!storage) return { available: false, raw: null };

  try {
    const raw = storage.getItem(TRIAGE_STORAGE_KEY);
    return { available: true, raw: typeof raw === "string" ? raw : null };
  } catch {
    return { available: false, raw: null };
  }
}

function readState(): TriageState {
  const read = readRaw();
  return parseState(read.available ? read.raw : null);
}

function persistState(state: TriageState): boolean {
  const storage = resolveStorage();
  if (!storage) return false;

  const hasStatuses = Object.keys(state.statuses).length > 0;
  const hasUndo = state.undo.length > 0;

  try {
    if (!hasStatuses && !hasUndo) {
      if (typeof storage.removeItem === "function") {
        storage.removeItem(TRIAGE_STORAGE_KEY);
      } else {
        storage.setItem(
          TRIAGE_STORAGE_KEY,
          JSON.stringify({ version: TRIAGE_STORAGE_VERSION, statuses: {}, undo: [] }),
        );
      }
    } else {
      storage.setItem(
        TRIAGE_STORAGE_KEY,
        JSON.stringify({
          version: TRIAGE_STORAGE_VERSION,
          statuses: state.statuses,
          undo: state.undo,
        }),
      );
    }
    return true;
  } catch {
    return false;
  }
}

function pushUndo(undo: TriageUndoEntry[], entry: TriageUndoEntry): void {
  undo.push(entry);
  if (undo.length > TRIAGE_UNDO_LIMIT) {
    undo.splice(0, undo.length - TRIAGE_UNDO_LIMIT);
  }
}

/* -------------------------------------------------------------------------- */
/*  Subscriptions + stable snapshot for `useSyncExternalStore`                 */
/* -------------------------------------------------------------------------- */

const triageListeners = new Set<() => void>();

/**
 * Follow triage writes without a reload; returns the unsubscribe function.
 * A throwing listener is isolated so one broken screen cannot block others.
 */
export function subscribeTriageChange(listener: () => void): () => void {
  triageListeners.add(listener);
  return () => {
    triageListeners.delete(listener);
  };
}

let cachedKey: string | null = null;
let cachedSnapshot: TriageMap = EMPTY_MAP;

function snapshotKey(read: StoredRead): string {
  return read.available ? `raw:${read.raw ?? ""}` : "unavailable";
}

function getTriageSnapshot(): TriageMap {
  const read = readRaw();
  const key = snapshotKey(read);

  if (key === cachedKey) return cachedSnapshot;

  const parsed = parseState(read.available ? read.raw : null);
  const next = Object.freeze(parsed.statuses) as TriageMap;
  cachedKey = key;
  cachedSnapshot = next;
  return next;
}

function getServerTriageSnapshot(): TriageMap {
  return EMPTY_MAP;
}

function notifyTriageChange(): void {
  // Invalidate first so any listener's `getSnapshot()` reads the new value.
  cachedKey = null;
  cachedSnapshot = EMPTY_MAP;

  for (const listener of [...triageListeners]) {
    try {
      listener();
    } catch {
      // A broken subscriber must never turn a successful write into a throw.
    }
  }
}

/* -------------------------------------------------------------------------- */
/*  Public triage API                                                          */
/* -------------------------------------------------------------------------- */

/** The stored status for one story, or `null` when untriaged. */
export function getTriageStatus(articleId: string): TriageStatus {
  if (!isSafeArticleId(articleId)) return null;
  const statuses = readTriageMap();
  return Object.prototype.hasOwnProperty.call(statuses, articleId)
    ? statuses[articleId]
    : null;
}

/** A fresh copy of every triaged story (`{ [articleId]: "later" | "skipped" }`). */
export function readTriageMap(): TriageMap {
  const read = readRaw();
  if (!read.available) return {};
  const statuses = parseState(read.raw).statuses;
  return Object.keys(statuses).length === 0 ? {} : statuses;
}

/**
 * Set (or clear with `null`) one story's triage status.
 *
 * Returns `true` only when state really changed and persisted. Setting the same
 * status again is a quiet no-op, so the undo stack never collects duplicates.
 */
export function setArticleTriage(articleId: string, status: TriageStatus): boolean {
  if (!isSafeArticleId(articleId)) return false;
  if (status !== null && !isTriageValue(status)) return false;

  const state = readState();
  const previous = Object.prototype.hasOwnProperty.call(state.statuses, articleId)
    ? state.statuses[articleId]
    : null;

  if (previous === status) return false;

  if (status === null) delete state.statuses[articleId];
  else state.statuses[articleId] = status;

  pushUndo(state.undo, { articleId, previous });

  if (!persistState(state)) return false;
  notifyTriageChange();
  return true;
}

/**
 * Undo the most recent triage change (bounded, persisted with the map).
 * Returns `false` when there is nothing to undo or storage refuses the write.
 */
export function undoLastTriage(): boolean {
  const state = readState();
  const entry = state.undo.pop();
  if (!entry) return false;

  if (entry.previous === null) delete state.statuses[entry.articleId];
  else state.statuses[entry.articleId] = entry.previous;

  if (!persistState(state)) return false;
  notifyTriageChange();
  return true;
}

/**
 * Drop every skipped story while keeping "later" ones. Each cleared skip is
 * recorded in the bounded undo stack so a mistaken bulk clear can be undone
 * one story at a time. Returns how many skipped stories were cleared.
 */
export function clearSkipped(): number {
  const state = readState();
  const skippedIds = Object.keys(state.statuses).filter(
    (articleId) => state.statuses[articleId] === "skipped",
  );

  if (skippedIds.length === 0) return 0;

  for (const articleId of skippedIds) {
    delete state.statuses[articleId];
    pushUndo(state.undo, { articleId, previous: "skipped" });
  }

  if (!persistState(state)) return 0;
  notifyTriageChange();
  return skippedIds.length;
}

/** React hook: the current triage map, stable between storage changes. */
export function useTriageMap(): TriageMap {
  return useSyncExternalStore(
    subscribeTriageChange,
    getTriageSnapshot,
    getServerTriageSnapshot,
  );
}

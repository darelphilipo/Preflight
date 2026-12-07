import { db, getPreference, setPreference, type AnalyticsPropValue } from "../db/preflightDb";
import { isConnected } from "./useOnlineStatus";
import { isStandaloneWebApp } from "./platform";
import { isAllowedAnalyticsEvent } from "./analyticsEvents";

export { ALLOWED_ANALYTICS_EVENTS } from "./analyticsEvents";

/**
 * T2b — Anonymous, offline-safe product analytics.
 *
 * Rules this module must never break:
 *  1. **Zero PII.** Only a fixed event name plus small primitive props are kept.
 *     No article URLs, no email, no IP, no identifiers of any kind. The fixed
 *     vocabulary lives in `analyticsEvents.ts` and is enforced before queueing.
 *  2. **Offline-first.** Events queue in Dexie first; nothing is sent while the
 *     radios are off, and nothing is sent at all unless `VITE_ANALYTICS_URL` is
 *     configured.
 *  3. **Opt-out is absolute.** `analyticsOptOut` short-circuits both queueing and
 *     flushing.
 *  4. **Never break the app.** Every failure path is swallowed; analytics is a
 *     side channel, never a dependency.
 */

export type ViewportClass = "mobile" | "tablet" | "desktop";
export type AnalyticsProps = Record<string, AnalyticsPropValue>;

const OPT_OUT_KEY = "analyticsOptOut";
const FLUSH_BATCH_SIZE = 50;
const MAX_PROP_STRING_LENGTH = 120;
/**
 * How long an already-flushed row is kept as local reading history before it is
 * pruned. Without this the queue grows forever on a device that never syncs.
 */
const SYNCED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const VIEWPORT_BREAKPOINTS = { mobile: 640, tablet: 1024 } as const;

let optOutCache: boolean | null = null;
/** The flush currently in flight, so concurrent triggers share one batch. */
let flushInFlight: Promise<number> | null = null;

/** Coarse viewport bucket — never a raw pixel size, which is closer to a fingerprint. */
export function viewportClass(
  width: number = typeof window === "undefined" ? VIEWPORT_BREAKPOINTS.tablet : window.innerWidth
): ViewportClass {
  if (width < VIEWPORT_BREAKPOINTS.mobile) return "mobile";
  if (width < VIEWPORT_BREAKPOINTS.tablet) return "tablet";
  return "desktop";
}

/**
 * True when the app was launched from an installed icon rather than a browser tab.
 *
 * Delegates to the platform helper so `app_opened` agrees with the install tip:
 * standards `display-mode: standalone` *or* legacy iOS `navigator.standalone`.
 */
export function isStandalone(): boolean {
  return isStandaloneWebApp();
}

function isOnline(): boolean {
  // Honours the boarding card's "simulate offline" override (T3b), so events
  // queued during a simulation are marked `isOffline` exactly like real ones.
  return isConnected();
}

/**
 * Keep only primitive, bounded values so a future caller can never smuggle an
 * object (or a giant string) into the queue.
 */
export function sanitizeAnalyticsProps(props: Record<string, unknown> = {}): AnalyticsProps {
  const clean: AnalyticsProps = {};

  for (const [key, value] of Object.entries(props)) {
    if (value === null || typeof value === "boolean") {
      clean[key] = value;
    } else if (typeof value === "number") {
      if (Number.isFinite(value)) clean[key] = value;
    } else if (typeof value === "string") {
      clean[key] = value.slice(0, MAX_PROP_STRING_LENGTH);
    }
  }

  return clean;
}

export async function isAnalyticsOptOut(): Promise<boolean> {
  if (optOutCache !== null) return optOutCache;

  try {
    optOutCache = await getPreference(OPT_OUT_KEY);
  } catch {
    optOutCache = false;
  }

  return optOutCache;
}

export async function setAnalyticsOptOut(value: boolean): Promise<void> {
  optOutCache = value;
  try {
    await setPreference(OPT_OUT_KEY, value);
  } catch {
    // The in-memory cache still honours the choice for this session.
  }
}

/**
 * Queue one anonymous event. Returns `true` when it was written, `false` when it
 * was skipped (opt-out) or failed — callers must never depend on the result.
 */
export async function trackEvent(
  name: string,
  props: Record<string, unknown> = {}
): Promise<boolean> {
  try {
    // Only the fixed vocabulary may ever reach the queue (or the collector).
    if (!isAllowedAnalyticsEvent(name)) return false;
    if (await isAnalyticsOptOut()) return false;

    await db.analyticsQueue.add({
      name,
      viewport: viewportClass(),
      isOffline: !isOnline(),
      props: sanitizeAnalyticsProps(props),
      createdAt: Date.now(),
      synced: 0,
    });

    return true;
  } catch {
    return false;
  }
}

/**
 * Where to send the optional anonymous batch.
 *
 * `VITE_ANALYTICS_URL` is baked in at build time; the public GitHub Pages build
 * leaves it unset, so flushing is a no-op there. A runtime override is also
 * honoured (`window.__PREFLIGHT_ANALYTICS_URL__`) so a self-hosted collector can
 * be pointed at without a rebuild — and so the E2E suite can prove the flush
 * lock and synced-row pruning against a mocked endpoint.
 */
function analyticsEndpoint(): string | undefined {
  const runtime = (globalThis as Record<string, unknown>).__PREFLIGHT_ANALYTICS_URL__;
  if (typeof runtime === "string" && runtime.trim()) return runtime.trim();

  const url = import.meta.env.VITE_ANALYTICS_URL;
  return typeof url === "string" && url.trim() ? url.trim() : undefined;
}

/**
 * Drop already-flushed rows older than the retention window.
 *
 * Only `synced: 1` rows are pruned: unsent events are never lost, and recent
 * synced rows stay available to `getLocalStats()` (on-device reading stats).
 */
async function pruneSyncedEvents(): Promise<number> {
  try {
    const cutoff = Date.now() - SYNCED_RETENTION_MS;
    return await db.analyticsQueue
      .where("synced")
      .equals(1)
      .filter((event) => event.createdAt < cutoff)
      .delete();
  } catch {
    return 0;
  }
}

/**
 * Send at most one batch of queued events to the optional collector.
 * A no-op (returns `0`) when offline, opted out, unconfigured, or on any error.
 *
 * Concurrent callers (boot + the `online` event, or two tabs' worth of
 * listeners) share the single in-flight flush, so the same batch can never be
 * POSTed twice and local row ids can never be double-marked.
 */
export function flushAnalytics(): Promise<number> {
  if (flushInFlight) return flushInFlight;

  flushInFlight = runFlush().finally(() => {
    flushInFlight = null;
  });

  return flushInFlight;
}

async function runFlush(): Promise<number> {
  const endpoint = analyticsEndpoint();
  if (!endpoint || !isOnline()) return 0;

  try {
    if (await isAnalyticsOptOut()) return 0;

    await pruneSyncedEvents();

    const pending = await db.analyticsQueue
      .where("synced")
      .equals(0)
      .limit(FLUSH_BATCH_SIZE)
      .toArray();

    if (pending.length === 0) return 0;

    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // Local row ids stay on the device; the collector never sees them.
      body: JSON.stringify({
        events: pending.map(({ id: _localId, ...event }) => event),
      }),
      keepalive: true,
    });

    if (!response.ok) return 0;

    await db.analyticsQueue.bulkPut(pending.map((event) => ({ ...event, synced: 1 as const })));

    return pending.length;
  } catch {
    return 0;
  }
}

export interface LocalReadingStats {
  totalEvents: number;
  daysActive: number;
  firstSeenAt: number | null;
  lastSeenAt: number | null;
  offlineEvents: number;
  eventCounts: { name: string; count: number }[];
}

/**
 * On-device reading stats (T6 renders these). Computed purely from the local
 * queue, so it works with the radios off and needs no network round-trip.
 */
export async function getLocalStats(): Promise<LocalReadingStats> {
  const events = await db.analyticsQueue.orderBy("createdAt").toArray();

  const counts = new Map<string, number>();
  const days = new Set<string>();

  for (const event of events) {
    counts.set(event.name, (counts.get(event.name) ?? 0) + 1);
    days.add(new Date(event.createdAt).toISOString().slice(0, 10));
  }

  return {
    totalEvents: events.length,
    daysActive: days.size,
    firstSeenAt: events[0]?.createdAt ?? null,
    lastSeenAt: events.at(-1)?.createdAt ?? null,
    offlineEvents: events.filter((event) => event.isOffline).length,
    eventCounts: [...counts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
  };
}

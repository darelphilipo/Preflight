import { useSyncExternalStore } from "react";

/**
 * T3b — Shared connectivity store with a "simulate offline" override.
 *
 * Two audiences need the same answer:
 *  - the shell (`App.tsx` banner) and the boarding card, via `useOnlineStatus()`;
 *  - non-React code such as `src/lib/analytics.ts`, via `isConnected()`.
 *
 * The override is deliberately **in memory only**: a reload with the radios back
 * on should never leave the traveller stuck in a simulated airplane mode.
 */

type Listener = () => void;

const listeners = new Set<Listener>();
let simulatedOffline = false;
/**
 * T5a: proof that the network really works.
 *
 * `navigator.onLine` only reports whether an interface is up. A VPN, a corporate
 * proxy or a captive portal can leave it stuck on `false` while the catalog
 * fetches perfectly, which used to lock a genuinely online traveller out of
 * packing. A live catalog 200 is better evidence than the flag, so it counts as
 * online until the browser reports an `offline` event.
 */
let liveNetworkConfirmed = false;
/**
 * P0 — the first connectivity probe may still be in flight.
 *
 * `navigator.onLine === false` on a cold load is not proof of a dead network:
 * VPNs, corporate proxies and some mobile WebViews report `false` until the
 * first request completes. Believing the flag immediately made the app flash
 * "Airplane mode", disable **Pack for flight** (a layout jump) and stamp the
 * launch's analytics rows as offline — which falsely bumped the Saved tab's
 * OFFLINE counter. While the probe is pending we stay optimistic; a live
 * catalog response, a definitive failure, or the browser's own
 * `online`/`offline` event settles it.
 */
const PROBE_GRACE_MS = 2_500;
let networkProbePending = typeof navigator !== "undefined" && !navigator.onLine;

/**
 * T7 — the optimistic probe needs an expiry.
 *
 * A cold load with no network does not fire an `offline` event, and the Edition
 * tab touches no network at all, so `networkProbePending` used to stay `true`
 * forever: a genuine airplane-mode launch never showed the banner and stamped
 * every later event (`offline_search`, `offline_link_queued`) as online. Staying
 * optimistic for a short grace period still avoids the false flash on VPNs —
 * where the first catalog response usually lands in a few hundred milliseconds —
 * but the flag gets the final word once that window closes.
 */
if (networkProbePending && typeof window !== "undefined") {
  window.setTimeout(() => {
    if (!networkProbePending) return;
    networkProbePending = false;
    notify();
  }, PROBE_GRACE_MS);
}

function notify(): void {
  for (const listener of listeners) listener();
}

export function subscribeOnlineStatus(listener: Listener): () => void {
  listeners.add(listener);

  // A real network change must re-render every subscriber too.
  const handleRadioChange = () => {
    // The browser has spoken definitively: no need to stay optimistic.
    networkProbePending = false;
    // A reported loss of connectivity always wins over an older successful
    // fetch, so the app can go offline again without a reload.
    if (typeof navigator !== "undefined" && !navigator.onLine) liveNetworkConfirmed = false;
    notify();
  };
  /**
   * Issue fix — re-read connectivity when the app comes back to the foreground.
   *
   * Some mobile browsers restore a connection while the app is backgrounded
   * without firing `online`, and a tab woken from bfcache could keep a stale
   * "Airplane mode" banner (and a disabled download button) until a full reload.
   * A resume is exactly the moment the shell should trust the live flag again.
   */
  const handleResume = () => {
    networkProbePending = false;
    if (typeof navigator !== "undefined" && !navigator.onLine) liveNetworkConfirmed = false;
    notify();
  };
  window.addEventListener("online", handleRadioChange);
  window.addEventListener("offline", handleRadioChange);
  window.addEventListener("pageshow", handleResume);
  document.addEventListener("visibilitychange", handleResume);

  return () => {
    listeners.delete(listener);
    window.removeEventListener("online", handleRadioChange);
    window.removeEventListener("offline", handleRadioChange);
    window.removeEventListener("pageshow", handleResume);
    document.removeEventListener("visibilitychange", handleResume);
  };
}

/**
 * Record that a real network round-trip just succeeded (T5a).
 *
 * Called after a request that really reached the network. It is deliberately
 * a one-way ratchet within a session: one working request proves the radios work,
 * and only the browser's own `offline` event clears it.
 */
export function noteNetworkReachable(): void {
  networkProbePending = false;
  if (liveNetworkConfirmed) return;
  liveNetworkConfirmed = true;
  notify();
}

/**
 * Record that a real network round-trip failed (P0).
 *
 * Only the optimistic probe window is settled — a single failed request on
 * flaky airport Wi-Fi must not overrule a confirmed live network. The browser's
 * own `offline` event remains the authority for a real loss of connectivity.
 */
export function noteNetworkUnreachable(): void {
  if (!networkProbePending) return;
  networkProbePending = false;
  notify();
}

/**
 * Record a successful catalog response, checking where it came from first.
 *
 * With the radios off the service worker answers `index.json` from its own
 * cache, which looks exactly like a live response. When the browser says it is
 * offline, ask again with a query string: the worker's catalog route does not
 * match it, so only the real network can answer.
 */
export async function noteCatalogResponse(url: string): Promise<void> {
  if (liveNetworkConfirmed) return;
  if (typeof navigator === "undefined" || navigator.onLine) {
    noteNetworkReachable();
    return;
  }

  try {
    const probe = new URL(url);
    probe.searchParams.set("live", String(Date.now()));
    await fetch(probe, { method: "HEAD", cache: "no-store" });
    noteNetworkReachable();
  } catch {
    noteNetworkUnreachable();
  }
}

/** The browser's real connectivity, ignoring the simulation override. */
export function isBrowserOnline(): boolean {
  if (typeof navigator === "undefined") return true;
  return navigator.onLine || liveNetworkConfirmed || networkProbePending;
}

/** True while the traveller has flipped the "Simulate offline" switch on. */
export function isSimulatedOffline(): boolean {
  return simulatedOffline;
}

/**
 * What the app should treat as connectivity: the radios must be on *and* the
 * simulation must be off. Everything (banner, packing, analytics `isOffline`)
 * reads this one value so the simulated state behaves like a real one.
 */
export function isConnected(): boolean {
  return isBrowserOnline() && !simulatedOffline;
}

export function setSimulatedOffline(value: boolean): void {
  if (simulatedOffline === value) return;
  simulatedOffline = value;
  notify();
}

function getConnectionSnapshot(): boolean {
  return isConnected();
}

function getSimulatedSnapshot(): boolean {
  return simulatedOffline;
}

/** Tracks connectivity (real + simulated) so the shell can switch wording. */
export function useOnlineStatus(): boolean {
  return useSyncExternalStore(subscribeOnlineStatus, getConnectionSnapshot, () => true);
}

/** The simulation switch's own state, so the toggle can render its position. */
export function useSimulatedOffline(): boolean {
  return useSyncExternalStore(subscribeOnlineStatus, getSimulatedSnapshot, () => false);
}

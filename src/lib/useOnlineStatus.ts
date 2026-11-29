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

function notify(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);

  // A real network change must re-render every subscriber too.
  const handleRadioChange = () => {
    // A reported loss of connectivity always wins over an older successful
    // fetch, so the app can go offline again without a reload.
    if (typeof navigator !== "undefined" && !navigator.onLine) liveNetworkConfirmed = false;
    notify();
  };
  window.addEventListener("online", handleRadioChange);
  window.addEventListener("offline", handleRadioChange);

  return () => {
    listeners.delete(listener);
    window.removeEventListener("online", handleRadioChange);
    window.removeEventListener("offline", handleRadioChange);
  };
}

/**
 * Record that a real network round-trip just succeeded (T5a).
 *
 * Called by the packer after a live catalog response is parsed. It is deliberately
 * a one-way ratchet within a session: one working request proves the radios work,
 * and only the browser's own `offline` event clears it.
 */
export function noteNetworkReachable(): void {
  if (liveNetworkConfirmed) return;
  liveNetworkConfirmed = true;
  notify();
}

/** The browser's real connectivity, ignoring the simulation override. */
export function isBrowserOnline(): boolean {
  if (typeof navigator === "undefined") return true;
  return navigator.onLine || liveNetworkConfirmed;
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
  return useSyncExternalStore(subscribe, getConnectionSnapshot, () => true);
}

/** The simulation switch's own state, so the toggle can render its position. */
export function useSimulatedOffline(): boolean {
  return useSyncExternalStore(subscribe, getSimulatedSnapshot, () => false);
}

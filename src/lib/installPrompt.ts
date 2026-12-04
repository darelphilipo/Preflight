import { trackPwaInstalledOnce } from "./installTracking";

/**
 * Issue — the browser's one-tap install offer.
 *
 * Chrome/Edge (Android and desktop Chromium) fire `beforeinstallprompt` when
 * the app qualifies as installable. That event can only be answered *after* the
 * traveller taps something, so the standard pattern is to prevent the browser's
 * own mini-infobar, keep the event, and replay it from our own quiet button.
 *
 * The event is deliberately captured at module scope (started from `main.tsx`)
 * because it can fire before React mounts, and it must survive tab switches.
 * `appinstalled` retires it immediately — an installed app must never be asked
 * to install again.
 */

/** The non-standard shape Chrome attaches to `beforeinstallprompt`. */
type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice?: Promise<{ outcome: "accepted" | "dismissed"; platform?: string }>;
};

export type InstallPromptSnapshot = {
  /** A deferred prompt is ready — one tap can install the app. */
  canPrompt: boolean;
  /** `appinstalled` fired during this visit. */
  installed: boolean;
};

export type InstallOutcome = "accepted" | "dismissed" | "unavailable";

let deferred: BeforeInstallPromptEvent | null = null;
let installed = false;
let started = false;
const listeners = new Set<() => void>();

/** Cached so `useSyncExternalStore` always sees the same object until a change. */
let snapshot: InstallPromptSnapshot = { canPrompt: false, installed: false };

function publish(): void {
  snapshot = { canPrompt: deferred !== null, installed };
  for (const listener of listeners) listener();
}

/** Subscribe to install-offer changes (the `useSyncExternalStore` contract). */
export function subscribeInstallPrompt(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getInstallPromptSnapshot(): InstallPromptSnapshot {
  return snapshot;
}

/**
 * Start listening once per launch. Safe to call before React mounts; repeated
 * calls are no-ops, and nothing happens in a non-browser environment.
 */
export function startInstallPromptWatch(): void {
  if (started || typeof window === "undefined") return;
  started = true;

  window.addEventListener("beforeinstallprompt", (event) => {
    // Stop Chrome's own mini-infobar: Preflight asks quietly, after a pack.
    event.preventDefault?.();
    deferred = event as BeforeInstallPromptEvent;
    publish();
  });

  window.addEventListener("appinstalled", () => {
    deferred = null;
    installed = true;
    publish();
    // Issue — one anonymous receipt for a Chromium install. The helper owns the
    // one-time flag, so a later home-screen launch is not counted again.
    void trackPwaInstalledOnce("browser_prompt");
  });
}

/**
 * Replay the deferred prompt. Returns what the traveller chose so the caller can
 * count the outcome; a prompt can only be used once, so it retires either way.
 */
export async function promptInstall(): Promise<InstallOutcome> {
  const event = deferred;
  if (!event) return "unavailable";

  deferred = null;
  publish();

  try {
    await event.prompt();
    const choice = await event.userChoice;
    return choice?.outcome === "accepted" ? "accepted" : "dismissed";
  } catch {
    return "unavailable";
  }
}

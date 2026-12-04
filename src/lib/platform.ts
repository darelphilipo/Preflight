/**
 * T6b-c — Platform signals for the iOS "Add to Home Screen" tip.
 *
 * iOS Safari treats a website's storage as *evictable*: a site that has not been
 * visited for roughly seven days can have its IndexedDB and Cache Storage swept
 * away, which for Preflight means a packed edition silently disappearing. The
 * one durable fix is to install the app to the home screen (Share → Add to Home
 * Screen), because an icon launch is treated as a real app.
 *
 * Everything here is deliberately pure and takes its signals as arguments, so
 * the decision can be reasoned about — and tested — without a browser.
 */

/** Roughly "an iOS device", per the user-agent Apple still ships. */
const IOS_DEVICE = /iphone|ipad|ipod/i;

/**
 * Alternate iOS browsers that are *not* Safari.
 *
 * They all embed WebKit, but their "Add to Home Screen" flow differs (and some
 * versions have none at all), so the tip only ever names Safari's Share sheet.
 */
const IOS_ALTERNATE_BROWSER = /crios|fxios|edgios|opios|mercury|gsa\//i;

/** True only for iOS Safari itself — never Chrome/Firefox/Edge on iOS. */
export function isIosSafariUserAgent(userAgent: string): boolean {
  if (!userAgent || !IOS_DEVICE.test(userAgent)) return false;
  return !IOS_ALTERNATE_BROWSER.test(userAgent);
}

/** "Some Android device" — the only place a manual Add-to-Home-Screen tip helps. */
export function isAndroidUserAgent(userAgent: string): boolean {
  return Boolean(userAgent) && /android/i.test(userAgent);
}

/**
 * Firefox on Android never fires `beforeinstallprompt`, and its menu item is
 * called **Add app to Home screen** rather than Chrome's install sheet.
 */
export function isAndroidFirefoxUserAgent(userAgent: string): boolean {
  if (!isAndroidUserAgent(userAgent)) return false;
  return /firefox|fxios/i.test(userAgent) && !/chrome|crios|edg/i.test(userAgent);
}

export type IosInstallSignals = {
  userAgent: string;
  /** Launched from a home-screen icon (standalone display mode). */
  standalone: boolean;
  /** The traveller already tapped "Got it". */
  dismissed: boolean;
};

/**
 * Should the tip be offered at all?
 *
 * Three independent reasons to stay quiet: not iOS Safari (nothing to fix), it
 * is already installed (already fixed), or it was dismissed (the traveller has
 * spoken). None of them is a failure — the tip simply never renders.
 */
export function shouldShowIosInstallTip({
  userAgent,
  standalone,
  dismissed,
}: IosInstallSignals): boolean {
  if (dismissed || standalone) return false;
  return isIosSafariUserAgent(userAgent);
}

/**
 * Issue — how (if at all) this launch can be installed.
 *
 * - `"ios"` — iOS Safari: the traveller must use Share → Add to Home Screen.
 * - `"prompt"` — the browser handed us `beforeinstallprompt`, so one tap works.
 * - `"manual"` — Android without a captured prompt (Firefox, or Chrome before
 *   it offers one): the ⋮ menu names **Add app to Home screen**.
 * - `null` — nothing helpful to say (already installed, iOS Chrome, desktop
 *   without an install offer).
 */
export type InstallMode = "ios" | "prompt" | "manual";

export type InstallSignals = {
  userAgent: string;
  /** Launched from a home-screen icon (`display-mode: standalone`). */
  standalone: boolean;
  /** The browser fired `appinstalled` during this visit. */
  installed?: boolean;
  /** A deferred `beforeinstallprompt` event is ready for one tap. */
  canPrompt?: boolean;
};

export function resolveInstallMode({
  userAgent,
  standalone,
  installed = false,
  canPrompt = false,
}: InstallSignals): InstallMode | null {
  if (standalone || installed) return null;
  if (isIosSafariUserAgent(userAgent)) return "ios";
  if (canPrompt) return "prompt";
  if (isAndroidUserAgent(userAgent)) return "manual";
  return null;
}


/**
 * Is this page running as an installed app?
 *
 * `display-mode: standalone` is the standards answer; legacy iOS Safari only
 * exposes `navigator.standalone`, so both are checked. Either one is enough.
 */
export function isStandaloneWebApp(): boolean {
  if (typeof window === "undefined") return false;

  const navigatorWithStandalone = window.navigator as Navigator & { standalone?: boolean };
  if (navigatorWithStandalone.standalone === true) return true;

  return window.matchMedia?.("(display-mode: standalone)").matches ?? false;
}

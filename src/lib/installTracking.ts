import { trackEvent } from "./analytics";

/**
 * Issue — anonymous PWA install counting.
 *
 * Browsers tell us about an install in two different ways:
 *  - Chromium fires `appinstalled` right after the install prompt is accepted.
 *  - iOS Safari and Android Firefox never fire it, so the only signal is the
 *    next launch from the home-screen icon (`display-mode: standalone`).
 *
 * One localStorage flag makes both paths a single receipt per device, so a
 * Chromium install that later opens from its icon is never counted twice.
 *
 * Only the coarse `via` bucket travels — never a device id, user agent, install
 * date or anything else that could identify a reader.
 */

export const PWA_INSTALLED_FLAG = "preflight:pwa-installed-tracked";

/** How this device revealed that Preflight was installed. */
export type PwaInstallVia = "browser_prompt" | "homescreen_launch";

function readFlag(): boolean {
  try {
    return window.localStorage.getItem(PWA_INSTALLED_FLAG) === "1";
  } catch {
    // Storage can be blocked (private mode / quota). Reporting false keeps the
    // receipt working; the in-memory claim below still prevents same-tick dupes.
    return false;
  }
}

function writeFlag(): void {
  try {
    window.localStorage.setItem(PWA_INSTALLED_FLAG, "1");
  } catch {
    // The browser refuses to persist the claim; this launch is still counted once.
  }
}

let claimed = false;

/**
 * Queue `pwa_installed` at most once per device.
 *
 * Returns `true` only when this call actually claimed the receipt, so callers
 * can stay silent otherwise. The flag is written before the async Dexie write,
 * so a replayed prompt and its `appinstalled` can never double-count.
 */
export async function trackPwaInstalledOnce(via: PwaInstallVia): Promise<boolean> {
  if (typeof window === "undefined" || claimed || readFlag()) return false;

  claimed = true;
  writeFlag();
  await trackEvent("pwa_installed", { via });
  return true;
}

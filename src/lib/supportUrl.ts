/**
 * One optional support URL, resolved without touching the network.
 *
 * The value is baked into a self-hosted build through `VITE_SUPPORT_URL`, and
 * E2E can point a single page at a fixture through
 * `window.__PREFLIGHT_SUPPORT_URL__`. Only a plain `https://` URL is accepted:
 * anything else (an `http://` downgrade, a `javascript:` payload, an empty
 * string or a typo) hides the support UI entirely, so a malformed build value
 * can never become a link a traveller taps in a queue.
 *
 * This module deliberately imports nothing, so the pure-Node unit project can
 * prove the URL policy without a browser.
 */

export const SUPPORT_LINK_REL = "noopener noreferrer";

export function normalizeSupportUrl(raw: unknown): string | null {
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

export function resolveSupportUrl(): string | null {
  const runtime = (globalThis as Record<string, unknown>).__PREFLIGHT_SUPPORT_URL__;
  const raw =
    typeof runtime === "string" && runtime.trim()
      ? runtime
      : (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env
          ?.VITE_SUPPORT_URL;

  return normalizeSupportUrl(raw);
}

import { useCallback, useState, type MouseEvent } from "react";
import { trackEvent } from "./analytics";
import { queueLink } from "./edition";
import { useOnlineStatus } from "./useOnlineStatus";

/**
 * T18c-a — one optional "buy me a coffee" link, two quiet homes.
 *
 * The ⚙ sheet's About card and the End of Edition footer show the identical
 * link, so the resolve/queue behaviour lives here once. The value is resolved at
 * render time so a self-hosted build can bake in `VITE_SUPPORT_URL`, while E2E
 * can point a single page at a fixture URL through
 * `window.__PREFLIGHT_SUPPORT_URL__`. Anything that is not a plain http(s) URL
 * is ignored, so a malformed value can never become a `javascript:` link on a
 * page a traveller taps in a queue.
 */
export function resolveSupportUrl(): string | null {
  const runtime = (globalThis as Record<string, unknown>).__PREFLIGHT_SUPPORT_URL__;
  const raw =
    typeof runtime === "string" && runtime.trim()
      ? runtime.trim()
      : import.meta.env.VITE_SUPPORT_URL;

  if (typeof raw !== "string" || !raw.trim()) return null;

  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

type SupportSurface = "settings" | "colophon";

type SupportLinkState = {
  supportUrl: string | null;
  isOnline: boolean;
  message: string | null;
  onTap: (event: MouseEvent<HTMLAnchorElement>) => void;
};

/**
 * A tap in the air must not die as a broken link.
 *
 * Online the browser opens the link in a new tab. Offline the URL joins Read
 * After Landing, exactly like a story link tapped in the cabin reader — only the
 * URL, a fixed label, and its host (counts only) leave this hook. `surface` is a
 * fixed two-value label, never page content.
 */
export function useSupportLink(surface: SupportSurface): SupportLinkState {
  const supportUrl = resolveSupportUrl();
  const isOnline = useOnlineStatus();
  const [message, setMessage] = useState<string | null>(null);

  const onTap = useCallback(
    (event: MouseEvent<HTMLAnchorElement>) => {
      if (!supportUrl) return;

      void trackEvent("support_link_tapped", { online: isOnline, surface });

      if (isOnline) return;

      event.preventDefault();
      void queueLink({ url: supportUrl, title: "Support Preflight" }).then((saved) => {
        setMessage(
          saved
            ? "Saved to Read After Landing — it opens once you are back on Wi-Fi."
            : "This browser blocked the save. Try again once you are back online."
        );
      });
      let host = "unknown";
      try {
        host = new URL(supportUrl).host;
      } catch {
        // A malformed value was already filtered out above.
      }
      void trackEvent("offline_link_queued", { host });
    },
    [supportUrl, isOnline, surface]
  );

  return { supportUrl, isOnline, message, onTap };
}

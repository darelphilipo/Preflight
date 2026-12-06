import { useCallback, useState, type MouseEvent } from "react";
import { trackEvent } from "./analytics";
import { queueLink } from "./edition";
import { resolveSupportUrl } from "./supportUrl";
import { useOnlineStatus } from "./useOnlineStatus";

/**
 * T18c-a — one optional "buy me a coffee" link, two quiet homes.
 *
 * The ⚙ sheet's About card and the End of Edition footer show the identical
 * link, so the resolve/queue behaviour lives here once. `supportUrl.ts` owns the
 * URL policy (https only) and is re-exported here for the components that only
 * need the hook.
 */
export { resolveSupportUrl } from "./supportUrl";

export type SupportSurface = "settings" | "colophon";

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
            ? "Saved for later — it opens once you are back on Wi-Fi."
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

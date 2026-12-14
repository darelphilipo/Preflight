import { Coffee, Share2 } from "lucide-react";
import { useSharePreflight } from "../lib/share";
import { useSupportLink, type SupportSurface } from "../lib/support";
import { SUPPORT_LINK_REL } from "../lib/supportUrl";

/**
 * The one optional "Buy me a coffee" link, with "Share Preflight" beside it.
 *
 * The coffee link is a plain `<a>` — no iframe, no third-party script and no
 * hosted button image — so the app still works in airplane mode and the link
 * only leaves the device when a traveller chooses to open it. The Coffee icon
 * and the accent tokens make it adapt to Light (Cobalt), Sepia (Slate Teal) and
 * OLED Dark (Sky Blue) without a hardcoded yellow anywhere.
 *
 * `button` is the filled control used in Settings → About; `quiet` is the
 * one-line back-page prompt at the end of the edition. The coffee link returns
 * only when `VITE_SUPPORT_URL` is set to a valid `https://` URL (so the public
 * build stays a magazine and nothing else); the share control is always shown,
 * because passing the app on needs no account and no network.
 */

type SupportCoffeeLinkProps = {
  surface: SupportSurface;
  variant?: "button" | "quiet";
  /** Lead-in printed before the quiet link (defaults to "Enjoyed your flight?"). */
  prompt?: string;
  className?: string;
  /** When set, the content is wrapped in a `<footer>` with this test id. */
  containerTestId?: string;
};

const BUTTON_CLASS =
  "inline-flex min-h-11 items-center gap-1.5 rounded-full border border-accent bg-accent px-4 text-[0.8rem] font-semibold text-accent-ink transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

const QUIET_CLASS =
  "inline-flex min-h-11 items-center gap-1.5 align-middle text-[0.78rem] font-semibold text-accent underline decoration-line underline-offset-4 transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

const SHARE_BUTTON_CLASS =
  "inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-surface px-4 text-[0.8rem] font-semibold text-ink transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

const SHARE_QUIET_CLASS =
  "inline-flex min-h-11 items-center gap-1.5 align-middle text-[0.78rem] font-semibold text-ink underline decoration-line underline-offset-4 transition-colors hover:text-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

export default function SupportCoffeeLink({
  surface,
  variant = "button",
  prompt = "Enjoyed your flight?",
  className,
  containerTestId,
}: SupportCoffeeLinkProps) {
  const { supportUrl, message, onTap } = useSupportLink(surface);
  const share = useSharePreflight(surface);

  const quiet = variant === "quiet";
  const linkTestId = surface === "settings" ? "settings-support" : "edition-support-link";
  const statusTestId = surface === "settings" ? "settings-support-status" : "edition-support-status";
  const shareTestId = surface === "settings" ? "settings-share" : "edition-share";
  const shareStatusTestId =
    surface === "settings" ? "settings-share-status" : "edition-share-status";

  const shareControl = (
    <button
      type="button"
      data-testid={shareTestId}
      data-share-surface={surface}
      onClick={share.onShare}
      className={quiet ? SHARE_QUIET_CLASS : SHARE_BUTTON_CLASS}
    >
      <Share2
        className={quiet ? "size-3.5 text-accent" : "size-4 text-accent"}
        aria-hidden
      />
      Share Preflight
    </button>
  );

  const content = quiet ? (
    <>
      <p className="text-[0.78rem] leading-relaxed text-muted">
        {supportUrl ? (
          <>
            {prompt}{" "}
            <a
              href={supportUrl}
              target="_blank"
              rel={SUPPORT_LINK_REL}
              data-testid={linkTestId}
              data-support-surface={surface}
              onClick={onTap}
              className={QUIET_CLASS}
            >
              <Coffee className="size-3.5 text-accent" aria-hidden />
              Buy me a coffee
            </a>
            <span aria-hidden> · </span>
          </>
        ) : null}
        <span className="whitespace-nowrap">{shareControl}</span>
      </p>
    </>
  ) : (
    <div className="flex flex-wrap items-center gap-2">
      {supportUrl && (
        <a
          href={supportUrl}
          target="_blank"
          rel={SUPPORT_LINK_REL}
          data-testid={linkTestId}
          data-support-surface={surface}
          onClick={onTap}
          className={BUTTON_CLASS}
        >
          <Coffee className="size-4" aria-hidden />
          Buy me a coffee
        </a>
      )}
      {shareControl}
    </div>
  );

  const footnotes = (
    <>
      {message && (
        <p
          role="status"
          aria-live="polite"
          data-testid={statusTestId}
          className="mt-1 text-[0.75rem] leading-relaxed text-accent"
        >
          {message}
        </p>
      )}
      {share.message && (
        <p
          role="status"
          aria-live="polite"
          data-testid={shareStatusTestId}
          className="mt-1 text-[0.75rem] leading-relaxed text-accent"
        >
          {share.message}
        </p>
      )}
    </>
  );

  if (containerTestId) {
    return (
      <footer data-testid={containerTestId} className={className}>
        {content}
        {footnotes}
      </footer>
    );
  }

  return (
    <div className={className}>
      {content}
      {footnotes}
    </div>
  );
}

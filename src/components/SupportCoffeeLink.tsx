import { Coffee } from "lucide-react";
import { useSupportLink, type SupportSurface } from "../lib/support";
import { SUPPORT_LINK_REL } from "../lib/supportUrl";

/**
 * The one native "Buy me a coffee" link.
 *
 * It is a plain `<a>` — no iframe, no third-party script and no hosted button
 * image — so the app still works in airplane mode and the link only leaves the
 * device when a traveller chooses to open it. The Coffee icon and the accent
 * tokens make it adapt to Light (Cobalt), Sepia (Slate Teal) and OLED Dark (Sky
 * Blue) without a hardcoded yellow anywhere.
 *
 * `button` is the filled control used in Settings → About; `quiet` is the
 * one-line back-page prompt at the end of the edition. Both return `null` when
 * `VITE_SUPPORT_URL` is unset or not a valid `https://` URL, so the public
 * build stays a magazine and nothing else.
 */

type SupportCoffeeLinkProps = {
  surface: SupportSurface;
  variant?: "button" | "quiet";
  /** Lead-in printed before the quiet link (defaults to "Enjoyed your flight?"). */
  prompt?: string;
  className?: string;
  /** When set, the link is wrapped in a `<footer>` with this test id. */
  containerTestId?: string;
};

const BUTTON_CLASS =
  "inline-flex min-h-11 items-center gap-1.5 rounded-full border border-accent bg-accent px-4 text-[0.8rem] font-semibold text-accent-ink transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

const QUIET_CLASS =
  "inline-flex min-h-11 items-center gap-1.5 align-middle text-[0.78rem] font-semibold text-accent underline decoration-line underline-offset-4 transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

export default function SupportCoffeeLink({
  surface,
  variant = "button",
  prompt = "Enjoyed your flight?",
  className,
  containerTestId,
}: SupportCoffeeLinkProps) {
  const { supportUrl, message, onTap } = useSupportLink(surface);
  if (!supportUrl) return null;

  const quiet = variant === "quiet";
  const linkTestId = surface === "settings" ? "settings-support" : "edition-support-link";
  const statusTestId = surface === "settings" ? "settings-support-status" : "edition-support-status";

  const content = (
    <>
      {quiet ? (
        <p className="text-[0.78rem] leading-relaxed text-muted">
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
        </p>
      ) : (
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
    </>
  );

  if (containerTestId) {
    return (
      <footer data-testid={containerTestId} className={className}>
        {content}
      </footer>
    );
  }

  return <div className={className}>{content}</div>;
}

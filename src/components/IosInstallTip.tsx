import { useCallback, useEffect, useState } from "react";
import { Share, Smartphone } from "lucide-react";
import { getPreference, setPreference } from "../db/preflightDb";
import { trackEvent } from "../lib/analytics";
import { isIosSafariUserAgent, isStandaloneWebApp, shouldShowIosInstallTip } from "../lib/platform";

/**
 * T6b-c — the iOS "Add to Home Screen" persistence tip.
 *
 * iOS Safari can evict a website's IndexedDB and Cache Storage after about a
 * week without a visit, which would quietly delete a packed edition. Installing
 * the app to the home screen is the durable fix, so this card offers it — and
 * only offers it where it applies: iOS Safari, not already installed, not
 * already dismissed.
 *
 * It is shown in both the boarding card and the Saved tab, but it is one piece
 * of state: dismissing it in either place silences it everywhere, for good.
 */

type IosInstallTipProps = {
  /** Distinguishes the two mounts in tests (`preflight` / `saved`). */
  surface?: "preflight" | "saved";
};

export default function IosInstallTip({ surface = "preflight" }: IosInstallTipProps) {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let cancelled = false;

    // Cheap host check first: every non-iOS launch (the vast majority) never
    // touches IndexedDB for this card at all.
    if (!isIosSafariUserAgent(window.navigator.userAgent)) return;

    void getPreference("iosTipDismissed").then((dismissed) => {
      if (cancelled) return;
      setVisible(
        shouldShowIosInstallTip({
          userAgent: window.navigator.userAgent,
          standalone: isStandaloneWebApp(),
          dismissed,
        })
      );
    });

    return () => {
      cancelled = true;
    };
  }, []);

  const dismiss = useCallback(() => {
    setVisible(false);
    void setPreference("iosTipDismissed", true);
    // Counts only — never a device model, a Safari version or anything else
    // that could tell one traveller from another.
    void trackEvent("ios_tip_dismissed", { surface });
  }, [surface]);

  if (!visible) return null;

  return (
    <aside
      aria-labelledby={`ios-install-tip-heading-${surface}`}
      data-testid={`ios-install-tip-${surface}`}
      className="rounded-card border border-accent/30 bg-accent/5 p-4"
    >
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-surface text-accent">
          <Smartphone className="size-4" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <p
            id={`ios-install-tip-heading-${surface}`}
            className="font-serif text-[1.02rem] leading-snug font-semibold text-balance"
          >
            Keep your edition on the home screen
          </p>
          <p className="mt-1 text-[0.82rem] leading-relaxed text-muted">
            Safari can clear a site&rsquo;s storage after a week away. Tap{" "}
            <Share className="inline size-3.5 -translate-y-px" aria-hidden />{" "}
            <span className="font-semibold text-ink">Share</span>, then{" "}
            <span className="font-semibold text-ink">Add to Home Screen</span> so your packed
            edition is still there when you board.
          </p>
          {/* T15a: on a narrow iPhone the helper sentence beside the pill can
              squeeze it into "Got / it". The pill keeps a single crisp line
              (`whitespace-nowrap` + `shrink-0`) and the sentence wraps instead. */}
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            <button
              type="button"
              data-testid="dismiss-ios-tip"
              onClick={dismiss}
              className="inline-flex min-h-11 shrink-0 items-center rounded-full border border-ink bg-ink px-4 py-2 text-[0.78rem] font-semibold whitespace-nowrap text-canvas transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              Got it
            </button>
            <p className="min-w-0 text-[0.75rem] leading-relaxed text-muted">
              Shown once — never again after this.
            </p>
          </div>
        </div>
      </div>
    </aside>
  );
}

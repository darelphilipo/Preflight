import { useCallback, useEffect, useState } from "react";
import { MoreVertical, Share, Smartphone } from "lucide-react";
import { getPreference, setPreference } from "../db/preflightDb";
import { trackEvent } from "../lib/analytics";
import { promptInstall } from "../lib/installPrompt";
import {
  isAndroidUserAgent,
  isIosSafariUserAgent,
  isStandaloneWebApp,
  resolveInstallMode,
} from "../lib/platform";
import { useInstallPrompt } from "../lib/useInstallPrompt";

/**
 * T6b-c / Issue — the "keep your edition on the home screen" tip.
 *
 * iOS Safari can evict a website's IndexedDB and Cache Storage after about a
 * week without a visit, which would quietly delete a packed edition. Installing
 * the app to the home screen is the durable fix, so this card offers it — and
 * only offers it where it applies: iOS Safari (Share → Add to Home Screen),
 * Android with a captured `beforeinstallprompt` (one-tap **Install app**), or
 * Android without one (the ⋮ → **Add app to Home screen** line). It never shows
 * on iOS Chrome (which cannot install a PWA), on a browser with nothing to
 * offer, or once the app is already installed.
 *
 * It is shown in both the boarding card and the Saved tab, but it is one piece
 * of state: dismissing it in either place silences it everywhere, for good.
 */

type IosInstallTipProps = {
  /** Distinguishes the two mounts in tests (`preflight` / `saved`). */
  surface?: "preflight" | "saved";
};

export default function IosInstallTip({ surface = "preflight" }: IosInstallTipProps) {
  const { canPrompt, installed } = useInstallPrompt();
  const [visible, setVisible] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    let cancelled = false;

    // Cheap host check first: a browser with nothing installable to say (the
    // vast majority of desktop launches) never touches IndexedDB for this card.
    const userAgent = window.navigator.userAgent;
    const couldInstall =
      isIosSafariUserAgent(userAgent) || isAndroidUserAgent(userAgent) || canPrompt;
    if (!couldInstall) return;

    void getPreference("iosTipDismissed").then((stored) => {
      if (cancelled) return;
      setDismissed(stored === true);
      setVisible(true);
    });

    return () => {
      cancelled = true;
    };
  }, [canPrompt]);

  const dismiss = useCallback(() => {
    setVisible(false);
    setDismissed(true);
    void setPreference("iosTipDismissed", true);
    // Counts only — never a device model, a browser version or anything else
    // that could tell one traveller from another.
    void trackEvent("ios_tip_dismissed", { surface });
  }, [surface]);

  const install = useCallback(async () => {
    const outcome = await promptInstall();
    // The surface and the choice only — no browser name, no device.
    void trackEvent("install_prompt_clicked", { surface, outcome });
  }, [surface]);

  const mode = visible
    ? resolveInstallMode({
        userAgent: window.navigator.userAgent,
        standalone: isStandaloneWebApp(),
        installed,
        canPrompt,
      })
    : null;

  if (!visible || dismissed || !mode) return null;

  return (
    <aside
      aria-labelledby={`ios-install-tip-heading-${surface}`}
      data-testid={`ios-install-tip-${surface}`}
      data-install-mode={mode}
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
            {mode === "ios"
              ? "Keep your edition on the home screen"
              : "Install Preflight as an app"}
          </p>

          {mode === "ios" ? (
            <p className="mt-1 text-[0.82rem] leading-relaxed text-muted">
              Safari can clear a site&rsquo;s storage after a week away. Tap{" "}
              <Share className="inline size-3.5 -translate-y-px" aria-hidden />{" "}
              <span className="font-semibold text-ink">Share</span>, then{" "}
              <span className="font-semibold text-ink">Add to Home Screen</span> so your packed
              edition is still there when you board.
            </p>
          ) : mode === "prompt" ? (
            <p className="mt-1 text-[0.82rem] leading-relaxed text-muted">
              Your packed edition opens like an app — one tap from the home screen, and no
              browser tab to lose at the gate.
            </p>
          ) : (
            <p
              data-testid="install-manual-tip"
              className="mt-1 text-[0.82rem] leading-relaxed text-muted"
            >
              Tap{" "}
              <MoreVertical className="inline size-3.5 -translate-y-px" aria-hidden />{" "}
              <span className="font-semibold text-ink">⋮</span>, then{" "}
              <span className="font-semibold text-ink">Add app to Home screen</span> so your
              packed edition is one tap away.
            </p>
          )}

          {/* T15a: on a narrow iPhone the helper sentence beside the pill can
              squeeze it into "Got / it". The pill keeps a single crisp line
              (`whitespace-nowrap` + `shrink-0`) and the sentence wraps instead. */}
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            {mode === "prompt" && (
              <button
                type="button"
                data-testid="install-app"
                onClick={() => void install()}
                className="inline-flex min-h-11 shrink-0 items-center rounded-full border border-accent bg-accent px-4 py-2 text-[0.78rem] font-semibold whitespace-nowrap text-accent-ink transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                Install app
              </button>
            )}
            <button
              type="button"
              data-testid="dismiss-ios-tip"
              onClick={dismiss}
              className={`inline-flex min-h-11 shrink-0 items-center rounded-full border px-4 py-2 text-[0.78rem] font-semibold whitespace-nowrap transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                mode === "prompt"
                  ? "border-line bg-surface text-ink"
                  : "border-ink bg-ink text-canvas"
              }`}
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

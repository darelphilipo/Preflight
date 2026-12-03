import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { Coffee, ExternalLink, ShieldCheck, X } from "lucide-react";
import { isAnalyticsOptOut, setAnalyticsOptOut, trackEvent } from "../lib/analytics";
import { queueLink } from "../lib/edition";
import {
  setSimulatedOffline,
  useOnlineStatus,
  useSimulatedOffline,
} from "../lib/useOnlineStatus";
import { ThemeSwitcher } from "./ThemeSwitcher";
import ToggleRow from "./ToggleRow";

/**
 * T18a — one quiet home for appearance and "what is this app?".
 *
 * The header used to answer every settings question with three theme buttons
 * and nothing else, while the mission statement lived in the README. This sheet
 * is the home for T18: Appearance (the full three-way selector), Privacy (the
 * analytics switch and its explainer, moved out of `#saved`), Diagnostics (the
 * offline simulator, moved out of the boarding card), and About & Support — so
 * `#preflight` and `#saved` keep their focus without adding a fourth bottom tab.
 * Storage moves in next.
 */

/**
 * Optional support link.
 *
 * Resolved at render time so a self-hosted build can bake in
 * `VITE_SUPPORT_URL`, while E2E can point a single page at a fixture URL
 * through `window.__PREFLIGHT_SUPPORT_URL__`. Anything that is not a plain
 * http(s) URL is ignored, so a malformed value can never become a `javascript:`
 * link on a page a traveller taps in a queue.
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

type SettingsModalProps = {
  onClose: () => void;
};

export default function SettingsModal({ onClose }: SettingsModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);
  const isOnline = useOnlineStatus();
  const simulatedOffline = useSimulatedOffline();
  const [supportMessage, setSupportMessage] = useState<string | null>(null);
  // T18b-b: the analytics switch moved here with its explainer, so the Saved
  // tab stays a library and privacy has one discoverable home.
  const [optedOut, setOptedOut] = useState(false);
  const supportUrl = resolveSupportUrl();

  useEffect(() => {
    let cancelled = false;
    void isAnalyticsOptOut().then((value) => {
      if (!cancelled) setOptedOut(value);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  /**
   * Opting out is absolute, so the event is queued *before* the switch flips
   * (turning tracking on again is queued after, or it would be dropped).
   */
  const toggleOptOut = useCallback(async () => {
    const next = !optedOut;

    if (next) await trackEvent("analytics_optout_changed", { optedOut: true });
    await setAnalyticsOptOut(next);
    if (!next) void trackEvent("analytics_optout_changed", { optedOut: false });

    setOptedOut(next);
  }, [optedOut]);

  /**
   * T18b-c — the simulator moved here from the boarding card.
   *
   * The override is still in memory only (`src/lib/useOnlineStatus.ts`), and the
   * event is queued after the switch flips so it is itself marked offline —
   * exactly how the app records real airplane-mode usage.
   */
  const handleSimulateOffline = useCallback(() => {
    const next = !simulatedOffline;
    setSimulatedOffline(next);
    void trackEvent("offline_simulated", { enabled: next });
  }, [simulatedOffline]);

  // Focus enters the sheet and comes home to the ⚙ that opened it, so a
  // keyboard traveller is never dropped at the top of the document.
  useEffect(() => {
    restoreFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();

    return () => restoreFocus.current?.focus?.();
  }, []);

  // Escape closes; Tab stays inside the sheet (same contract as Wind Down).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;

      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], input:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      );
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  // The sheet sits over a scrollable page; lock the page behind it and restore
  // whatever inline value was there before (a token override may have set it).
  useEffect(() => {
    const body = document.body;
    const previousOverflow = body.style.overflow;
    body.style.overflow = "hidden";
    return () => {
      body.style.overflow = previousOverflow;
    };
  }, []);

  /**
   * A support tap in the air must not die as a broken link.
   *
   * Online the browser opens it in a new tab. Offline the URL joins Read After
   * Landing, exactly like a story link tapped in the cabin reader — only the
   * URL, a fixed label, and its host (counts only) leave this component.
   */
  const handleSupportTap = useCallback(
    (event: MouseEvent<HTMLAnchorElement>) => {
      if (!supportUrl) return;

      void trackEvent("support_link_tapped", { online: isOnline });

      if (isOnline) return;

      event.preventDefault();
      void queueLink({ url: supportUrl, title: "Support Preflight" }).then((saved) => {
        setSupportMessage(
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
    [supportUrl, isOnline]
  );

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      {/* Backdrop: one tap anywhere outside the sheet closes it. */}
      <div
        aria-hidden
        data-testid="settings-backdrop"
        onClick={onClose}
        className="absolute inset-0 bg-ink/40 backdrop-blur-sm"
      />

      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-heading"
        data-testid="settings-modal"
        className="relative max-h-[88dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl border border-line bg-surface px-5 pt-4 pb-[calc(env(safe-area-inset-bottom,0px)+1.25rem)] shadow-[0_-18px_50px_-24px_rgba(0,0,0,0.55)] sm:mx-6 sm:rounded-card"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="settings-heading" className="font-serif text-[1.25rem] font-semibold">
              Settings &amp; About
            </h2>
            <p className="mt-1 text-[0.78rem] leading-relaxed text-muted">
              Appearance, privacy and the one thing this app is for.
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            data-testid="settings-close"
            aria-label="Close settings"
            onClick={onClose}
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-full border border-line bg-surface text-ink transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>

        {/* Appearance ---------------------------------------------------- */}
        <section aria-labelledby="settings-appearance-heading" className="mt-5">
          <h3
            id="settings-appearance-heading"
            className="text-[0.75rem] font-semibold uppercase tracking-[0.16em] text-muted"
          >
            Appearance
          </h3>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-surface-2/60 px-3 py-2">
            <div className="min-w-0">
              <p className="text-sm font-semibold">Reading theme</p>
              <p className="mt-0.5 text-[0.78rem] leading-relaxed text-muted">
                Applies instantly on every screen.
              </p>
            </div>
            <ThemeSwitcher />
          </div>
        </section>

        {/* Privacy -------------------------------------------------------- */}
        <section aria-labelledby="settings-privacy-heading" className="mt-5">
          <h3
            id="settings-privacy-heading"
            className="text-[0.75rem] font-semibold uppercase tracking-[0.16em] text-muted"
          >
            Privacy
          </h3>
          <div className="mt-2 rounded-2xl border border-line bg-surface p-4">
            <div className="flex items-start gap-3">
              <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-surface-2 text-accent">
                <ShieldCheck className="size-4" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold">Anonymous analytics</p>
                <p className="mt-0.5 text-[0.78rem] leading-relaxed text-muted">
                  Off by choice, counted on this device, and never tied to you.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={!optedOut}
                aria-label="Anonymous analytics"
                data-testid="analytics-optout"
                onClick={() => void toggleOptOut()}
                className="relative grid size-11 shrink-0 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <span
                  aria-hidden
                  className={`relative h-6 w-11 rounded-full transition-colors ${
                    optedOut ? "bg-line" : "bg-accent"
                  }`}
                >
                  <span
                    className={`absolute top-0.5 size-5 rounded-full bg-canvas transition-transform ${
                      optedOut ? "left-0.5" : "left-[1.375rem]"
                    }`}
                  />
                </span>
              </button>
            </div>

            <div className="mt-3 space-y-2 text-[0.78rem] leading-relaxed text-muted">
              <div data-testid="analytics-sent">
                <p className="font-semibold text-ink">Counted, never quoted</p>
                <p>
                  Chapters packed, stories opened, minutes read, images verified, and the
                  text size or theme you chose — plain numbers and buckets.
                </p>
              </div>
              <div data-testid="analytics-never-sent">
                <p className="font-semibold text-ink">Never recorded</p>
                <p>
                  Story titles and quotes, your highlights and notes, search words, story
                  links, or anything that identifies you or this device.
                </p>
              </div>
              <p>
                Everything above stays on this device. Turn this off and nothing new is
                recorded at all.
              </p>
            </div>
          </div>
        </section>

        {/* Diagnostics ---------------------------------------------------- */}
        <section aria-labelledby="settings-diagnostics-heading" className="mt-5">
          <h3
            id="settings-diagnostics-heading"
            className="text-[0.75rem] font-semibold uppercase tracking-[0.16em] text-muted"
          >
            Diagnostics
          </h3>
          <div className="mt-2" data-testid="settings-diagnostics">
            <ToggleRow
              checked={simulatedOffline}
              label="Simulate offline"
              title="Simulate offline"
              description="Prove this edition works with the radios off — before you fly."
              rowTestId="simulate-offline-row"
              testId="simulate-offline"
              className="rounded-2xl border border-dashed border-line bg-surface"
              onChange={handleSimulateOffline}
            />
          </div>
          <p className="mt-2 text-[0.78rem] leading-relaxed text-muted">
            In-memory only: it resets on reload, so you can never get stuck in airplane
            mode.
          </p>
        </section>

        {/* About --------------------------------------------------------- */}
        <section aria-labelledby="settings-about-heading" className="mt-5">
          <h3
            id="settings-about-heading"
            className="text-[0.75rem] font-semibold uppercase tracking-[0.16em] text-muted"
          >
            About
          </h3>
          <div className="mt-2 rounded-2xl border border-line bg-surface p-4">
            <p className="flex items-start gap-2 text-sm font-semibold">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />
              100% free, ad-free, and fully offline
            </p>
            <p data-testid="settings-about-copy" className="mt-2 text-[0.82rem] leading-relaxed text-muted">
              Preflight packs a magazine into your browser on Wi-Fi, then reads with the
              radios off — no account, no backend, nothing to buy.
            </p>

            {supportUrl && (
              <a
                href={supportUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="settings-support"
                onClick={handleSupportTap}
                className="mt-3 inline-flex min-h-11 items-center gap-1.5 text-[0.82rem] font-semibold text-accent underline decoration-line underline-offset-4 transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                <Coffee className="size-4" aria-hidden />
                Buy me an airport coffee
                <ExternalLink className="size-3.5" aria-hidden />
              </a>
            )}

            {supportMessage && (
              <p
                role="status"
                aria-live="polite"
                data-testid="settings-support-status"
                className="mt-2 text-[0.78rem] leading-relaxed text-accent"
              >
                {supportMessage}
              </p>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

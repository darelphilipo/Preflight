import { useEffect, useState, useSyncExternalStore } from "react";
import { Check } from "lucide-react";
import { trackEvent } from "../lib/analytics";
import {
  getPhotoBackfillStatus,
  subscribePhotoBackfill,
  wakePhotoBackfill,
  type PhotoBackfillStatus,
} from "../lib/photoBackfill";
import { plural } from "../lib/format";
import type { ReadyToast } from "../lib/readyToast";
import { useOnlineStatus } from "../lib/useOnlineStatus";

/** How long the tick stays on the Read tab once everything is saved. */
const TICK_MS = 6_000;

export function usePhotoBackfill() {
  return useSyncExternalStore(subscribePhotoBackfill, getPhotoBackfillStatus);
}

const photos = (count: number) => `${count} ${plural(count, "photo", "photos")}`;

/** How it ended, naming what is missing and why. */
function doneText({ missed, noRoom }: PhotoBackfillStatus): string {
  const gone = missed - noRoom;
  const parts: string[] = [];
  if (noRoom > 0) parts.push(`No space left, so ${photos(noRoom)} ${plural(noRoom, "wasn’t", "weren’t")} saved`);
  if (gone > 0) {
    parts.push(
      noRoom > 0
        ? `${photos(gone)} ${plural(gone, "wasn’t", "weren’t")} available`
        : `Photos saved, except ${gone} that ${plural(gone, "wasn’t", "weren’t")} available`
    );
  }
  return parts.length > 0 ? parts.join(". ") : "All photos saved";
}

function lineText(status: PhotoBackfillStatus, online: boolean): string {
  const left = status.total - status.settled;
  if (status.phase === "done") return doneText(status);
  if (!online) return `${left} more ${plural(left, "photo", "photos")} will download when you’re online`;
  if (status.phase === "waiting" && status.trouble === "connection") {
    return `Weak connection, will retry · ${left} left`;
  }
  if (status.phase === "waiting" && status.trouble === "photos") {
    return `${photos(left)} didn’t load, will retry`;
  }
  return `Saving more photos · ${status.settled} of ${status.total} · keep the app open`;
}

/**
 * One quiet line about the photos still being saved.
 *
 * Once shown it stays until the screen is left, so the list under it does not
 * jump when the last photo lands.
 */
export default function PhotoBackfillLine() {
  const status = usePhotoBackfill();
  const online = useOnlineStatus();
  const [shown, setShown] = useState(false);
  const active = status.phase === "saving" || status.phase === "waiting";

  useEffect(() => {
    if (active) setShown(true);
  }, [active]);

  if (!active && !(shown && status.phase === "done")) return null;

  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-3 text-[0.78rem] leading-relaxed text-muted">
      <p data-testid="photo-backfill" data-phase={status.phase} className="tabular-nums">
        {lineText(status, online)}
      </p>
      {online && status.phase === "waiting" && status.trouble && (
        <button
          type="button"
          data-testid="photo-backfill-retry"
          onClick={() => {
            void trackEvent("load_retried", { surface: "photos" });
            wakePhotoBackfill();
          }}
          className="-my-3 inline-flex min-h-11 items-center font-semibold text-accent underline decoration-line underline-offset-4 transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          Try now
        </button>
      )}
    </div>
  );
}

/** A ring around the Read tab's icon while photos are saved, then a short tick. */
export function PhotoBackfillRing() {
  const { phase, settled, total } = usePhotoBackfill();
  const active = phase === "saving" || phase === "waiting";
  const [ticking, setTicking] = useState(false);
  const [wasActive, setWasActive] = useState(false);

  useEffect(() => {
    if (active) {
      setWasActive(true);
      return;
    }
    if (!wasActive) return;
    setWasActive(false);
    if (phase !== "done") return;
    setTicking(true);
  }, [active, phase, wasActive]);

  useEffect(() => {
    if (!ticking) return;
    const timer = window.setTimeout(() => setTicking(false), TICK_MS);
    return () => window.clearTimeout(timer);
  }, [ticking]);

  if (active) {
    const share = total > 0 ? settled / total : 0;
    return (
      <svg
        data-testid="nav-photo-ring"
        data-phase={phase}
        viewBox="0 0 28 28"
        className="pointer-events-none absolute -inset-1 size-7 -rotate-90"
        aria-hidden
      >
        <circle cx="14" cy="14" r="12.75" fill="none" strokeWidth="2" className="stroke-current opacity-25" />
        <circle
          cx="14"
          cy="14"
          r="12.75"
          fill="none"
          strokeWidth="2"
          strokeLinecap="round"
          pathLength={100}
          strokeDasharray={`${Math.max(4, share * 100)} 100`}
          className={phase === "saving" ? "stroke-accent-solid" : "stroke-muted"}
        />
      </svg>
    );
  }
  if (!ticking) return null;
  return (
    <span
      data-testid="nav-photo-tick"
      className="pointer-events-none absolute -top-2 -right-3.5 flex size-4 items-center justify-center rounded-full bg-accent-solid text-accent-solid-ink"
      aria-hidden
    >
      <Check className="size-3" strokeWidth={3} />
    </span>
  );
}

/** Tells a screen reader how it ended, whichever tab is open. */
export function PhotoBackfillAnnouncer() {
  const status = usePhotoBackfill();
  return (
    <p className="sr-only" aria-live="polite" data-testid="photo-backfill-announcer">
      {status.phase === "done" ? doneText(status) : ""}
    </p>
  );
}

/** The message after a download, without the photo part once those are saved. */
export function ReadyToastText({ toast }: { toast: ReadyToast }) {
  const { phase } = usePhotoBackfill();
  return (
    <>
      {toast.message}
      {phase === "done" ? "" : toast.whileSaving}
    </>
  );
}

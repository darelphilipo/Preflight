import { useEffect, useState, useSyncExternalStore } from "react";
import { getPhotoBackfillStatus, subscribePhotoBackfill } from "../lib/photoBackfill";
import { plural } from "../lib/format";
import { useOnlineStatus } from "../lib/useOnlineStatus";

export function usePhotoBackfill() {
  return useSyncExternalStore(subscribePhotoBackfill, getPhotoBackfillStatus);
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

  const left = status.total - status.settled;
  const text =
    status.phase === "done"
      ? status.missed > 0
        ? `Photos saved, except ${status.missed} that ${plural(status.missed, "wasn’t", "weren’t")} available`
        : "All photos saved"
      : online
        ? `Saving more photos · ${status.settled} of ${status.total}`
        : `${left} more ${plural(left, "photo", "photos")} will download when you’re online`;

  return (
    <p
      data-testid="photo-backfill"
      data-phase={status.phase}
      className="mt-1 text-[0.78rem] leading-relaxed text-muted tabular-nums"
    >
      {text}
    </p>
  );
}

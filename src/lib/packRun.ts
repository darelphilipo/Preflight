import { packEdition, type PackOptions, type PackProgress, type PackResult } from "./flightPacker";
import { holdPhotoBackfill } from "./photoBackfill";

/**
 * The one download in progress, owned by the page rather than by a screen.
 *
 * A download keeps going after a tab change, but the boarding card unmounts.
 * Keeping the run here lets a returning card show the live progress and Cancel
 * instead of offering to start the same download a second time.
 */
export interface PackRun {
  controller: AbortController;
  promise: Promise<PackResult>;
  /** The latest progress report, or `null` before the first one. */
  progress: PackProgress | null;
}

let activeRun: PackRun | null = null;
const listeners = new Set<(progress: PackProgress) => void>();

export function getPackRun(): PackRun | null {
  return activeRun;
}

/** Start a download, or return the one already running. */
export function startPackRun(
  options: Omit<PackOptions, "signal" | "onProgress">
): PackRun {
  if (activeRun) return activeRun;

  const controller = new AbortController();
  let latest: PackProgress | null = null;
  const run: PackRun = {
    controller,
    get progress() {
      return latest;
    },
    promise: holdPhotoBackfill().then((release) =>
      packEdition({
        ...options,
        signal: controller.signal,
        onProgress: (progress) => {
          latest = progress;
          for (const listener of [...listeners]) listener(progress);
        },
      }).finally(() => {
        activeRun = null;
        release();
      })
    ),
  };

  activeRun = run;
  return run;
}

export function subscribePackProgress(
  listener: (progress: PackProgress) => void
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

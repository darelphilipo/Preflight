/**
 * Issue — post-download handoff toast.
 *
 * When a user-initiated download finishes, the boarding card hands straight
 * over to `#read`. This tiny module-level slot carries the one confirmation
 * line across that unmount/mount boundary for a few seconds, then forgets it —
 * no storage, no identifiers, no state left behind on a cold boot.
 */
export const READY_TOAST_MS = 5_000;
/** Long enough to read the second sentence too. */
export const LONG_READY_TOAST_MS = 9_000;

export interface ReadyToast {
  message: string;
  /** Said only while photos are still being saved, so it never goes stale. */
  whileSaving?: string;
}

let currentToast: ReadyToast | null = null;
let clearTimer: number | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function announceReadyToast(toast: ReadyToast, durationMs = READY_TOAST_MS): void {
  currentToast = toast;

  if (typeof window !== "undefined") {
    if (clearTimer !== null) window.clearTimeout(clearTimer);
    clearTimer = window.setTimeout(() => {
      clearTimer = null;
      currentToast = null;
      emit();
    }, durationMs);
  }

  emit();
}

export function clearReadyToast(): void {
  if (clearTimer !== null && typeof window !== "undefined") {
    window.clearTimeout(clearTimer);
    clearTimer = null;
  }
  if (currentToast === null) return;
  currentToast = null;
  emit();
}

export function subscribeReadyToast(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function readReadyToast(): ReadyToast | null {
  return currentToast;
}

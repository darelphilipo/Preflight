import { useSyncExternalStore } from "react";
import { getInstallPromptSnapshot, subscribeInstallPrompt } from "./installPrompt";

/**
 * Read the captured install offer as React state.
 *
 * The snapshot object is cached in `installPrompt.ts`, so `useSyncExternalStore`
 * only re-renders when the offer actually changes (captured, consumed or the app
 * reported installed) — never on every render.
 */
export function useInstallPrompt() {
  return useSyncExternalStore(
    subscribeInstallPrompt,
    getInstallPromptSnapshot,
    getInstallPromptSnapshot
  );
}

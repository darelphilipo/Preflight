import { useCallback, useEffect, useSyncExternalStore } from "react";
import { applyTheme, readStoredTheme, storeTheme, type Theme } from "./theme";

/**
 * One theme for the whole app.
 *
 * T5 added a second theme control (inside the reader's bottom bar), so the
 * theme can no longer live in a per-component `useState`: flipping the cabin
 * light in the reader would leave the header switcher showing the old one. This
 * is the same module-level `useSyncExternalStore` pattern as the connectivity
 * store — the snapshot is a plain string, so React never loops.
 */

type Listener = () => void;

const listeners = new Set<Listener>();
let current: Theme | null = null;

function getSnapshot(): Theme {
  if (current === null) current = readStoredTheme();
  return current;
}

function getServerSnapshot(): Theme {
  return "light";
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setThemeValue(next: Theme): void {
  if (getSnapshot() === next) return;
  current = next;
  storeTheme(next);
  applyTheme(next);
  for (const listener of listeners) listener();
}

export function useTheme() {
  const theme = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  // Applying is an effect, not part of the snapshot: the snapshot must stay a
  // pure read so React's render pass never touches the DOM.
  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const setTheme = useCallback((next: Theme) => setThemeValue(next), []);

  return { theme, setTheme };
}

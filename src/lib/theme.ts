export const THEMES = ["light", "sepia", "oled"] as const;

export type Theme = (typeof THEMES)[number];

export const THEME_STORAGE_KEY = "preflight:theme";

const THEME_META_COLOR: Record<Theme, string> = {
  light: "#f7f8fa",
  sepia: "#f1e7d3",
  oled: "#000000",
};

export function isTheme(value: unknown): value is Theme {
  return typeof value === "string" && (THEMES as readonly string[]).includes(value);
}

/**
 * Issue fix — a first visit follows the device, not a hardcoded warm light.
 *
 * Before this, a traveller whose phone was already in dark mode got a bright
 * cream page at night until they found the theme control. With no explicit
 * choice stored, the OS preference decides: dark → Cabin Night (OLED), light →
 * Daylight Paper. Once a theme control is tapped, the choice is persisted and
 * this preference is never consulted again.
 */
export function prefersDarkScheme(): boolean {
  try {
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
  } catch {
    return false;
  }
}

export function readStoredTheme(): Theme {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (isTheme(stored)) return stored;
  } catch {
    // Storage can be blocked (private mode / quota) — fall through to the OS.
  }

  return prefersDarkScheme() ? "oled" : "light";
}

export function storeTheme(theme: Theme): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Storage can be blocked (private mode / quota) — the in-memory theme still applies.
  }
}

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute("content", THEME_META_COLOR[theme]);
}

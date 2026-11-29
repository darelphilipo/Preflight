export const THEMES = ["light", "sepia", "oled"] as const;

export type Theme = (typeof THEMES)[number];

export const THEME_STORAGE_KEY = "preflight:theme";

const THEME_META_COLOR: Record<Theme, string> = {
  light: "#f6f3ec",
  sepia: "#f0e5d0",
  oled: "#000000",
};

export function isTheme(value: unknown): value is Theme {
  return typeof value === "string" && (THEMES as readonly string[]).includes(value);
}

export function readStoredTheme(): Theme {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isTheme(stored) ? stored : "light";
  } catch {
    return "light";
  }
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

import { useCallback, useEffect, useState } from "react";
import { applyTheme, readStoredTheme, storeTheme, type Theme } from "./theme";

export function useTheme() {
  const [theme, setThemeState] = useState<Theme>(readStoredTheme);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  const setTheme = useCallback((next: Theme) => {
    setThemeState(next);
    storeTheme(next);
  }, []);

  return { theme, setTheme };
}

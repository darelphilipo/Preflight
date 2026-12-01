import { Coffee, MoonStar, Sun, type LucideIcon } from "lucide-react";
import type { Theme } from "../lib/theme";
import { useTheme } from "../lib/useTheme";
import { trackEvent } from "../lib/analytics";

const OPTIONS: { id: Theme; label: string; icon: LucideIcon }[] = [
  { id: "light", label: "Light", icon: Sun },
  { id: "sepia", label: "Sepia", icon: Coffee },
  { id: "oled", label: "Cabin dim", icon: MoonStar },
];

export function ThemeSwitcher() {
  const { theme, setTheme } = useTheme();

  return (
    <div
      role="group"
      aria-label="Reading theme"
      className="flex items-center gap-1 rounded-full border border-line bg-surface p-1"
    >
      {OPTIONS.map(({ id, label, icon: Icon }) => {
        const isActive = theme === id;
        return (
          <button
            key={id}
            type="button"
            onClick={() => {
              if (id === theme) return;
              setTheme(id);
              void trackEvent("theme_changed", { theme: id, previousTheme: theme });
            }}
            aria-pressed={isActive}
            aria-label={`${label} theme`}
            title={`${label} theme`}
            className={`grid size-11 place-items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent md:size-10 ${
              isActive
                ? "bg-accent-solid text-accent-solid-ink shadow-sm"
                : "text-muted hover:bg-surface-2 hover:text-ink"
            }`}
          >
            <Icon className="size-3.5" strokeWidth={2.2} aria-hidden />
          </button>
        );
      })}
    </div>
  );
}

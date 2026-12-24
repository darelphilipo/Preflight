import { useEffect, useState } from "react";
import { Coffee, MoonStar, Sun, type LucideIcon } from "lucide-react";
import type { Theme } from "../lib/theme";
import { useTheme } from "../lib/useTheme";
import { trackEvent } from "../lib/analytics";

const OPTIONS: { id: Theme; label: string; icon: LucideIcon }[] = [
  { id: "light", label: "Light", icon: Sun },
  { id: "sepia", label: "Sepia", icon: Coffee },
  { id: "oled", label: "Dark", icon: MoonStar },
];

/**
 * T18b — the header's one-tap theme cycler.
 *
 * Three 44px buttons ate most of the header's width on a 390px phone, so the
 * top bar now carries a single control that walks `Light → Sepia → Dark`
 * and wraps. The icon and the accessible name both state the *current* theme
 * and what the next tap will do, so the cycle is discoverable without a legend.
 * The full three-way selector still lives in the ⚙ sheet for a direct pick,
 * where each icon also carries its one-word name so nobody has to guess what a
 * coffee cup means.
 */
export function ThemeCycler() {
  const { theme, setTheme } = useTheme();
  const index = OPTIONS.findIndex((option) => option.id === theme);
  const current = OPTIONS[index >= 0 ? index : 0];
  const next = OPTIONS[(Math.max(index, 0) + 1) % OPTIONS.length];
  const Icon = current.icon;

  return (
    <button
      type="button"
      data-testid="theme-cycle"
      data-theme-state={theme}
      aria-label={`Reading theme: ${current.label}. Switch to ${next.label}`}
      title={`Reading theme: ${current.label} — tap for ${next.label}`}
      onClick={() => {
        setTheme(next.id);
        void trackEvent("theme_changed", { theme: next.id, previousTheme: theme });
      }}
      className="grid size-11 place-items-center rounded-full bg-accent-solid text-accent-solid-ink shadow-sm transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      <Icon className="size-4" strokeWidth={2.2} aria-hidden />
    </button>
  );
}

export function ThemeSwitcher() {
  const { theme, setTheme } = useTheme();
  // Issue fix — the app's theme is applied imperatively the moment a button is
  // tapped, but React commits the subscribed snapshot on the next render. On a
  // slow device that left the filled "selected" ring on the *previous* theme
  // until the next tap. Mirror the tap locally so the ring follows the finger,
  // then reconcile with the shared store whenever it settles.
  const [selected, setSelected] = useState<Theme>(theme);

  useEffect(() => {
    setSelected(theme);
  }, [theme]);

  return (
    <div
      role="group"
      aria-label="Reading theme"
      data-active-theme={selected}
      className="flex w-full items-center gap-1 rounded-full border border-line bg-surface p-1 sm:w-auto"
    >
      {OPTIONS.map(({ id, label, icon: Icon }) => {
        const isActive = selected === id;
        return (
          <button
            key={id}
            type="button"
            data-theme-id={id}
            onClick={() => {
              setSelected(id);
              if (id === theme) return;
              setTheme(id);
              void trackEvent("theme_changed", { theme: id, previousTheme: theme });
            }}
            aria-pressed={isActive}
            aria-label={`${label} theme`}
            title={`${label} theme`}
            className={`flex min-h-11 min-w-11 flex-1 flex-col items-center justify-center gap-0.5 rounded-full px-2 py-1 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:flex-none ${
              isActive
                ? "bg-accent-solid text-accent-solid-ink shadow-sm"
                : "text-muted hover:bg-surface-2 hover:text-ink"
            }`}
          >
            <Icon className="size-3.5" strokeWidth={2.2} aria-hidden />
            {/* One plain word under the icon: a moon or a coffee cup alone is a
                riddle for a first-time reader. */}
            <span aria-hidden className="text-[0.75rem] leading-none font-semibold">
              {label}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * T5c — pure WCAG 2.1 contrast maths.
 *
 * The three cabin themes are just CSS variables, so the only honest way to
 * prove "muted text is readable" is to compute the ratio from the colours that
 * are actually painted. This module is deliberately DOM-free and React-free:
 * `e2e/theme-contrast.spec.ts` parses `src/index.css` with it, and the same
 * functions grade the *computed* colours the browser reports on both viewports.
 *
 * Colours are accepted in the two shapes that appear in practice: hex literals
 * from the stylesheet (`#5a626e`, `#abc`) and `rgb()/rgba()` strings from
 * `getComputedStyle()`.
 */

export type Rgb = {
  /** Red, 0–255. */
  r: number;
  /** Green, 0–255. */
  g: number;
  /** Blue, 0–255. */
  b: number;
  /** Alpha, 0–1. Kept so a translucent layer can be composited first. */
  a: number;
};

/** WCAG 2.1 AA for normal-size text (the floor this app targets everywhere). */
export const WCAG_AA_NORMAL = 4.5;

/** WCAG 2.1 AA for large text (≥ 18.66px bold or ≥ 24px). */
export const WCAG_AA_LARGE = 3;

/** The minimum legible micro-label size, in CSS pixels (0.75rem at 16px). */
export const MIN_MICRO_LABEL_PX = 12;

function clampChannel(value: number): number {
  return Math.min(255, Math.max(0, value));
}

function clampAlpha(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * Parse a hex or `rgb()` / `rgba()` colour.
 *
 * Returns `null` for anything else — an unparseable colour must fail loudly in
 * a test rather than silently scoring 0:1 (which would look like a real miss).
 */
export function parseColor(input: string): Rgb | null {
  const value = input.trim().toLowerCase();

  if (value.startsWith("#")) {
    const hex = value.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const [r, g, b, a] = hex.split("").map((part) => parseInt(part + part, 16));
      if ([r, g, b].some((channel) => Number.isNaN(channel))) return null;
      return { r, g, b, a: a === undefined ? 1 : clampAlpha(a / 255) };
    }
    if (hex.length === 6 || hex.length === 8) {
      const parts = hex.match(/../g) ?? [];
      const [r, g, b, a] = parts.map((part) => parseInt(part, 16));
      if ([r, g, b].some((channel) => Number.isNaN(channel))) return null;
      return { r, g, b, a: a === undefined ? 1 : clampAlpha(a / 255) };
    }
    return null;
  }

  const match = value.match(/^rgba?\(([^)]+)\)$/);
  if (!match) return null;

  const parts = match[1]
    .split(/[\s,/]+/)
    .filter(Boolean)
    .map((part) => Number.parseFloat(part));
  if (parts.length < 3 || parts.slice(0, 3).some((part) => Number.isNaN(part))) return null;

  return {
    r: clampChannel(parts[0]),
    g: clampChannel(parts[1]),
    b: clampChannel(parts[2]),
    a: parts[3] === undefined || Number.isNaN(parts[3]) ? 1 : clampAlpha(parts[3]),
  };
}

/** WCAG relative luminance of an opaque colour (0 = black, 1 = white). */
export function relativeLuminance(color: string | Rgb): number | null {
  const rgb = typeof color === "string" ? parseColor(color) : color;
  if (!rgb) return null;

  const [r, g, b] = [rgb.r, rgb.g, rgb.b].map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });

  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * WCAG contrast ratio between two colours, from 1:1 to 21:1.
 *
 * Alpha is ignored on purpose: callers must composite a translucent layer first
 * (see `compositeOver`) so the score describes what a traveller really sees.
 */
export function contrastRatio(foreground: string | Rgb, background: string | Rgb): number | null {
  const fg = relativeLuminance(foreground);
  const bg = relativeLuminance(background);
  if (fg === null || bg === null) return null;

  const lighter = Math.max(fg, bg);
  const darker = Math.min(fg, bg);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Does this pair clear WCAG 2.1 AA? Defaults to the normal-text floor. */
export function meetsWcagAA(
  foreground: string | Rgb,
  background: string | Rgb,
  options: { large?: boolean } = {}
): boolean {
  const ratio = contrastRatio(foreground, background);
  if (ratio === null) return false;
  return ratio >= (options.large ? WCAG_AA_LARGE : WCAG_AA_NORMAL);
}

/**
 * Paint `top` over `bottom`, returning an opaque colour.
 *
 * The boarding card stacks translucent surfaces over the canvas, and a muted
 * label inherits whichever one is behind it. Compositing the real stack is what
 * keeps the contrast score honest instead of flattering a colour that never
 * appears alone on screen.
 */
export function compositeOver(top: string | Rgb, bottom: string | Rgb): Rgb {
  const upper = typeof top === "string" ? parseColor(top) : top;
  const lower = typeof bottom === "string" ? parseColor(bottom) : bottom;
  if (!upper || !lower) throw new Error("compositeOver() needs two parseable colours");

  const alpha = clampAlpha(upper.a);
  // The backdrop is opaque by contract: `flattenBackgroundChain()` always starts
  // from the page canvas, and a half-transparent leaf would otherwise need a
  // third colour nobody can name.
  const base = { ...lower, a: 1 };

  return {
    r: upper.r * alpha + base.r * (1 - alpha),
    g: upper.g * alpha + base.g * (1 - alpha),
    b: upper.b * alpha + base.b * (1 - alpha),
    a: 1,
  };
}

/**
 * Fold a background chain (nearest layer first, page canvas last) into the one
 * opaque colour a reader actually perceives.
 */
export function flattenBackgroundChain(layers: (string | Rgb)[]): Rgb {
  if (layers.length === 0) throw new Error("flattenBackgroundChain() needs at least one layer");

  // Walk from the furthest layer forward so each translucent layer lands on an
  // already-opaque backdrop. A transparent `html` therefore falls back to white
  // instead of being forced opaque black.
  return layers
    .slice()
    .reverse()
    .reduce<Rgb>((backdrop, layer) => {
      const parsed = typeof layer === "string" ? parseColor(layer) : layer;
      if (!parsed) throw new Error("flattenBackgroundChain() got an unparseable colour");
      if (parsed.a <= 0) return backdrop;
      return compositeOver(parsed, backdrop);
    }, { r: 255, g: 255, b: 255, a: 1 });
}

/** Render a ratio the way an audit report reads it: `5.56:1`. */
export function formatContrastRatio(ratio: number): string {
  return `${ratio.toFixed(2)}:1`;
}

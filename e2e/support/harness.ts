import { expect, type Page } from "@playwright/test";

/**
 * Shared E2E helpers.
 *
 * Every Preflight spec must run on BOTH the `mobile` (390x844) and `desktop`
 * (1280x800) Playwright projects, so anything viewport-agnostic belongs here
 * instead of being copy-pasted per spec.
 */

export type ShellErrors = {
  consoleErrors: string[];
  pageErrors: string[];
};

/** Start capturing console + uncaught errors. Attach BEFORE the first navigation. */
export function watchForErrors(page: Page): ShellErrors {
  const captured: ShellErrors = { consoleErrors: [], pageErrors: [] };

  page.on("console", (message) => {
    if (message.type() === "error") captured.consoleErrors.push(message.text());
  });

  page.on("pageerror", (error) => {
    captured.pageErrors.push(error.message);
  });

  return captured;
}

/**
 * Navigate to the app root.
 *
 * `baseURL` already includes the GitHub Pages sub-path (e.g. `/preflight/`), so
 * the relative `"./"` is required — an absolute `"/"` would silently drop the
 * base path and 404.
 */
export async function gotoApp(page: Page): Promise<void> {
  await page.goto("./", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
}

/** Assert the page did not throw: no uncaught exceptions and no console errors. */
export function expectNoErrors(errors: ShellErrors): void {
  expect(errors.pageErrors, "uncaught page errors").toEqual([]);
  expect(errors.consoleErrors, "console errors").toEqual([]);
}

/**
 * Assert the document is not wider than the viewport.
 *
 * Preflight is mobile-first and must never require horizontal panning. The
 * topic-chapter rail scrolls internally via `overflow-x-auto`, which must not
 * widen the document itself.
 */
export async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => ({
    viewport: window.innerWidth,
    widest: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
  }));

  expect(
    metrics.widest - metrics.viewport,
    `horizontal overflow: content is ${metrics.widest}px wide inside a ${metrics.viewport}px viewport`
  ).toBeLessThanOrEqual(1);
}

/** The three primary tabs, keyed by the label rendered in the bottom bar. */
export const TABS = [
  { label: "Pre-Flight", heading: "Pack a quiet corner of the internet." },
  { label: "Edition", heading: "Your magazine lands here." },
  { label: "Saved", heading: "Keep what stays with you." },
] as const;

/** Reading themes, keyed by the accessible name of the switcher button. */
export const THEMES = [
  { label: "Light", id: "light" },
  { label: "Sepia", id: "sepia" },
  { label: "Cabin dim", id: "oled" },
] as const;

import { type Page } from "@playwright/test";

/**
 * T14c — the programmatic accessibility audit.
 *
 * These helpers ask the *rendered* document the questions a screen reader would:
 * how many landmarks exist, does the heading outline ever skip a level, and does
 * every interactive control carry a name at all. They live here (not inline in
 * one spec) because the same questions are asked of every route and of each
 * overlay, and a second hand-written copy would drift.
 *
 * Deliberate boundaries:
 *  - A `role="dialog"` subtree is its own document. Its heading is excluded from
 *    the page outline (a modal story owns its own `h1`) and audited separately,
 *    so a reader never makes the Edition look like it has two `h1`s.
 *  - Text that is `aria-hidden`, inside an `[inert]` subtree, or has no painted
 *    box is skipped: it is decoration or off-screen chrome, exactly the rule the
 *    painted-label sweeps in `theme-contrast.spec.ts` already use.
 *  - Nothing here depends on a test id, so a future rename of a control cannot
 *    make the gate silently pass.
 */

export type Heading = { level: number; text: string };

export type StructureReport = {
  /** `<header>` elements that really map to the `banner` landmark. */
  banners: number;
  /** `<main>` / `role="main"` landmarks. */
  mains: number;
  /** `<nav>` / `role="navigation"` landmarks. */
  navigation: number;
  /** Every heading in `<main>` outside a dialog, in document order. */
  headings: Heading[];
  /** `h1` count in `<main>` outside a dialog. */
  h1Count: number;
  /** Human-readable outline violations (`h2 → h4 "Text"`). */
  skips: string[];
  /** `<img>` elements in `<main>` with no `alt` attribute at all. */
  unlabelledImages: string[];
};

export async function auditStructure(page: Page): Promise<StructureReport> {
  return page.evaluate(() => {
    const isHidden = (el: Element) =>
      Boolean(el.closest('[aria-hidden="true"]')) || Boolean(el.closest("[inert]"));

    const hasBox = (el: Element) => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const describe = (el: Element) =>
      `${el.tagName.toLowerCase()}${el.getAttribute("data-testid") ? `[${el.getAttribute("data-testid")}]` : ""}`;

    const main = document.querySelector("main");
    const scope = main ?? document.body;

    // HTML-AAM: a <header> is the `banner` landmark unless it is nested in
    // sectioning content (article / aside / nav / section).
    const banners = [...document.querySelectorAll("header")].filter(
      (el) => !el.closest("article, aside, nav, section")
    ).length;

    const mains = document.querySelectorAll('main, [role="main"]').length;
    const navigation = document.querySelectorAll('nav, [role="navigation"]').length;

    const headings = [...scope.querySelectorAll("h1, h2, h3, h4, h5, h6")]
      .filter((el) => !el.closest('[role="dialog"]') && !isHidden(el) && hasBox(el))
      .map((el) => ({
        level: Number(el.tagName.slice(1)),
        text: (el.textContent ?? "").replace(/\s+/g, " ").trim(),
      }));

    const skips: string[] = [];
    let previous = 1; // A route must open at h1; the h1Count check covers that.
    for (const heading of headings) {
      if (heading.level > previous + 1) {
        skips.push(`h${previous} → h${heading.level} "${heading.text}"`);
      }
      previous = heading.level;
    }

    const unlabelledImages = [...scope.querySelectorAll("img")]
      .filter((el) => !el.hasAttribute("alt"))
      .map(describe);

    return {
      banners,
      mains,
      navigation,
      headings,
      h1Count: headings.filter((heading) => heading.level === 1).length,
      skips,
      unlabelledImages,
    };
  });
}

export type UnnamedControl = {
  tag: string;
  testId: string | null;
  role: string | null;
  html: string;
};

/**
 * Every interactive control whose accessible name would be empty.
 *
 * The name computation mirrors the first rules of accname 1.1: `aria-label`,
 * then `aria-labelledby`, then a real `<label>`, then the control's own text.
 * An icon-only button that forgot its `aria-label` therefore reports `""` — the
 * exact bug this gate exists to catch.
 */
export async function findUnnamedControls(page: Page): Promise<UnnamedControl[]> {
  return page.evaluate(() => {
    const SELECTOR = [
      "button",
      "a[href]",
      "input:not([type='hidden'])",
      "select",
      "textarea",
      "[role='switch']",
      "[role='button']",
      "[role='link']",
      "[role='tab']",
      "[role='checkbox']",
      "[role='radio']",
    ].join(",");

    const visible = (el: Element) => {
      if (el.closest('[aria-hidden="true"]')) return false;
      if (el.closest("[inert]")) return false;
      if (el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true") return false;
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const textOf = (el: Element | null) =>
      (el?.textContent ?? "").replace(/\s+/g, " ").trim();

    const accessibleName = (el: Element): string => {
      const label = el.getAttribute("aria-label");
      if (label && label.trim()) return label.trim();

      const labelledBy = el.getAttribute("aria-labelledby");
      if (labelledBy) {
        const joined = labelledBy
          .split(/\s+/)
          .map((id) => textOf(document.getElementById(id)))
          .filter(Boolean)
          .join(" ");
        if (joined) return joined;
      }

      if (
        el instanceof HTMLInputElement ||
        el instanceof HTMLSelectElement ||
        el instanceof HTMLTextAreaElement
      ) {
        const fromLabels = [...(el.labels ?? [])].map((entry) => textOf(entry)).join(" ").trim();
        if (fromLabels) return fromLabels;
        const title = el.getAttribute("title");
        if (title && title.trim()) return title.trim();
      }

      const own = textOf(el);
      if (own) return own;

      const image = el.querySelector("img[alt]");
      const alt = image?.getAttribute("alt")?.trim();
      if (alt) return alt;

      const title = el.getAttribute("title");
      if (title && title.trim()) return title.trim();

      return "";
    };

    return [...document.querySelectorAll(SELECTOR)]
      .filter(visible)
      .filter((el) => accessibleName(el) === "")
      .map((el) => ({
        tag: el.tagName.toLowerCase(),
        testId: el.getAttribute("data-testid"),
        role: el.getAttribute("role"),
        html: el.outerHTML.slice(0, 160),
      }));
  });
}

/**
 * Does the element the traveller just tabbed to paint a visible focus ring?
 *
 * Preflight sets one global `:focus-visible` outline in `src/index.css`, so this
 * accepts either that outline or a Tailwind focus ring (a box-shadow) — a bare
 * `outline-none` with no replacement is what fails.
 */
export async function focusIsVisible(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return false;
    const style = getComputedStyle(el);
    const outline =
      style.outlineStyle !== "none" &&
      parseFloat(style.outlineWidth || "0") >= 1 &&
      style.outlineColor !== "transparent";
    const ring = style.boxShadow !== "none" && style.boxShadow.trim() !== "";
    return outline || ring;
  });
}

export type DialogFacts = {
  testId: string | null;
  name: string;
  modal: boolean;
  headings: Heading[];
  unnamedControls: UnnamedControl[];
};

/** Facts about the topmost open dialog: its name, its heading and its controls. */
export async function auditDialog(page: Page): Promise<DialogFacts | null> {
  return page.evaluate(() => {
    const dialogs = [...document.querySelectorAll('[role="dialog"]')];
    const dialog = dialogs.at(-1);
    if (!dialog) return null;

    const textOf = (el: Element | null) =>
      (el?.textContent ?? "").replace(/\s+/g, " ").trim();

    const name = (() => {
      const label = dialog.getAttribute("aria-label");
      if (label && label.trim()) return label.trim();
      const labelledBy = dialog.getAttribute("aria-labelledby") ?? "";
      return labelledBy
        .split(/\s+/)
        .map((id) => textOf(document.getElementById(id)))
        .filter(Boolean)
        .join(" ");
    })();

    const headings = [...dialog.querySelectorAll("h1, h2, h3, h4, h5, h6")]
      .filter((el) => !el.closest('[aria-hidden="true"]'))
      .map((el) => ({
        level: Number(el.tagName.slice(1)),
        text: textOf(el),
      }));

    const SELECTOR = "button, a[href], input:not([type='hidden']), select, textarea, [role='switch']";
    const unnamedControls = [...dialog.querySelectorAll(SELECTOR)]
      .filter((el) => {
        if (el.closest('[aria-hidden="true"]') || el.closest("[inert]")) return false;
        const style = getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden") return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      })
      .filter((el) => {
        const label = el.getAttribute("aria-label");
        if (label && label.trim()) return false;
        const labelledBy = el.getAttribute("aria-labelledby") ?? "";
        const fromIds = labelledBy
          .split(/\s+/)
          .map((id) => textOf(document.getElementById(id)))
          .join(" ")
          .trim();
        if (fromIds) return false;
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
          const fromLabels = [...(el.labels ?? [])].map((entry) => textOf(entry)).join(" ").trim();
          if (fromLabels) return false;
        }
        return textOf(el) === "";
      })
      .map((el) => ({
        tag: el.tagName.toLowerCase(),
        testId: el.getAttribute("data-testid"),
        role: el.getAttribute("role"),
        html: el.outerHTML.slice(0, 160),
      }));

    return {
      testId: dialog.getAttribute("data-testid"),
      name,
      modal: dialog.getAttribute("aria-modal") === "true",
      headings,
      unnamedControls,
    };
  });
}

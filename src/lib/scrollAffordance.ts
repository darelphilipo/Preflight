import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

/**
 * T5d-b — trailing-edge scroll affordance.
 *
 * A horizontally scrolling rail (the chapter pills) gives no visual signal that
 * more chapters live off-screen: the row simply ends at the viewport edge and
 * looks complete. This hook answers one question honestly — "is content still
 * hidden to the right?" — so a calm gradient can say so, and step aside once
 * the traveller reaches the end.
 *
 * The measurement itself is a pure function so the rule can be proven in Node
 * (and in a Playwright `expect.poll`) without a browser layout pass.
 */

/** Slack allowed before a rail counts as scrollable / at its end (sub-pixel rounding). */
export const RAIL_SCROLL_TOLERANCE_PX = 2;

export type RailMetrics = {
  scrollLeft: number;
  scrollWidth: number;
  clientWidth: number;
};

/**
 * `true` while the rail really overflows **and** its trailing edge still hides
 * content. A rail that fits entirely, or one scrolled to the very end, is `false`
 * — showing a fade there would promise chapters that are already on screen.
 */
export function hasHiddenTrailingContent({
  scrollLeft,
  scrollWidth,
  clientWidth,
}: RailMetrics): boolean {
  const overflow = scrollWidth - clientWidth;

  if (overflow <= RAIL_SCROLL_TOLERANCE_PX) return false;

  return scrollLeft + clientWidth < scrollWidth - RAIL_SCROLL_TOLERANCE_PX;
}

export type TrailingScrollHint<T extends HTMLElement> = {
  ref: RefObject<T | null>;
  showHint: boolean;
  /** Re-measure on demand (e.g. after a filter changes the pill count). */
  measure: () => void;
};

/**
 * Observe one horizontally scrolling element.
 *
 * `contentKey` is any cheap value that changes when the children change (pill
 * count, counts inside the pills). A `ResizeObserver` on the scroller only sees
 * the *box*, not the row growing inside it, so the key is what re-measures when
 * chapters arrive or a filter rewrites the labels.
 */
export function useTrailingScrollHint<T extends HTMLElement>(
  contentKey?: string | number
): TrailingScrollHint<T> {
  const ref = useRef<T | null>(null);
  const [showHint, setShowHint] = useState(false);

  const measure = useCallback(() => {
    const el = ref.current;

    if (!el) {
      setShowHint(false);
      return;
    }

    // Measure the real pill edge, not the scroll box.
    //
    // The rail carries a decorative trailing gutter (`px-5`), so `scrollWidth`
    // reports a few px of overflow even when every chapter is fully on screen.
    // Comparing the last pill's right edge with the visible right edge tells the
    // truth: a fade appears only when a pill is actually clipped, and it steps
    // aside as soon as the row reaches its end.
    const last = el.lastElementChild;
    if (last instanceof HTMLElement) {
      const railLeft = el.getBoundingClientRect().left;
      const contentRight = last.getBoundingClientRect().right - railLeft;

      setShowHint(
        hasHiddenTrailingContent({
          scrollLeft: 0,
          scrollWidth: contentRight,
          clientWidth: el.clientWidth,
        })
      );
      return;
    }

    setShowHint(hasHiddenTrailingContent(el));
  }, []);

  useEffect(() => {
    const el = ref.current;

    if (!el) {
      setShowHint(false);
      return;
    }

    // Measure after layout so widths are real, not the pre-paint zeros.
    const frame = typeof requestAnimationFrame === "function"
      ? requestAnimationFrame(measure)
      : null;

    measure();
    el.addEventListener("scroll", measure, { passive: true });

    let observer: ResizeObserver | null = null;

    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(measure);
      observer.observe(el);
    }

    window.addEventListener("resize", measure);

    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      el.removeEventListener("scroll", measure);
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [measure, contentKey]);

  return { ref, showHint, measure };
}

import { useEffect } from "react";

/**
 * Issue fix — no light scrollbar gutter beside a dark full-screen overlay.
 *
 * `html` carries `scrollbar-gutter: stable`, so on desktop the viewport keeps a
 * ~10–15px strip reserved for the page scrollbar. A `fixed inset-0` overlay that
 * does not own the root leaves that strip painted in the *page* colour, which
 * reads as a bright seam down the right edge of the photo lightbox, the
 * in-article `PICTURE` viewer and Wind Down.
 *
 * Locking the root (not just `body`) removes the scrollbar and its reserved
 * gutter, and the body padding keeps the page behind from jumping sideways when
 * the overlay closes. Every inline value is restored exactly on unmount.
 */
export function useViewportLock(active = true): void {
  useEffect(() => {
    if (!active) return;

    const root = document.documentElement;
    const body = document.body;
    const previousRootOverflow = root.style.overflow;
    const previousRootGutter = root.style.scrollbarGutter;
    const previousBodyOverflow = body.style.overflow;
    const previousPadding = body.style.paddingRight;
    const scrollbar = window.innerWidth - root.clientWidth;

    root.style.overflow = "hidden";
    // A `hidden` root is still a scroll container: without this reset the gutter
    // stays reserved and the fixed overlay stops short of the right edge.
    root.style.scrollbarGutter = "auto";
    body.style.overflow = "hidden";
    if (scrollbar > 0) body.style.paddingRight = `${scrollbar}px`;

    return () => {
      root.style.overflow = previousRootOverflow;
      root.style.scrollbarGutter = previousRootGutter;
      body.style.overflow = previousBodyOverflow;
      body.style.paddingRight = previousPadding;
    };
  }, [active]);
}

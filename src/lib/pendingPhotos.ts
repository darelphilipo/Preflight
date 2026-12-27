/**
 * Photos of a packed story that are not on the device yet.
 *
 * Their `src` is parked, so the reader shows a calm box instead of a broken
 * picture, and never downloads a photo that `photoBackfill.ts` is fetching.
 */
const PARKED = "data-pending-src";

/** The same body with the `src` of every photo in `pending` parked. */
export function parkPendingPhotos(html: string, pending: ReadonlySet<string>): string {
  if (pending.size === 0) return html;
  const body = new DOMParser().parseFromString(html, "text/html").body;
  body.querySelectorAll("img[src]").forEach((image) => {
    const src = image.getAttribute("src") ?? "";
    if (!pending.has(src)) return;
    image.setAttribute(PARKED, src);
    image.removeAttribute("src");
  });
  return body.innerHTML;
}

/** The photo's real size, or `null` when it cannot be shown. */
function measure(src: string): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    const probe = new Image();
    probe.onload = () => resolve({ width: probe.naturalWidth, height: probe.naturalHeight });
    probe.onerror = () => resolve(null);
    probe.src = src;
  });
}

/**
 * Change the body without moving the line being read.
 *
 * Safari does not correct for content that grows above the screen. Browsers that
 * do are told to leave this one to us, or it would be corrected twice.
 */
function keepPlace(scroller: HTMLElement, root: Element, change: () => void): void {
  const top = scroller.getBoundingClientRect().top;
  // A photo cut off by the top edge is not what is being read: the text under
  // it is, and that is what has to stay put while the photo grows.
  const reading = Array.from(root.children).find((block) => {
    const box = block.getBoundingClientRect();
    const growing = block.matches("[data-opening]") || block.querySelector("[data-opening]");
    return box.bottom > top && !(growing && box.top < top);
  });
  const before = reading?.getBoundingClientRect().top ?? 0;
  scroller.style.setProperty("overflow-anchor", "none");
  change();
  const moved = (reading?.getBoundingClientRect().top ?? 0) - before;
  if (Math.abs(moved) >= 1) scroller.scrollTop += moved;
  requestAnimationFrame(() => scroller.style.removeProperty("overflow-anchor"));
}

/** Show every parked photo that is no longer pending; returns how many could not be. */
export async function showSavedPhotos(
  root: Element,
  scroller: HTMLElement,
  pending: ReadonlySet<string>
): Promise<number> {
  const ready = Array.from(root.querySelectorAll(`img[${PARKED}]:not([data-opening])`)).filter(
    (image) => !pending.has(image.getAttribute(PARKED) ?? "")
  );
  if (ready.length === 0) return 0;
  for (const image of ready) image.setAttribute("data-opening", "");
  // Sized before it is shown, so its box is right from the first paint.
  const sizes = await Promise.all(
    ready.map((image) => measure(image.getAttribute(PARKED) ?? ""))
  );

  keepPlace(scroller, root, () => {
    ready.forEach((image, index) => {
      const size = sizes[index];
      if (size) {
        image.setAttribute("width", String(size.width));
        image.setAttribute("height", String(size.height));
      }
      image.setAttribute("src", image.getAttribute(PARKED) ?? "");
      image.removeAttribute(PARKED);
      image.removeAttribute("data-opening");
      makeZoomable(image);
    });
  });
  return sizes.filter((size) => size === null).length;
}

/** T16b — a packed picture is a keyboard-reachable zoom target, not touch-only. */
export function makeZoomable(image: Element): void {
  const alt = image.getAttribute("alt")?.trim();
  image.setAttribute("tabindex", "0");
  image.setAttribute("role", "button");
  image.setAttribute("aria-label", alt ? `Zoom picture: ${alt}` : "Zoom picture");
}

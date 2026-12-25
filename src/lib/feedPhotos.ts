import {
  IMAGE_PROMOTION_MAX_WIDTH_PX,
  MIN_IMAGE_WIDTH_PX,
  isPlaceholderImageUrl,
  resolveImageSource,
  withWpImageWidth,
  type ImageElementLike,
} from "../../scripts/image-source.mjs";
import { resolveRssProxyUrl } from "./customFeeds";

/**
 * One photo per story from the traveller's own feeds.
 *
 * The feed names a picture somewhere on the publisher's site; the proxy fetches
 * it, and the phone shrinks it to the size the magazine's own photos use before
 * it is stored. Which picture counts as "the" photo follows the same rules as
 * the catalog builder (`scripts/image-source.mjs`).
 */

/** The catalog pipeline's width and quality (`scripts/image-budget.mjs`). */
const PHOTO_MAX_WIDTH_PX = 840;
const PHOTO_QUALITY = 0.74;
/** Keeps one download well inside the proxy's limits; later stories stay text. */
export const MAX_FEED_PHOTOS = 150;
/** A typical shrunk photo, for the size estimate shown before a download. */
export const FEED_PHOTO_ESTIMATE_BYTES = 60_000;

const MEDIA_NAMESPACE = /search\.yahoo\.com\/mrss/i;
const PICTURE_EXTENSION = /\.(?:jpe?g|png|webp|gif|avif)(?:[?#]|$)/i;
/** Counters, avatars, emoji and share buttons that live in story markup. */
const NOT_A_PHOTO =
  /feedburner\.com\/~|feeds\.wordpress\.com|(?:pixel|stats)\.wp\.com|gravatar\.com|\/emoji\/|doubleclick\.net|\.svg(?:[?#]|$)/i;

export function isMediaElement(element: Element): boolean {
  return (
    MEDIA_NAMESPACE.test(element.namespaceURI ?? "") || /^media:/i.test(element.nodeName ?? "")
  );
}

function localName(element: Element): string {
  return (element.localName || element.nodeName).toLowerCase();
}

/** Publishers that put a small copy in the feed and the same photo beside it. */
function sharperUrl(url: string): string {
  const bbc = url
    .replace(/^(https?:\/\/ichef\.bbci\.co\.uk\/(?:ace\/(?:standard|ws)|news))\/\d+\//i, "$1/976/")
    .replace(/^(https?:\/\/ichef\.bbci\.co\.uk\/images\/ic)\/\d+x\d+\//i, "$1/960x540/");
  return withWpImageWidth(bbc, IMAGE_PROMOTION_MAX_WIDTH_PX);
}

function photoUrl(raw: string | null | undefined, base: string): string | null {
  const value = (raw ?? "").trim();
  if (isPlaceholderImageUrl(value)) return null;
  try {
    const url = new URL(value, base);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return NOT_A_PHOTO.test(url.href) ? null : url.href;
  } catch {
    return null;
  }
}

interface Candidate {
  url: string;
  /** Declared width, or 0 when the feed does not say. */
  width: number;
}

/** The widest copy that is not wastefully large, then any of unknown size. */
function sharpest(candidates: Candidate[]): string | null {
  const wide = candidates.filter(
    ({ width }) => width >= MIN_IMAGE_WIDTH_PX && width <= IMAGE_PROMOTION_MAX_WIDTH_PX
  );
  if (wide.length > 0) return wide.reduce((a, b) => (b.width > a.width ? b : a)).url;

  const unknown = candidates.find(({ width }) => width === 0);
  if (unknown) return unknown.url;

  const huge = candidates.filter(({ width }) => width > IMAGE_PROMOTION_MAX_WIDTH_PX);
  return huge.length > 0 ? huge.reduce((a, b) => (b.width < a.width ? b : a)).url : null;
}

function isPicture(element: Element, url: string): boolean {
  const medium = (element.getAttribute("medium") ?? "").toLowerCase();
  const type = (element.getAttribute("type") ?? "").toLowerCase();
  if (medium) return medium === "image";
  if (type && type !== "application/octet-stream") return type.startsWith("image/");
  return PICTURE_EXTENSION.test(url) || (isMediaElement(element) && type === "");
}

/** The story's main photo as its feed describes it, or `null` for a text story. */
export function feedPhotoUrl(item: Element, body: Document | null, base: string): string | null {
  const declared: Candidate[] = [];
  const enclosures: Candidate[] = [];
  const small: Candidate[] = [];

  for (const element of Array.from(item.getElementsByTagName("*"))) {
    const name = localName(element);
    const isMedia = isMediaElement(element);
    const rel = (element.getAttribute("rel") ?? "").toLowerCase();
    const raw =
      element.getAttribute("url") ??
      element.getAttribute("href") ??
      (name === "image" ? element.textContent : null);
    const url = photoUrl(raw, base);
    if (!url) continue;

    const width = Number.parseInt(element.getAttribute("width") ?? "", 10) || 0;
    if (isMedia && name === "content" && isPicture(element, url)) declared.push({ url, width });
    else if (isMedia && name === "thumbnail") small.push({ url, width });
    else if (name === "enclosure" || (name === "link" && rel === "enclosure")) {
      if (isPicture(element, url)) enclosures.push({ url, width: 0 });
    } else if (name === "image" && (element.hasAttribute("href") || PICTURE_EXTENSION.test(url))) {
      small.push({ url, width: 0 }); // itunes:image, or a plain <image> address
    }
  }

  const inBody: Candidate[] = [];
  for (const image of Array.from(body?.querySelectorAll("img") ?? [])) {
    const size = (name: string) => Number.parseInt(image.getAttribute(name) ?? "", 10) || 0;
    // A small declared size is an icon or a tracking pixel, not the photo.
    if ([size("width"), size("height")].some((value) => value > 0 && value < 100)) continue;
    const url = photoUrl(resolveImageSource(image as unknown as ImageElementLike), base);
    if (url) inBody.push({ url, width: 0 });
  }

  // A thumbnail that states a small width may still have a sharper sibling.
  const upgradable = small.map((candidate) =>
    sharperUrl(candidate.url) === candidate.url ? candidate : { ...candidate, width: 0 }
  );
  const best =
    sharpest(declared) ?? sharpest(enclosures) ?? sharpest(inBody) ?? sharpest(upgradable);
  return best && sharperUrl(best);
}

export function buildPhotoRequestUrl(proxyUrl: string, photo: string): string {
  return `${proxyUrl.trim().replace(/\/+$/, "")}/?image=${encodeURIComponent(photo)}`;
}

/** Where the proxy serves this photo, or `null` while no proxy is configured. */
export function feedPhotoRequestUrl(photo: string): string | null {
  const proxy = resolveRssProxyUrl();
  return proxy ? buildPhotoRequestUrl(proxy, photo) : null;
}

function encode(canvas: HTMLCanvasElement, type: string): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, PHOTO_QUALITY));
}

async function shrink(source: Blob): Promise<Blob | null> {
  const bitmap = await createImageBitmap(source);
  try {
    if (bitmap.width < MIN_IMAGE_WIDTH_PX) return null;

    const scale = Math.min(1, PHOTO_MAX_WIDTH_PX / bitmap.width);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.fillStyle = "#fff"; // JPEG has no transparency
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

    // Safari cannot write WebP and silently answers with a large PNG instead.
    const webp = await encode(canvas, "image/webp");
    return webp?.type === "image/webp" ? webp : await encode(canvas, "image/jpeg");
  } finally {
    bitmap.close();
  }
}

let shrinking: Promise<unknown> = Promise.resolve();

/**
 * Shrink a downloaded photo for offline use, or `null` when it is not a usable
 * picture. One at a time: a full-size photo takes a lot of memory once decoded.
 * Redrawing also drops hidden data such as where the photo was taken.
 */
export function shrinkFeedPhoto(source: Blob): Promise<Blob | null> {
  const result = shrinking.then(() => shrink(source)).catch(() => null);
  shrinking = result;
  return result;
}

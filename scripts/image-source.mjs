/**
 * Pure "which picture does this `<img>` really mean?" helpers.
 *
 * Lazy-loading publishers ship `src="data:image/gif;base64,R0lGOD…"` (a 1x1
 * placeholder) or a ~150px thumbnail in `src` and keep the real photograph in
 * `data-src` / `data-original` / `data-lazy-src` / a responsive
 * `srcset` (on the `<img>` or a sibling `<picture><source>`). Reading `src`
 * alone therefore packed blurry, stretched placeholders into the offline
 * edition.
 *
 * Everything here is side-effect free so `scripts/build-feeds.mjs` and
 * `e2e/image-budget.spec.ts` can share one ranking rule without a deploy.
 */

/** Biggest width descriptor we will promote, in source pixels. */
export const IMAGE_PROMOTION_MAX_WIDTH_PX = 1600;

/**
 * A picture narrower than this cannot fill a phone column without stretching,
 * so the builder rejects it (comics/visuals and the gallery opt out).
 */
export const MIN_IMAGE_WIDTH_PX = 280;

/** Lazy-original attributes, sharpest intent first. */
const PLAIN_URL_ATTRS = [
  "data-original",
  "data-hi-res-src",
  "data-src",
  "data-lazy-src",
  "data-url",
  "src",
];

/** A value that is one picture address and nothing else. */
const IMAGE_ADDRESS = /^\s*\S+\.(?:jpe?g|png|webp|avif|gif)\S*\s*$/i;

/** Responsive-set attributes, live value first. */
const SRCSET_ATTRS = ["data-srcset", "data-lazy-srcset", "srcset"];

/** `${formatId}`, as written or percent-encoded. */
const FORMAT_ID_SLOT = /\$(?:\{|%7B)formatId(?:\}|%7D)/i;
/** Deutsche Welle's 16:9 copy at 1199px, the nearest above our 840px. */
const DW_PHOTO_FORMAT = "605";

/**
 * Deutsche Welle publishes `…/image/123_${formatId}.jpg` and lets a script on
 * the page fill in the size. We never run that script, so fill it in here.
 */
function fillPhotoFormat(url) {
  return /^https?:\/\/static\.dw\.com\//i.test(url)
    ? url.replace(FORMAT_ID_SLOT, DW_PHOTO_FORMAT)
    : url;
}

/**
 * A URL we should never try to download: empty, inline `data:`, an address with
 * an unfilled `${…}` slot, or an obvious spacer/blank pixel.
 */
export function isPlaceholderImageUrl(value) {
  const url = String(value ?? "").trim();
  if (!url) return true;
  if (/^data:/i.test(url)) return true;
  if (/^about:/i.test(url)) return true;
  if (/\$(?:\{|%7B)/i.test(url)) return true;
  return /(?:^|[/_.-])(?:1x1|blank|spacer|placeholder|transparent|pixel)(?:[/_.-]|$)/i.test(url);
}

/** A URL that names its own tiny size (`photo-150x150.jpg`, `?w=200`). */
export function looksLikeThumbnailUrl(value) {
  const url = String(value ?? "");
  if (/(?:^|[/_.-])\d{1,3}x\d{1,3}(?:[/_.?&-]|$)/i.test(url)) return true;
  const sized = url.match(/[?&](?:w|width)=(\d{1,4})\b/i);
  if (sized) return Number(sized[1]) < 400;
  return /(?:^|[/_.-])(?:thumb|thumbnail|small|tiny)(?:[/_.-]|$)/i.test(url);
}

function parseSrcsetEntry(entry) {
  const parts = entry.trim().split(/\s+/);
  const url = parts.shift() || "";
  if (!url || isPlaceholderImageUrl(url)) return null;

  let width = 0;
  let density = 1;
  for (const descriptor of parts) {
    const asWidth = descriptor.match(/^(\d+)w$/i);
    if (asWidth) width = Number(asWidth[1]);
    const asDensity = descriptor.match(/^([\d.]+)x$/i);
    if (asDensity) density = Number(asDensity[1]) || 1;
  }
  return { url, width, density };
}

/** Every real candidate inside one `srcset` value, in source order. */
export function parseSrcset(value) {
  // Substack and IndieWire put commas inside their addresses, so a comma only
  // ends an entry after its size ("800w,") or before a space.
  return String(value ?? "")
    .split(/(?<=\s[\d.]+[wxh]),|,(?=\s)/i)
    .map((entry) => parseSrcsetEntry(entry))
    .filter(Boolean);
}

/** A `srcset` only overrides a real `src` when it advertises at least this width. */
const SRCSET_OVERRIDE_WIDTH_PX = 800;

/**
 * The sharpest candidate inside one `srcset` value, with its descriptor.
 *
 * Prefers the widest descriptor at or under `maxWidth`; if every entry is
 * larger, takes the smallest one past it (least wasted bytes). With no width
 * descriptors it falls back to the highest density multiplier, then the first
 * real entry.
 */
export function bestImageCandidateFromSrcset(value, options = {}) {
  const requested = Number(options.maxWidth);
  const maxWidth =
    Number.isFinite(requested) && requested > 0 ? requested : IMAGE_PROMOTION_MAX_WIDTH_PX;

  const entries = parseSrcset(value);
  if (entries.length === 0) return null;

  const sized = entries.filter((entry) => entry.width > 0);
  if (sized.length > 0) {
    const under = sized.filter((entry) => entry.width <= maxWidth);
    if (under.length > 0) {
      return under.reduce((best, entry) => (entry.width > best.width ? entry : best));
    }
    return sized.reduce((best, entry) => (entry.width < best.width ? entry : best));
  }

  return entries.reduce((best, entry) => (entry.density > best.density ? entry : best));
}

/** The sharpest URL inside one `srcset` value (see `bestImageCandidateFromSrcset`). */
export function bestImageUrlFromSrcset(value, options = {}) {
  return bestImageCandidateFromSrcset(value, options)?.url ?? "";
}

/**
 * The best picture URL an `<img>` advertises.
 *
 * A `srcset` that declares a genuinely large file (≥ 800w) wins outright — that
 * is a publisher explicitly telling us which copy is sharp. Otherwise the
 * publisher's own `src` stays king when it is a real, full-size file, and only
 * a missing, inline, named-size (`150x150`) or spacer `src` yields to the
 * lazy/responsive alternative. That is exactly the lazy-loading case that used
 * to stretch a 150px placeholder across the reader.
 */
export function resolveImageSource(img, options = {}) {
  if (!img) return "";

  const plain = [];
  for (const attr of PLAIN_URL_ATTRS) {
    const value = fillPhotoFormat(String(img.getAttribute?.(attr) ?? "").trim());
    if (!isPlaceholderImageUrl(value)) plain.push({ url: value, attr });
  }

  const sets = [];
  const containers = [img, ...Array.from(img.closest?.("picture")?.querySelectorAll("source") ?? [])];
  for (const element of containers) {
    for (const attr of SRCSET_ATTRS) {
      const value = element.getAttribute?.(attr);
      if (!value) continue;
      const best = bestImageCandidateFromSrcset(value, options);
      if (best) sets.push({ ...best, attr });
    }
  }

  const plainReal = plain.find((candidate) => !looksLikeThumbnailUrl(candidate.url));
  const setReal = sets
    .filter((candidate) => !looksLikeThumbnailUrl(candidate.url))
    .reduce((best, candidate) => (!best || candidate.width > best.width ? candidate : best), null);

  if (setReal && setReal.width >= SRCSET_OVERRIDE_WIDTH_PX) return setReal.url;
  if (plainReal) return plainReal.url;
  if (setReal) return setReal.url;

  return sets[0]?.url || plain[0]?.url || "";
}

/**
 * Promote the sharpest URL into `img.src` before Readability runs, so the
 * extractor (which only looks at `src`) keeps the real photograph. Returns how
 * many pictures were touched.
 */
export function promoteImageSources(document, options = {}) {
  if (!document?.querySelectorAll) return 0;
  let promoted = 0;

  for (const img of Array.from(document.querySelectorAll("img"))) {
    const best = resolveImageSource(img, options);
    if (!best) continue;
    if (String(img.getAttribute("src") ?? "").trim() !== best) {
      img.setAttribute("src", best);
      promoted += 1;
    }
    for (const attr of [...SRCSET_ATTRS, ...PLAIN_URL_ATTRS, "sizes"]) {
      if (attr !== "src") img.removeAttribute(attr);
    }
    // Readability moves any other picture address it finds on a lazy photo into
    // `src`. The Public Domain Review's is a blurred copy (`data-blursrc`).
    for (const { name, value } of Array.from(img.attributes)) {
      if (!["src", "alt", "title"].includes(name) && IMAGE_ADDRESS.test(value)) {
        img.removeAttribute(name);
      }
    }
  }

  return promoted;
}

/**
 * Would a source picture of this pixel width survive the builder's stretch
 * guard? A non-positive `minWidthPx` explicitly allows any real picture
 * (comics, meme walls and the Commons gallery).
 */
export function isImageWideEnough(width, minWidthPx = MIN_IMAGE_WIDTH_PX) {
  const value = Number(width);
  if (!Number.isFinite(value) || value <= 0) return false;
  const floor = Number(minWidthPx);
  if (!Number.isFinite(floor) || floor <= 0) return true;
  return value >= floor;
}

/** Width the builder asks a WordPress-hosted photo for (NASA's is ~8000px raw). */
export const WP_IMAGE_TARGET_WIDTH_PX = 1600;

/**
 * Ask a `wp-content/uploads/` photo for a web-sized copy.
 *
 * NASA's Image of the Day feed links the full-resolution JWST/Titan file
 * (often 40–80 MB). Downloading that on airport Wi-Fi used to time out, which
 * left the story with no picture at all. WordPress serves any upload resized
 * through its `?w=` query param, so point the request at a 1600px copy.
 *
 * A URL that already carries a `w` parameter (the publisher has already chosen
 * a size) is returned untouched, so a width is never added twice. Pure and
 * string-only so `e2e/image-budget.spec.ts` can prove it without a network.
 */
export function withWpImageWidth(url, width = WP_IMAGE_TARGET_WIDTH_PX) {
  const raw = String(url ?? "").trim();
  if (!raw || !/\/wp-content\/uploads\//i.test(raw)) return raw;

  const pixels = Number(width);
  const size =
    Number.isFinite(pixels) && pixels > 0 ? Math.round(pixels) : WP_IMAGE_TARGET_WIDTH_PX;

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return raw;
  }
  if (parsed.searchParams.has("w")) return raw;
  parsed.searchParams.set("w", String(size));
  return parsed.toString();
}

/**
 * A sharper copy of a photo a feed names in a small size.
 *
 * The BBC's feeds only carry a 240px copy, under the minimum width, while the
 * same photo sits beside it at 976px. Any other address keeps its own size.
 */
export function sharperFeedPhoto(url, width = IMAGE_PROMOTION_MAX_WIDTH_PX) {
  const bbc = String(url ?? "")
    .replace(/^(https?:\/\/ichef\.bbci\.co\.uk\/(?:ace\/(?:standard|ws)|news))\/\d+\//i, "$1/976/")
    .replace(/^(https?:\/\/ichef\.bbci\.co\.uk\/images\/ic)\/\d+x\d+\//i, "$1/960x540/");
  return withWpImageWidth(bbc, width);
}

const IMAGE_EXTENSION_RE = /\.(?:jpe?g|png|webp|gif|avif)(?:[?#]|$)/i;

/**
 * Is this response body a picture `sharp` can safely try to decode?
 *
 * Most CDNs send `image/jpeg`, but NASA and several WordPress hosts answer an
 * ordinary upload with `application/octet-stream` (or no Content-Type at all).
 * A missing or generic type is accepted only when the URL names a picture
 * extension; an HTML error page served under a `.jpg` URL is still rejected
 * because its declared type is `text/html`.
 */
export function isAcceptableImageContentType(contentType, url) {
  const type = String(contentType ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (type.startsWith("image/")) return !type.includes("svg");
  if (type === "" || type === "application/octet-stream" || type === "binary/octet-stream") {
    return IMAGE_EXTENSION_RE.test(String(url ?? ""));
  }
  return false;
}

function absoluteImageUrl(value, baseUrl) {
  const raw = String(value ?? "").trim();
  if (!raw || isPlaceholderImageUrl(raw)) return "";
  try {
    const resolved = new URL(raw, baseUrl || undefined).toString();
    return /^https?:\/\//i.test(resolved) ? resolved : "";
  } catch {
    return "";
  }
}

const PAGE_IMAGE_META_KEYS = [
  "og:image",
  "og:image:secure_url",
  "twitter:image",
  "twitter:image:src",
];

/**
 * The lead picture advertised by an article page itself.
 *
 * Image-only publishers (NASA's Image of the Day) link a full-resolution
 * enclosure that can change host or go missing; their own page still carries an
 * `og:image` for the same photograph. Prefer that declared meta image, then a
 * `link[rel=image_src]`, then the best real `<img>` on the page (lazy `data-src`
 * and `srcset` rules included).
 */
export function pageImageUrlFromDocument(document, baseUrl = "") {
  if (!document?.querySelectorAll) return "";

  const metas = Array.from(document.querySelectorAll("meta[property], meta[name]"));
  for (const key of PAGE_IMAGE_META_KEYS) {
    for (const meta of metas) {
      const name = String(
        meta.getAttribute("property") || meta.getAttribute("name") || ""
      )
        .trim()
        .toLowerCase();
      if (name !== key) continue;
      const resolved = absoluteImageUrl(meta.getAttribute("content"), baseUrl);
      if (resolved && !/\.svg(?:[?#]|$)/i.test(resolved)) return resolved;
    }
  }

  for (const link of Array.from(document.querySelectorAll('link[rel="image_src"]'))) {
    const resolved = absoluteImageUrl(link.getAttribute("href"), baseUrl);
    if (resolved && !/\.svg(?:[?#]|$)/i.test(resolved)) return resolved;
  }

  for (const img of Array.from(document.querySelectorAll("img"))) {
    const resolved = absoluteImageUrl(resolveImageSource(img), baseUrl);
    if (resolved && !/\.svg(?:[?#]|$)/i.test(resolved)) return resolved;
  }

  return "";
}

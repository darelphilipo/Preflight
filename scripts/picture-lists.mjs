/**
 * Picture lists ("70 Times Companies Tried…"): stories that are their photos.
 *
 * Every story keeps its photos, up to `PHOTO_LIMIT`. To keep downloads light,
 * only the lead photo has full quality, the next nine are a little smaller, and
 * the rest are compressed hard: at 560px the text in a screenshot is still
 * readable, for less than half the bytes. A list that has to be cut short loses
 * the captions of its missing photos too, and links to the rest.
 *
 * Pure DOM helpers, so `e2e/picture-lists.spec.ts` can grade them without a build.
 */

export const PHOTO_LIMIT = 100;
/** Photos every story gets before the shared allowance below applies. */
export const FIRST_PHOTOS = 6;
/** Photos 2 to 10 of a story. */
export const LATER_PHOTO = Object.freeze({ width: 720, quality: 60 });
/** Photo 11 and up. */
export const SMALL_PHOTO = Object.freeze({ width: 560, quality: 30 });
export const SMALL_AFTER = 10;
/** What photos past the first 6 may add to a build, so later stories keep theirs. */
export const EXTRA_PHOTO_BYTES = 20 * 1024 * 1024;

const MIN_LIST_PHOTOS = 8;
const NUMBERED = /^\s*(?:#\s*\d{1,3}\b|\d{1,3}\s*[.):])/;
const PHOTO_TITLE = /\b(?:photos|pictures|photographs)\b/i;
const CREDIT = /^\s*(?:©|image credits?\b|photo credits?\b|credits?\s*:|source\s*:)/i;

const isHeading = (node) => /^H[1-6]$/.test(node?.tagName ?? "");
const isNumbered = (node) => isHeading(node) && NUMBERED.test(node.textContent ?? "");

/** The numbered heading each photo belongs to (photos outside one are absent). */
export function listEntriesOf(root) {
  const entries = new Map();
  let heading = null;
  for (const node of root.querySelectorAll("h1, h2, h3, h4, h5, h6, img")) {
    if (isHeading(node)) heading = isNumbered(node) ? node : null;
    // A photo inside the heading itself still belongs to it.
    else if (heading) entries.set(node, heading);
  }
  return entries;
}

/** Is this story a list of photos rather than an article with photos? */
export function isPictureList(root, title = "") {
  const photos = root.querySelectorAll("img").length;
  if (photos < MIN_LIST_PHOTOS) return false;
  if (PHOTO_TITLE.test(title)) return true;
  return new Set(listEntriesOf(root).values()).size >= MIN_LIST_PHOTOS;
}

/** Remove a list entry's number, caption and credit once its photo is gone. */
export function removeListEntry(heading) {
  let next = heading.nextElementSibling;
  while (next && !isHeading(next)) {
    const node = next;
    next = node.nextElementSibling;
    // Anything else between entries is the article's own text, so it stays.
    if (CREDIT.test(node.textContent ?? "") && node.textContent.length < 160) node.remove();
  }
  heading.remove();
}

/** Close a shortened list with a link to the photos that are not here. */
export function appendRestLink(root, url, sourceName) {
  const document = root.ownerDocument;
  const line = document.createElement("p");
  const link = document.createElement("a");
  link.setAttribute("href", url);
  link.textContent = `See the rest at ${sourceName}`;
  line.append(link);
  root.append(line);
}

/**
 * Pack a story's photos and drop the ones that were not kept.
 *
 * `save` downloads and compresses one photo and answers `null` when it could
 * not. In a picture list, an entry whose photos were all dropped goes with them.
 */
export async function localizeStoryPhotos(
  root,
  { title = "", sourceName = "", articleUrl, extraBudget = { usedBytes: 0 }, sourceOf, save }
) {
  const images = [...root.querySelectorAll("img")];
  const isList = isPictureList(root, title);
  const entries = isList ? listEntriesOf(root) : new Map();
  const imageUrls = [];
  const kept = new Set();
  let imageBytes = 0;
  let extraBytes = 0;
  let shortened = false;

  for (const [index, img] of images.entries()) {
    const isExtra = index >= FIRST_PHOTOS;
    if (index >= PHOTO_LIMIT || (isExtra && extraBudget.usedBytes >= EXTRA_PHOTO_BYTES)) {
      shortened = true;
      img.remove();
      continue;
    }

    let saved = null;
    const source = sourceOf(img);
    if (source && URL.canParse(source, articleUrl)) {
      saved = await save(
        new URL(source, articleUrl).toString(),
        // The first photo that worked is the lead one, shown on every card.
        imageUrls.length === 0 ? {} : index >= SMALL_AFTER ? SMALL_PHOTO : LATER_PHOTO
      );
    }
    if (!saved) {
      img.remove();
      continue;
    }

    img.setAttribute("src", saved.publicPath);
    img.removeAttribute("srcset");
    img.removeAttribute("sizes");
    img.setAttribute("loading", "lazy");
    imageUrls.push(saved.publicPath);
    imageBytes += saved.bytes;
    if (isExtra) {
      extraBudget.usedBytes += saved.bytes;
      extraBytes += saved.bytes;
    }
    if (entries.has(img)) kept.add(entries.get(img));
  }

  // If nothing was saved at all, the text is all there is: leave it whole.
  if (imageUrls.length > 0) {
    for (const heading of new Set(entries.values())) {
      if (!kept.has(heading)) removeListEntry(heading);
    }
  }
  if (isList && shortened && sourceName) appendRestLink(root, articleUrl, sourceName);

  return { imageUrls, imageBytes, extraBytes };
}

/**
 * "Fewer photos": cut a packed story to its first photos, on the phone.
 *
 * A photo takes its caption with it; in a picture list, its number too.
 */
export function keepFirstPhotos(
  root,
  { title = "", sourceName = "", articleUrl, limit = FIRST_PHOTOS }
) {
  const images = [...root.querySelectorAll("img")];
  const isList = isPictureList(root, title);
  const entries = isList ? listEntriesOf(root) : new Map();
  const kept = new Set(images.slice(0, limit).map((img) => entries.get(img)));

  for (const img of images.slice(limit)) {
    const heading = entries.get(img);
    const figure = img.closest("figure");
    img.remove();
    if (figure && !figure.querySelector("img")) figure.remove();
    if (heading && !kept.has(heading)) {
      kept.add(heading); // an entry can hold several photos; remove it once
      removeListEntry(heading);
    }
  }

  const hasRestLink = /^See the rest at /.test(root.lastElementChild?.textContent ?? "");
  if (isList && images.length > limit && sourceName && !hasRestLink) {
    appendRestLink(root, articleUrl, sourceName);
  }
}

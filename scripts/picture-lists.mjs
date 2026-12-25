/**
 * Picture lists ("70 Times Companies Tried…"): stories that are their photos.
 *
 * Every other story keeps its first 6 photos, because the text still works
 * without the rest. In a picture list that left dozens of captions with nothing
 * to look at, so these keep every photo up to `LIST_PHOTO_LIMIT`. Photos after
 * the first 20 are compressed harder at full width: many are screenshots, and a
 * smaller picture would blur their text.
 *
 * Pure DOM helpers, so `e2e/picture-lists.spec.ts` can grade them without a build.
 */

/** Photos kept in an ordinary story. */
export const STORY_PHOTO_LIMIT = 6;
export const LIST_PHOTO_LIMIT = 100;
/** Photos in a list that keep the normal quality. */
export const LIST_FULL_QUALITY = 20;
export const LIST_EXTRA_QUALITY = 45;
/** What all lists together may add to a build, so other stories keep theirs. */
export const LIST_EXTRA_BYTES = 16 * 1024 * 1024;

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
  { title = "", sourceName = "", articleUrl, listBudget = { usedBytes: 0 }, sourceOf, save }
) {
  const images = [...root.querySelectorAll("img")];
  const isList = isPictureList(root, title);
  const entries = isList ? listEntriesOf(root) : new Map();
  const limit = isList ? LIST_PHOTO_LIMIT : STORY_PHOTO_LIMIT;
  const imageUrls = [];
  const kept = new Set();
  let imageBytes = 0;
  let shortened = false;

  for (const [index, img] of images.entries()) {
    const isExtra = index >= STORY_PHOTO_LIMIT;
    if (index >= limit || (isExtra && listBudget.usedBytes >= LIST_EXTRA_BYTES)) {
      shortened = true;
      img.remove();
      continue;
    }

    let saved = null;
    const source = sourceOf(img);
    if (source && URL.canParse(source, articleUrl)) {
      saved = await save(
        new URL(source, articleUrl).toString(),
        isList && index >= LIST_FULL_QUALITY ? { quality: LIST_EXTRA_QUALITY } : {}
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
    if (isExtra) listBudget.usedBytes += saved.bytes;
    if (entries.has(img)) kept.add(entries.get(img));
  }

  // If nothing was saved at all, the text is all there is: leave it whole.
  if (imageUrls.length > 0) {
    for (const heading of new Set(entries.values())) {
      if (!kept.has(heading)) removeListEntry(heading);
    }
  }
  if (isList && shortened && sourceName) appendRestLink(root, articleUrl, sourceName);

  return { imageUrls, imageBytes };
}

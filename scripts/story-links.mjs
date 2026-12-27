/**
 * Links inside a story.
 *
 * A few feeds write addresses that only work on their own site (`/tips/`) or
 * leave out `https://`. In the app those would lead nowhere, so they are
 * completed here, and a link with no usable address becomes plain text.
 */

const SKIP_NOTE = /^(?:skip past|after) newsletter promotion$/i;
/** `example.org/page`, but not `page.html` or `docs/file.pdf`. */
const BARE_HOST = /^(?:[a-z0-9-]+\.)+([a-z]{2,})\//i;
const FILE_ENDINGS = new Set(["html", "htm", "php", "asp", "aspx", "pdf", "jpg", "png", "webp"]);

/** The full address of a story link, or `null` when it has none. */
export function storyLinkAddress(href, articleUrl) {
  const value = String(href ?? "").trim();
  if (!value) return null;
  // Footnotes jump within the story; mail and phone links open their own app.
  if (/^(?:#|mailto:|tel:)/i.test(value)) return value;

  const ending = BARE_HOST.exec(value)?.[1]?.toLowerCase();
  try {
    const url =
      ending && !FILE_ENDINGS.has(ending)
        ? new URL(`https://${value}`)
        : new URL(value, articleUrl || undefined);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Repair every link under `root`, in place. */
export function fixStoryLinks(root, articleUrl) {
  for (const link of [...root.querySelectorAll("a[href]")]) {
    const href = link.getAttribute("href");
    if (SKIP_NOTE.test(link.textContent.trim())) {
      link.remove();
      continue;
    }
    // Most links are complete already and stay exactly as they were written.
    if (/^https?:\/\/[^/]/i.test(href.trim())) continue;
    const address = storyLinkAddress(href, articleUrl);
    if (address) link.setAttribute("href", address);
    else link.replaceWith(...link.childNodes);
  }
  for (const note of [...root.querySelectorAll("p")]) {
    if (SKIP_NOTE.test(note.textContent.trim())) note.remove();
  }
}

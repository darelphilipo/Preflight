import type { ArticleRow, ReadingAnchor } from "../db/preflightDb";

/**
 * Where someone is in a story, as "this paragraph or photo" rather than a
 * percentage. Photos have no height until they load, so the same percentage is
 * a different place each time a story with many photos opens.
 */
const BLOCKS = "p,h1,h2,h3,h4,h5,h6,li,img,blockquote,pre,table,figcaption";
/** The reading line: just under the reader's top bar. */
const LINE_PX = 80;

export function readAnchor(scroller: HTMLElement, body: HTMLElement): ReadingAnchor {
  const blocks = body.querySelectorAll(BLOCKS);
  const line = scroller.getBoundingClientRect().top + LINE_PX;
  // Still in the headline or the main photo: nothing above has to load first.
  if (body.getBoundingClientRect().top > line) {
    return { block: -1, offset: scroller.scrollTop, blocks: blocks.length };
  }
  for (let block = 0; block < blocks.length; block += 1) {
    const box = blocks[block].getBoundingClientRect();
    if (box.height === 0 || box.bottom <= line) continue;
    return {
      block,
      offset: Math.max(0, (line - box.top) / box.height),
      blocks: blocks.length,
    };
  }
  return { block: blocks.length - 1, offset: 1, blocks: blocks.length };
}

/** The `scrollTop` that puts the anchor back on the reading line, if it still fits. */
export function anchorScrollTop(
  scroller: HTMLElement,
  body: HTMLElement,
  anchor: ReadingAnchor
): number | null {
  const blocks = body.querySelectorAll(BLOCKS);
  // A fresh copy with other photos: its block numbers mean something else.
  if (blocks.length !== anchor.blocks) return null;
  if (anchor.block < 0) return anchor.offset;
  const box = blocks[anchor.block]?.getBoundingClientRect();
  if (!box) return null;
  const line = scroller.getBoundingClientRect().top + LINE_PX;
  const top = scroller.scrollTop + box.top + anchor.offset * box.height - line;
  return Math.min(Math.max(0, top), scroller.scrollHeight - scroller.clientHeight);
}

/* ---- The story to reopen when the phone closed the app in the middle of it. ---- */

export const OPEN_STORY_STORAGE_KEY = "preflight:openStory";
/** After this the "Continue reading" card is enough. */
const REOPEN_WITHIN_MS = 24 * 60 * 60_000;

export type ReaderTab = "edition" | "saved";
export type ReadingPosition = Pick<ArticleRow, "scrollProgress" | "scrollAnchor" | "lastReadAt">;

/**
 * `position` is a second copy of what the database gets. This one is stored
 * before the call returns, so it survives a page that is closed mid-write.
 */
export function rememberOpenStory(id: string, tab: ReaderTab, position?: ReadingPosition): void {
  try {
    localStorage.setItem(
      OPEN_STORY_STORAGE_KEY,
      JSON.stringify({ id, tab, at: Date.now(), position })
    );
  } catch {
    // Blocked storage: the app opens on its first screen, as before.
  }
}

export function forgetOpenStory(): void {
  try {
    localStorage.removeItem(OPEN_STORY_STORAGE_KEY);
  } catch {
    // Nothing was stored either.
  }
}

/** Where to resume: the newer of the stored row and the copy above. */
export function resumePosition(article: ArticleRow): ReadingPosition {
  try {
    const saved = JSON.parse(localStorage.getItem(OPEN_STORY_STORAGE_KEY) ?? "null");
    const position = saved?.id === article.id ? saved.position : null;
    if (
      typeof position?.scrollProgress === "number" &&
      position.lastReadAt > (article.lastReadAt ?? 0)
    ) {
      return position;
    }
  } catch {
    // Unreadable copy: the row is still good.
  }
  return article;
}

export function interruptedStory(now = Date.now()): { id: string; tab: ReaderTab } | null {
  try {
    const saved = JSON.parse(localStorage.getItem(OPEN_STORY_STORAGE_KEY) ?? "null");
    if (typeof saved?.id !== "string" || typeof saved.at !== "number") return null;
    if (now - saved.at > REOPEN_WITHIN_MS) return null;
    return { id: saved.id, tab: saved.tab === "saved" ? "saved" : "edition" };
  } catch {
    return null;
  }
}

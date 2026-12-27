import { db, type ArticleContentRow, type HighlightRow } from "../db/preflightDb";

/**
 * T6b — Kept passages.
 *
 * The reader lets a traveller select a sentence and keep it, with an optional
 * note, entirely on the device. The `highlights` table already existed from
 * T2b; this module is the only writer, so clamping, whitespace normalisation
 * and blocked-storage degradation stay in one place.
 *
 * Limits are deliberately small: a highlight is a sentence or two, never a
 * whole article, and a note is a thought about it — not a second manuscript.
 */

export const MAX_HIGHLIGHT_CHARS = 500;
export const MAX_HIGHLIGHT_NOTE_CHARS = 400;

/**
 * Collapse the whitespace a browser's selection picks up from pretty-printed
 * HTML (newlines and indentation inside `<p>`), then clamp the length.
 *
 * Returns `""` for a whitespace-only selection so callers can simply skip it.
 */
export function normalizeHighlightText(raw: string): string {
  return raw.replace(/\s+/g, " ").trim().slice(0, MAX_HIGHLIGHT_CHARS);
}

/** Same normalisation for the optional note, which is allowed to be empty. */
export function normalizeHighlightNote(raw: string): string {
  return raw.replace(/\s+/g, " ").trim().slice(0, MAX_HIGHLIGHT_NOTE_CHARS);
}

/**
 * Keep one passage for a story. Returns the stored row, or `null` when the
 * text was empty or IndexedDB is blocked — the caller shows honest copy rather
 * than claiming a save that did not happen.
 */
export async function addHighlight(input: {
  articleId: string;
  text: string;
  note?: string;
  storyTitle?: string;
  storySource?: string;
}): Promise<HighlightRow | null> {
  const text = normalizeHighlightText(input.text);
  if (!text) return null;

  const note = normalizeHighlightNote(input.note ?? "") || undefined;
  const row: HighlightRow = {
    articleId: input.articleId,
    text,
    note,
    createdAt: Date.now(),
    storyTitle: input.storyTitle,
    storySource: input.storySource,
  };

  try {
    const id = await db.highlights.add(row);
    return { ...row, id };
  } catch {
    return null;
  }
}

/**
 * Before stories leave the device, write their title onto the highlights and
 * links that were kept from them (rows saved before titles were stored).
 * Call it inside a transaction that includes `highlights` and `queuedLinks`.
 */
export async function keepStoryNames(leaving: readonly ArticleContentRow[]): Promise<void> {
  const byId = new Map(leaving.map((content) => [content.id, content]));
  if (byId.size === 0) return;
  await db.highlights
    .filter((row) => !row.storyTitle && byId.has(row.articleId))
    .modify((row) => {
      const story = byId.get(row.articleId);
      row.storyTitle = story?.title;
      row.storySource = story?.sourceName;
    });
  await db.queuedLinks
    .filter((row) => !row.fromTitle && byId.has(row.fromArticleId ?? ""))
    .modify((row) => {
      row.fromTitle = byId.get(row.fromArticleId ?? "")?.title;
    });
}

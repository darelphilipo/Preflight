/**
 * The one topic vocabulary the client shares.
 *
 * `feeds.json` was consolidated from 14 overlapping chapters to 11 mainstream
 * ones. A device that saved a selection before that change still holds the old
 * ids (`culture`, `breaks`, `visuals`, `curiosity`, `indie`), so the boarding
 * card remaps them before filtering — an existing traveller keeps a sensible
 * choice instead of silently losing every chapter.
 *
 * Kept pure so the E2E unit project can prove the mapping without a browser.
 */

/** Old chapter id → the chapter that absorbed it. */
export const LEGACY_TOPIC_ID_MAP: Readonly<Record<string, string>> = Object.freeze({
  culture: "entertainment",
  breaks: "light",
  visuals: "light",
  curiosity: "light",
  indie: "tech",
});

/** Four balanced, mainstream chapters a brand-new traveller starts on. */
export const DEFAULT_SELECTED_TOPIC_IDS = [
  "world",
  "entertainment",
  "light",
  "longreads",
] as const;

/** The six chapters the compact first screen leads with. */
export const PRIMARY_TOPIC_IDS = [
  "world",
  "entertainment",
  "light",
  "longreads",
  "tech",
  "science",
] as const;

/** Remap one saved id; unknown ids pass through untouched. */
export function remapTopicId(id: string): string {
  return LEGACY_TOPIC_ID_MAP[id] ?? id;
}

/** Remap and de-duplicate a saved selection, preserving its order. */
export function remapTopicSelection(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const remapped: string[] = [];

  for (const id of ids) {
    const next = remapTopicId(id);
    if (seen.has(next)) continue;
    seen.add(next);
    remapped.push(next);
  }

  return remapped;
}

/**
 * One short word (or two) per chapter chip.
 *
 * Editorial titles (`Health & Mind`, `Food & Travel`) measure almost twice as
 * wide as a chip needs to be; the long title stays the chip's accessible name.
 */
export const TOPIC_SHORT_NAMES: Record<string, string> = {
  longreads: "Longreads",
  world: "News",
  business: "Business",
  tech: "Tech",
  science: "Science",
  health: "Health",
  entertainment: "Entertainment",
  sports: "Sports",
  light: "Light & Fun",
  life: "Stories",
  food: "Food",
};

/** A chip label: known short name, else the title's first readable clause. */
export function shortTopicName(topic: { id: string; name: string }): string {
  const known = TOPIC_SHORT_NAMES[topic.id];
  if (known) return known;

  // An unknown chapter keeps its first clause when that still reads as a word,
  // otherwise the full title: a chip must never become unreadable shorthand.
  const firstClause = topic.name.split(/\s*(?:&|,)\s*/)[0].trim();
  return firstClause.length >= 4 ? firstClause : topic.name;
}

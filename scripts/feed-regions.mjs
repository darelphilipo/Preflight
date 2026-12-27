/**
 * Feed-level regional targeting.
 *
 * A feed may declare `regions` in `feeds.json` (e.g. `["IN"]`). The builder
 * copies that list onto every article it generates so the offline packer can
 * keep a flight relevant without any geolocation call. An absent list (or
 * `["global"]`) means the feed is for every traveller.
 *
 * Pure on purpose: `scripts/build-feeds.mjs` owns fetching, and
 * `e2e/region.spec.ts` proves the schema directly.
 */

export const REGION_CODES = Object.freeze([
  "IN",
  "US",
  "UK",
  "EU",
  "AU",
  "CA",
  "APAC",
  "global",
]);

const VALID = new Set(REGION_CODES);

/**
 * Normalize a feed's `regions` declaration.
 *
 * Returns `undefined` when nothing valid is declared (global feed), so callers
 * can spread the result without writing an empty array into every article.
 * Unknown codes are dropped rather than shipped to the client.
 */
export function normalizeRegions(value) {
  if (!Array.isArray(value)) return undefined;

  const regions = [];
  for (const raw of value) {
    if (typeof raw !== "string") continue;
    const code = raw.trim().toLowerCase() === "global" ? "global" : raw.trim().toUpperCase();
    if (!VALID.has(code) || regions.includes(code)) continue;
    regions.push(code);
  }

  return regions.length > 0 ? regions : undefined;
}

/** Spreadable article fields: `{ regions }` or `{}` for a global feed. */
export function regionFields(feed) {
  const regions = normalizeRegions(feed?.regions);
  return regions ? { regions } : {};
}

/**
 * Aggregate one chapter for the catalog index.
 *
 * The boarding card's pre-pack estimate only sees the index, so it needs the
 * chapter's real word total and one count/word/byte slice per coarse region.
 * Every slice mirrors `filterArticlesByRegion()`: global stories count in every
 * region, a regional story counts only for its own codes, and the explicit
 * `global` choice shows global stories alone.
 */
export function summariseTopicStats(articles) {
  const list = Array.isArray(articles) ? articles : [];
  const regions = {};

  for (const code of REGION_CODES) {
    let articleCount = 0;
    let wordCount = 0;
    let estimatedBytes = 0;
    let extraPhotoBytes = 0;

    for (const article of list) {
      const tags = Array.isArray(article?.regions) ? article.regions : [];
      const global = tags.length === 0 || tags.includes("global");
      const keep = code === "global" ? global : global || tags.includes(code);
      if (!keep) continue;

      articleCount += 1;
      wordCount += Math.max(0, Number(article?.wordCount) || 0);
      estimatedBytes += Math.max(0, Number(article?.estimatedBytes) || 0);
      extraPhotoBytes += Math.max(0, Number(article?.extraPhotoBytes) || 0);
    }

    regions[code] = { articleCount, wordCount, estimatedBytes, extraPhotoBytes };
  }

  return {
    articleCount: list.length,
    wordCount: list.reduce(
      (sum, article) => sum + Math.max(0, Number(article?.wordCount) || 0),
      0
    ),
    estimatedBytes: list.reduce(
      (sum, article) => sum + Math.max(0, Number(article?.estimatedBytes) || 0),
      0
    ),
    // What "Fewer photos" leaves out: every photo after a story's first six.
    extraPhotoBytes: list.reduce(
      (sum, article) => sum + Math.max(0, Number(article?.extraPhotoBytes) || 0),
      0
    ),
    regions,
  };
}

/**
 * Each story's size, newest first, so the home page can say how many stories a
 * download will hold without reading the chapter. One short line per story:
 * `id words bytes extra-photo-bytes regions`. The id is there because a story
 * can sit in two chapters and is downloaded once.
 */
export function storySizesOf(articles) {
  return [...articles]
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
    .map(({ id, wordCount, estimatedBytes, extraPhotoBytes, regions }) =>
      [
        String(id).slice(0, 7),
        wordCount || 0,
        estimatedBytes || 0,
        extraPhotoBytes || 0,
        Array.isArray(regions) ? regions.join() : "",
      ]
        .join(" ")
        .trim()
    );
}

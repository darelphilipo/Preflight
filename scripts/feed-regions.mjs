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

/**
 * Privacy-preserving regional feed localization.
 *
 * The app never asks for GPS, never calls an IP-geolocation service and never
 * sends a device's location anywhere. A coarse region is inferred on-device
 * from the browser's own time zone (or, only when the zone is missing/UTC, its
 * language tag), and the traveller can always override it from Settings.
 *
 * Codes are deliberately coarse: `IN`, `US`, `UK`, `EU`, `AU`, `CA`, `APAC` and
 * `global`. An article with no `regions` (or `["global"]`) is for everyone.
 */

export const REGION_CODES = [
  "IN",
  "US",
  "UK",
  "EU",
  "AU",
  "CA",
  "APAC",
  "global",
] as const;

export type Region = (typeof REGION_CODES)[number];
/** What is stored in `localStorage`: `"auto"` follows the device time zone. */
export type RegionPreference = "auto" | Region;

/** The one localStorage key this feature owns (`preflight:` prefix is shared). */
export const REGION_STORAGE_KEY = "preflight:region";

export const REGION_LABELS: Record<Region, string> = {
  IN: "India",
  US: "US",
  UK: "UK",
  EU: "Europe",
  AU: "Australia",
  CA: "Canada",
  APAC: "Asia-Pacific",
  global: "Global",
};

/** The Settings selector order, with `auto` first. */
export const REGION_PREFERENCE_OPTIONS: ReadonlyArray<{
  value: RegionPreference;
  label: string;
}> = [
  { value: "auto", label: "Auto" },
  { value: "global", label: "Global" },
  { value: "IN", label: "India" },
  { value: "US", label: "US" },
  { value: "UK", label: "UK" },
  { value: "EU", label: "Europe" },
  { value: "AU", label: "Australia" },
  { value: "CA", label: "Canada" },
  { value: "APAC", label: "Asia-Pacific" },
];

/** Canada shares the `America/*` prefix with the US, so it is listed exactly. */
const CANADA_ZONES = new Set([
  "America/Toronto",
  "America/Montreal",
  "America/Vancouver",
  "America/Edmonton",
  "America/Winnipeg",
  "America/Halifax",
  "America/St_Johns",
  "America/Regina",
  "America/Whitehorse",
  "America/Yellowknife",
  "America/Iqaluit",
  "America/Moncton",
  "America/Glace_Bay",
  "America/Goose_Bay",
  "America/Thunder_Bay",
  "America/Nipigon",
  "America/Rainy_River",
  "America/Rankin_Inlet",
  "America/Resolute",
  "America/Swift_Current",
  "America/Dawson",
  "America/Dawson_Creek",
  "America/Fort_Nelson",
  "America/Creston",
  "America/Atikokan",
  "America/Blanc-Sablon",
  "America/Coral_Harbour",
  "America/Inuvik",
  "America/Cambridge_Bay",
]);

const UK_ZONES = new Set([
  "Europe/London",
  "Europe/Belfast",
  "Europe/Guernsey",
  "Europe/Isle_of_Man",
  "Europe/Jersey",
]);

const EU_ZONES = new Set([
  "Atlantic/Canary",
  "Atlantic/Madeira",
  "Atlantic/Azores",
  "Atlantic/Faroe",
  "Atlantic/Reykjavik",
]);

const INDIA_ZONES = new Set(["Asia/Kolkata", "Asia/Calcutta"]);

/** US territories/aliases that are not `America/*` but still US time. */
const US_ZONES = new Set([
  "Pacific/Honolulu",
  "Pacific/Pago_Pago",
  "Pacific/Guam",
  "Pacific/Saipan",
  "Pacific/Wake",
  "US/Hawaii",
  "US/Alaska",
  "US/Aleutian",
  "US/Arizona",
  "US/Central",
  "US/Eastern",
  "US/Michigan",
  "US/Mountain",
  "US/Pacific",
  "HST",
  "MST",
  "EST",
  "PST",
]);

/** ISO 3166 alpha-2 codes that map to the coarse `EU` bucket. */
const EU_COUNTRIES = new Set([
  "AT",
  "BE",
  "BG",
  "HR",
  "CY",
  "CZ",
  "DK",
  "EE",
  "FI",
  "FR",
  "DE",
  "GR",
  "HU",
  "IE",
  "IT",
  "LV",
  "LT",
  "LU",
  "MT",
  "NL",
  "PL",
  "PT",
  "RO",
  "SK",
  "SI",
  "ES",
  "SE",
  "NO",
  "CH",
  "IS",
  "UA",
]);

/** ISO 3166 alpha-2 codes that map to the coarse `APAC` bucket. */
const APAC_COUNTRIES = new Set([
  "SG",
  "JP",
  "KR",
  "CN",
  "HK",
  "TW",
  "MY",
  "ID",
  "TH",
  "VN",
  "PH",
  "NZ",
  "PK",
  "BD",
  "LK",
  "NP",
  "KH",
  "LA",
  "MM",
  "MN",
  "BN",
  "MV",
  "FJ",
  "PG",
]);

function safeTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}

function safeLanguage(): string | undefined {
  try {
    return typeof navigator === "undefined" ? undefined : navigator.language || undefined;
  } catch {
    return undefined;
  }
}

/** Map an IANA time zone to a coarse region. Unknown zones stay global. */
export function regionFromTimeZone(timeZone: string | undefined | null): Region {
  const zone = typeof timeZone === "string" ? timeZone.trim() : "";
  if (!zone) return "global";

  if (INDIA_ZONES.has(zone)) return "IN";
  if (UK_ZONES.has(zone)) return "UK";
  if (CANADA_ZONES.has(zone)) return "CA";
  if (US_ZONES.has(zone)) return "US";

  // `Australia/*` is the only unambiguous continent prefix in the list.
  if (zone.startsWith("Australia/")) return "AU";
  // Aotearoa and the Pacific islands are part of the Asia-Pacific bucket.
  if (zone.startsWith("Pacific/")) return "APAC";
  if (zone.startsWith("Asia/")) return "APAC";
  if (zone.startsWith("Indian/")) return "APAC";
  // Europe/London is handled above; the rest of Europe is the EU bucket.
  if (zone.startsWith("Europe/")) return "EU";
  if (EU_ZONES.has(zone)) return "EU";
  // Canada is handled above; the rest of the Americas is treated as US for
  // this coarse product bucket (the list has no separate Americas code).
  if (zone.startsWith("America/")) return "US";

  return "global";
}

/** Map a BCP-47 language tag's region subtag (`en-IN`) to a coarse region. */
export function regionFromLanguage(language: string | undefined | null): Region {
  const tag = typeof language === "string" ? language.trim() : "";
  if (!tag) return "global";

  const match = /^[a-z]{2,3}[-_]([A-Za-z]{2})$/.exec(tag);
  const country = match?.[1]?.toUpperCase();
  if (!country) return "global";

  if (country === "IN") return "IN";
  if (country === "US") return "US";
  if (country === "GB" || country === "UK") return "UK";
  if (country === "AU") return "AU";
  if (country === "CA") return "CA";
  if (EU_COUNTRIES.has(country)) return "EU";
  if (APAC_COUNTRIES.has(country)) return "APAC";

  return "global";
}

/**
 * Infer the traveller's coarse news region without leaving the device.
 *
 * The time zone is the primary signal. The language tag is consulted **only**
 * when the time zone is missing or UTC/GMT, so a phone set to English (India)
 * still gets India even if the browser reports `UTC` in a test environment.
 */
export function detectUserRegion(timeZone?: string, language?: string): Region {
  const zone = timeZone === undefined ? safeTimeZone() : timeZone;
  const normalized = typeof zone === "string" ? zone.trim() : "";

  if (!normalized || /^(utc|gmt|etc\/utc|etc\/gmt)$/i.test(normalized)) {
    return regionFromLanguage(language === undefined ? safeLanguage() : language);
  }

  return regionFromTimeZone(normalized);
}

/** The stored preference, or `"auto"` when nothing (valid) is stored. */
export function readRegionPreference(): RegionPreference {
  try {
    const raw = window.localStorage.getItem(REGION_STORAGE_KEY);
    if (raw === "auto") return "auto";
    if (raw && (REGION_CODES as readonly string[]).includes(raw)) {
      return raw as Region;
    }
  } catch {
    // Blocked storage (private mode / quota) simply means "follow the device".
  }

  return "auto";
}

/** Persist an explicit choice (or `"auto"`). Never throws on blocked storage. */
export function writeRegionPreference(value: RegionPreference): void {
  try {
    window.localStorage.setItem(REGION_STORAGE_KEY, value);
  } catch {
    // The in-memory choice still applies for this session.
  }
  notifyRegionChange();
}

/* -------------------------------------------------------------------------- */
/*  Subscriptions (so an open #preflight peek repaints on a Settings change)  */
/* -------------------------------------------------------------------------- */

const regionChangeListeners = new Set<() => void>();

/**
 * Follow explicit region choices without a reload.
 *
 * `storage` events never fire in the tab that wrote the key, so the Settings
 * selector announces its own write here instead. `useSyncExternalStore` (or any
 * `subscribe`/`getSnapshot` pair) can then recompute `effectiveRegion()`.
 */
export function subscribeRegionChange(listener: () => void): () => void {
  regionChangeListeners.add(listener);
  return () => {
    regionChangeListeners.delete(listener);
  };
}

function notifyRegionChange(): void {
  for (const listener of regionChangeListeners) {
    try {
      listener();
    } catch {
      // A broken listener must never block the preference write.
    }
  }
}

/** Resolve a stored preference into the region the packer will actually use. */
export function effectiveRegion(preference: RegionPreference = readRegionPreference()): Region {
  return preference === "auto" ? detectUserRegion() : preference;
}

/** The label shown for `auto` in Settings, e.g. `Auto (India)`. */
export function autoRegionLabel(detected: Region = detectUserRegion()): string {
  return `Auto (${REGION_LABELS[detected]})`;
}

/* -------------------------------------------------------------------------- */
/*  Article filtering (shared by the packer and its tests)                     */
/* -------------------------------------------------------------------------- */

export interface RegionalArticle {
  regions?: string[];
}

/** No tag, an empty tag list or `["global"]` means "for every traveller". */
export function isGlobalArticle(article: RegionalArticle): boolean {
  const regions = article.regions;
  return !regions || regions.length === 0 || regions.includes("global");
}

/** True when this article belongs in a flight for `region`. */
export function articleMatchesRegion(
  article: RegionalArticle,
  region: Region | undefined
): boolean {
  // No region requested: the caller wants the unfiltered catalog (legacy path).
  if (region === undefined) return true;
  if (isGlobalArticle(article)) return true;
  // An explicit `Global` choice shows global stories only.
  if (region === "global") return false;
  return article.regions!.includes(region);
}

/** Keep only the stories a flight in `region` may carry. */
export function filterArticlesByRegion<T extends RegionalArticle>(
  articles: ReadonlyArray<T>,
  region: Region | undefined
): T[] {
  if (region === undefined) return [...articles];
  return articles.filter((article) => articleMatchesRegion(article, region));
}

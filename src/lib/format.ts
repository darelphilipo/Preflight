/**
 * Human storage size — KB below a megabyte so tiny packs never read as "0 MB".
 *
 * Shared by the boarding card's storage meter and the cache-clearing controls so
 * "freed" and "used" can never be formatted differently.
 */
export function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 MB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const megabytes = bytes / (1024 * 1024);
  return `${megabytes < 10 ? megabytes.toFixed(1) : Math.round(megabytes)} MB`;
}

const MONTH_LABELS = [
  "JAN",
  "FEB",
  "MAR",
  "APR",
  "MAY",
  "JUN",
  "JUL",
  "AUG",
  "SEP",
  "OCT",
  "NOV",
  "DEC",
] as const;

export interface StoryDateStamp {
  /** What the card prints: `4h ago`, `3d ago`, `2 DEC`, `2 DEC 2025`. */
  label: string;
  /** Stable ISO instant for `<time dateTime>`. */
  iso: string;
  /** Full, locale-free stamp for the hover/long-press title. */
  absolute: string;
  /** True for `4h ago`-style labels, false once the card prints a calendar date. */
  relative: boolean;
}

/**
 * T19b-b — one honest, offline-safe date stamp for a story card.
 *
 * The edition is read in the air, often days after the pack was built, so a card
 * must say how old the story really is instead of implying it is fresh. Recent
 * items read relatively (`4h ago`); anything older becomes a short calendar date
 * (`2 DEC`, plus the year when it is a different one) because "9d ago" is
 * harder to place than a date. Formatting is hand-rolled rather than `Intl` so
 * every device prints the same string and the E2E suite stays deterministic.
 *
 * Returns `null` for a missing/unparseable date: an unmarked card is honest,
 * a guessed one is not.
 */
export function formatStoryDate(
  publishedAt: string | null | undefined,
  now: number = Date.now()
): StoryDateStamp | null {
  if (!publishedAt) return null;

  const published = Date.parse(publishedAt);
  if (!Number.isFinite(published)) return null;

  const date = new Date(published);
  const nowDate = new Date(now);
  const sameYear = date.getUTCFullYear() === nowDate.getUTCFullYear();
  const absolute =
    `${date.getUTCDate()} ${MONTH_LABELS[date.getUTCMonth()]} ${date.getUTCFullYear()}` +
    ` · ${String(date.getUTCHours()).padStart(2, "0")}:${String(date.getUTCMinutes()).padStart(2, "0")} UTC`;

  // A future timestamp means the clock is skewed, not that the story is new:
  // clamp to "Just now" rather than printing "in 3 hours".
  const ageMs = Math.max(0, now - published);

  if (ageMs < 60_000) {
    return { label: "Just now", iso: date.toISOString(), absolute, relative: true };
  }

  const minutes = Math.floor(ageMs / 60_000);
  if (minutes < 60) {
    return { label: `${minutes}m ago`, iso: date.toISOString(), absolute, relative: true };
  }

  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return { label: `${hours}h ago`, iso: date.toISOString(), absolute, relative: true };
  }

  const days = Math.floor(hours / 24);
  if (days < 7) {
    return { label: `${days}d ago`, iso: date.toISOString(), absolute, relative: true };
  }

  const label = `${date.getUTCDate()} ${MONTH_LABELS[date.getUTCMonth()]}${
    sameYear ? "" : ` ${date.getUTCFullYear()}`
  }`;

  return { label, iso: date.toISOString(), absolute, relative: false };
}

const utf8 = new TextEncoder();

/**
 * UTF-8 size of a stored string.
 *
 * The packer writes a story body to IndexedDB and the cache clearer reads the
 * same body back, so both must measure it with this one helper. Otherwise the
 * "MB offline" figure and the "Freed …" receipt could disagree by a rounding
 * quirk and make the app look like it lost (or invented) storage.
 */
export function textByteLength(value: string | null | undefined): number {
  if (!value) return 0;
  return utf8.encode(value).byteLength;
}

export function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

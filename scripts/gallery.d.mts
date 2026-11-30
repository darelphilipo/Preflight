/**
 * Types for the pure Wikimedia Commons gallery helpers used by
 * `scripts/build-feeds.mjs`. The E2E suite imports the module directly to prove
 * the normaliser without a deploy or network access.
 */

export declare const GALLERY_API_URL: string;
export declare const GALLERY_SOURCE_NAME: string;
export declare const GALLERY_MAX_ENTRIES: number;
export declare const GALLERY_MAX_TITLE_CHARS: number;
export declare const GALLERY_MAX_CAPTION_CHARS: number;
export declare const GALLERY_MAX_CREDIT_CHARS: number;
export declare const GALLERY_MIN_SOURCE_WIDTH_PX: number;

export declare interface RawGalleryEntry {
  id: string;
  date: string;
  title: string;
  caption: string;
  artist: string;
  credit: string;
  filePage: string;
  src: string;
  width: number;
  height: number;
}

export declare function galleryDayKey(value: string | Date): string;
export declare function galleryDayKeys(endDate: string | Date, count?: number): string[];
export declare function galleryRequestUrl(day: string | Date): string;
export declare function tagGalleryPayload(payload: unknown, day: string | Date): unknown;
export declare function galleryEntryTitle(value: string): string;
export declare function galleryEntryId(title: string): string;
export declare function pickGalleryImageSource(
  image: unknown
): { source: string; width: number; height: number } | null;
export declare function parseGalleryEntry(
  payload: unknown,
  options?: { date?: string }
): RawGalleryEntry | null;
export declare function normalizeGalleryEntries(
  payloads: unknown[],
  options?: { maxEntries?: number }
): RawGalleryEntry[];

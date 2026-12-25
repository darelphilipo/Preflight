/** Types for the picture-list helpers, graded by `e2e/picture-lists.spec.ts`. */
export const PHOTO_LIMIT: number;
export const FIRST_PHOTOS: number;
export const SMALL_AFTER: number;
export const LATER_PHOTO: Readonly<{ width: number; quality: number }>;
export const SMALL_PHOTO: Readonly<{ width: number; quality: number }>;
export const EXTRA_PHOTO_BYTES: number;
export function listEntriesOf(root: Element): Map<Element, Element>;
export function isPictureList(root: Element, title?: string): boolean;
export function removeListEntry(heading: Element): void;
export function appendRestLink(root: Element, url: string, sourceName: string): void;
export function localizeStoryPhotos(
  root: Element,
  options: {
    title?: string;
    sourceName?: string;
    articleUrl: string;
    /** Bytes that photos past the first 6 have added so far; updated in place. */
    extraBudget?: { usedBytes: number };
    sourceOf: (img: Element) => string | null | undefined;
    save: (
      url: string,
      options: { width?: number; quality?: number }
    ) => Promise<{ publicPath: string; bytes: number } | null>;
  }
): Promise<{ imageUrls: string[]; imageBytes: number; extraBytes: number }>;
export function keepFirstPhotos(
  root: Element,
  options: { title?: string; sourceName?: string; articleUrl: string; limit?: number }
): void;

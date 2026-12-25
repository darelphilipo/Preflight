/** Types for the picture-list helpers, graded by `e2e/picture-lists.spec.ts`. */
export const STORY_PHOTO_LIMIT: number;
export const LIST_PHOTO_LIMIT: number;
export const LIST_FULL_QUALITY: number;
export const LIST_EXTRA_QUALITY: number;
export const LIST_EXTRA_BYTES: number;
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
    /** Bytes every list in this build has added so far; updated in place. */
    listBudget?: { usedBytes: number };
    sourceOf: (img: Element) => string | null | undefined;
    save: (
      url: string,
      options: { quality?: number }
    ) => Promise<{ publicPath: string; bytes: number } | null>;
  }
): Promise<{ imageUrls: string[]; imageBytes: number }>;

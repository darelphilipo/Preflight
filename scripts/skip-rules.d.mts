/** Types for the story skip rules used by `scripts/build-feeds.mjs`. */

export declare const PHOTO_STORY_MIN_PHOTOS: number;
export declare const PHOTO_STORY_MIN_WORDS: number;
export declare const SPARE_FEED_ITEMS: number;

export declare function headlineSkipReason(story?: { title?: string; url?: string }): string | null;
export declare function wordFloor(minWords: number, photoCount?: number): number;
export declare function storySkipReason(story?: {
  title?: string;
  html?: string;
  text?: string;
  wordCount?: number;
  minWords?: number;
  photoCount?: number;
  isNavDump?: boolean;
  isComic?: boolean;
}): string | null;

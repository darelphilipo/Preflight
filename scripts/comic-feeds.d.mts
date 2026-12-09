/**
 * Types for the pure image-only/comic feed list used by
 * `scripts/build-feeds.mjs`. The E2E gate imports it directly so a feed cannot
 * be wired into one half of the pipeline and forgotten in the other.
 */

export declare const IMAGE_ONLY_FEED_IDS: readonly string[];

export declare function isImageOnlyFeed(feedId: unknown): boolean;
export declare function comicHeroImage(
  feedId: unknown,
  imageUrls?: string[],
  heroImage?: string | null
): string | null;
export declare function shouldDropImageOnlyStory(
  feedId: unknown,
  imageUrls?: string[]
): boolean;

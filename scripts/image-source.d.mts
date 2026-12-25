/**
 * Types for the pure image-source helpers used by `scripts/build-feeds.mjs`.
 * `e2e/image-budget.spec.ts` imports the module to prove high-res promotion and
 * the tiny-thumbnail guard without a deploy.
 */

/** Minimal DOM shape the helpers need (a jsdom `Element` satisfies it). */
export interface ImageElementLike {
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  closest(selector: string): ImageElementLike | null;
}

export interface SourceElementLike {
  getAttribute(name: string): string | null;
}

export interface DocumentLike {
  querySelectorAll(selector: string): ArrayLike<ImageElementLike>;
}

export interface ParseSrcsetEntry {
  url: string;
  width: number;
  density: number;
}

export declare const IMAGE_PROMOTION_MAX_WIDTH_PX: number;
export declare const MIN_IMAGE_WIDTH_PX: number;

export declare function isPlaceholderImageUrl(value: unknown): boolean;
export declare function looksLikeThumbnailUrl(value: unknown): boolean;
export declare function parseSrcset(value: unknown): ParseSrcsetEntry[];
export declare function bestImageUrlFromSrcset(
  value: unknown,
  options?: { maxWidth?: number }
): string;
export declare function bestImageCandidateFromSrcset(
  value: unknown,
  options?: { maxWidth?: number }
): ParseSrcsetEntry | null;
export declare function resolveImageSource(
  img: ImageElementLike | null | undefined,
  options?: { maxWidth?: number }
): string;
export declare function promoteImageSources(
  document: DocumentLike | null | undefined,
  options?: { maxWidth?: number }
): number;
export declare function isImageWideEnough(width: unknown, minWidthPx?: number): boolean;

export declare const WP_IMAGE_TARGET_WIDTH_PX: number;
export declare function withWpImageWidth(url: unknown, width?: number): string;
export declare function isAcceptableImageContentType(
  contentType: unknown,
  url: unknown
): boolean;
export declare function pageImageUrlFromDocument(
  document: DocumentLike | null | undefined,
  baseUrl?: string
): string;

export declare function sharperFeedPhoto(url: string, width?: number): string;

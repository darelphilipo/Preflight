/**
 * Types for the pure feed clean-up helpers used by `scripts/build-feeds.mjs`.
 * The E2E suite imports the module directly to prove the scraper fixes.
 */

export declare function stripTags(html: string): string;
export declare function decodeEntities(value: string): string;
export declare function stripMarkdown(value: string): string;
export declare function stripCaptionChrome(value: string): string;
export declare function stripComicChrome(value: string): string;
export declare function clampExcerpt(value: string, max?: number): string;
export declare function stripExcerptChrome(value: string): string;
export declare function stripBoilerplateText(text: string): string;
export declare function normalizeBylineText(value: string): string;
export declare function isPhotoCreditLine(value: string): boolean;
export declare function stripCreditLabel(value: string): string;
export declare function isMembershipPleaText(value: string): boolean;
export declare function stripMembershipPleas(value: string): string;
export declare function stripMembershipPleasFromHtml(html: string): string;
export declare function dedupePhotoCredits(html: string): string;
export declare const LOCAL_IMAGE_PREFIX: string;
export declare function stripInlineSvg(html: string): string;
export declare function stripUnlocalizedImages(html: string, localPrefix?: string): string;
export declare function cleanArticleHtml(
  html: string,
  baseUrl: string,
  dek?: string,
  title?: string
): string;

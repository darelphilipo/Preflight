/**
 * Types for the shared source-adapter helpers used by `scripts/build-feeds.mjs`.
 * The E2E suite imports the module directly to prove the normaliser.
 */

export declare type FeedErrorCode =
  | "unknown-type"
  | "invalid-json"
  | "invalid-jsonfeed"
  | "invalid-rss";

export declare interface RawItem {
  /** Decoded, whitespace-collapsed headline ("" when absent). */
  title: string;
  /** Absolute http(s) story URL, or "" when the item had none. */
  url: string;
  /** Publisher body markup, unsanitized. */
  html: string;
  /** The publisher's own subtitle/dek, unsanitized. */
  summary: string;
  byline: string;
  /** ISO timestamp, or "" when the published date was absent/unparseable. */
  publishedAt: string;
  imageUrl: string | null;
  titleAttribute: string | null;
  externalUrl: string | null;
}

export declare class FeedParseError extends Error {
  constructor(code: FeedErrorCode, message: string);
  readonly name: "FeedParseError";
  readonly code: FeedErrorCode;
}

export declare function asArray<T>(value: T | T[] | null | undefined): T[];
export declare function extractText(value: unknown): string;
export declare function normalizeTitle(value: unknown): string;
export declare function safeExternalUrl(value: unknown, base?: string): string;
export declare function toIsoDate(value: unknown): string;
export declare function firstImageTitle(html: string): string | null;
export declare function firstImageSource(html: string, base?: string): string | null;
export declare function escapeHtml(value: unknown): string;
export declare function textToParagraphs(value: unknown): string;
export declare function rawWordCount(value: unknown): number;
export declare function createRawItem(seed?: Partial<RawItem>): RawItem;
export declare function usableRawItems(items: RawItem[]): RawItem[];

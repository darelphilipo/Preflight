/**
 * Types for the JSON Feed 1.1 adapter used by `scripts/build-feeds.mjs`.
 */

import type { RawItem } from "./lib.mjs";

export declare const JSONFEED_VERSION_PATTERN: RegExp;
export declare const PREFLIGHT_EXTENSION_KEY: string;
export declare function isJsonFeed(
  payload: unknown
): payload is { version: string; items: unknown[] };
export declare function parseJsonFeed(
  payload: unknown,
  options?: { maxItems?: number }
): RawItem[];
export declare function jsonFeedSourceName(payload: unknown): string;

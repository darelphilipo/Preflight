/**
 * Types for the RSS/Atom adapter used by `scripts/build-feeds.mjs`.
 */

import type { RawItem } from "./lib.mjs";

export declare function extractFeedLink(item: unknown): string;
export declare function extractRssItems(parsed: unknown): unknown[];
export declare function parseRssFeed(
  xml: string,
  options?: { maxItems?: number }
): RawItem[];

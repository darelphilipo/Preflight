/**
 * Types for the source-adapter registry used by `scripts/build-feeds.mjs`.
 */

import type { RawItem } from "./lib.mjs";

export declare type AdapterType = "rss" | "jsonfeed" | "static";

export declare const DEFAULT_ADAPTER_TYPE: AdapterType;
export declare const ADAPTER_TYPES: AdapterType[];
export declare function resolveAdapterType(type: unknown): AdapterType;
export declare function parseAdaptedFeed(
  type: string,
  body: string,
  options?: { maxItems?: number }
): RawItem[];
export declare function acceptHeaderForType(type?: unknown): string;

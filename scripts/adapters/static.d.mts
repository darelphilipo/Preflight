/**
 * Types for the `static` source adapter (T11b).
 */

import type { RawItem } from "./lib.mjs";

export declare const STATIC_VERSION: number;
export declare const STATIC_SOURCE_NAME_KEY: string;

export declare function isStaticStoryList(payload: unknown): boolean;
export declare function parseStaticFeed(
  payload: unknown,
  options?: { maxItems?: number }
): RawItem[];
export declare function staticSourceName(payload: unknown): string;
export declare function isRemoteTarget(target: unknown): boolean;

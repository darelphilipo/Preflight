/**
 * Types for `scripts/validate-feed.mjs` (T11b).
 */

import type { AdapterType } from "./adapters/index.mjs";
import type { RawItem } from "./adapters/lib.mjs";

export declare const VALIDATE_TIMEOUT_MS: number;

export declare function detectAdapterType(body: string): AdapterType;
export declare function parseArgs(argv: string[]): {
  target: string;
  type: string | undefined;
  maxItems: number;
};
export declare function describeRawItem(item: RawItem, index: number): string;
export declare function summarizeItems(items: RawItem[], adapterType: AdapterType): string;
export declare function readTarget(
  target: string
): Promise<{ body: string; origin: "file" | "network" }>;
export declare function main(
  argv: string[],
  io?: { log?: (line: string) => void; error?: (line: string) => void }
): Promise<number>;

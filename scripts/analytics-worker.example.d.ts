/**
 * Types for the optional zero-PII collector blueprint (T13b-b). The E2E suite
 * imports the worker directly and drives its `fetch` handler in Node, so the
 * privacy rules are provable without deploying anything.
 */

export declare const KNOWN_EVENTS: Set<string>;
export declare const MAX_BATCH_EVENTS: number;
export declare const MAX_BODY_BYTES: number;
export declare const MAX_PROP_STRING_LENGTH: number;

export type CleanAnalyticsEvent = {
  name: string;
  viewport: "mobile" | "tablet" | "desktop";
  isOffline: boolean;
  createdAt: number;
  props: Record<string, string | number | boolean | null>;
};

export declare function getAggregates(): {
  total: number;
  rejected: number;
  events: Record<string, number>;
};

export declare function resetAggregates(): void;

export declare function sanitizeEvent(raw: unknown): CleanAnalyticsEvent | null;

declare const worker: {
  fetch(request: Request, env?: unknown, ctx?: unknown): Promise<Response>;
};

export default worker;

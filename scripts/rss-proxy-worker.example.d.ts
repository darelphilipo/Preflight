/**
 * Types for the optional CORS RSS/Atom proxy blueprint (v2.3b). The E2E unit
 * suite imports the Worker directly and drives its `fetch` handler in Node, so
 * the SSRF, CORS, protocol and size-cap rules are provable without deploying.
 */

export declare const MAX_RESPONSE_BYTES: number;
export declare const MAX_FEED_URL_LENGTH: number;
export declare const MAX_REDIRECTS: number;
export declare const FETCH_TIMEOUT_MS: number;

export declare const CORS_HEADERS: {
  "access-control-allow-origin": string;
  "access-control-allow-methods": string;
  "access-control-allow-headers": string;
  "access-control-max-age": string;
};

export declare function isPrivateIpv4(host: string): boolean;
export declare function isPrivateIpv6(host: string): boolean;
export declare function isPrivateHostname(hostname: string): boolean;
export declare function validateFeedUrl(rawUrl: string): URL | null;

declare const worker: {
  fetch(request: Request, env?: unknown, ctx?: unknown): Promise<Response>;
};

export default worker;

/** Types for the story page fetcher used by `scripts/build-feeds.mjs`. */

export declare const PAGE_RETRY_DELAY_MS: number;
export declare const MAX_FAILED_PAGES_PER_HOST: number;

export declare function isTemporaryFailure(error: unknown): boolean;
export declare function retryOnce<T>(
  load: () => Promise<T>,
  options: { wait: (ms: number) => Promise<unknown>; delayMs?: number }
): Promise<T>;
export declare function nprTextUrl(url: string): string | null;
export declare function nprTextBody(pageHtml: string): string;
export declare function createPageFetcher(
  load: (url: string) => Promise<string>,
  options?: { wait?: (ms: number) => Promise<unknown>; delayMs?: number }
): (url: string) => Promise<{ html: string; isBody: boolean }>;

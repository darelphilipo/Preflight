/**
 * Types for the shared promo/advertorial patterns used by both
 * `scripts/filter-promos.mjs` (deploy-time drop) and `scripts/audit-feeds.mjs`
 * (weekly per-feed report). The E2E gate imports the module directly.
 */

export declare const PROMO_FLAG_MIN_RATE: number;
export declare const PROMO_FLAG_MIN_ARTICLES: number;
export declare const PROMO_SAMPLE_LIMIT: number;
export declare const PROMO_CLOSING_WORDS: number;

export declare interface PromoPattern {
  id: string;
  label: string;
  pattern: RegExp;
}

export declare const PROMO_PATTERNS: readonly PromoPattern[];

export declare interface PromoSignal {
  id: string;
  label: string;
}

export declare interface PromoArticleInput {
  sourceId?: string | null;
  title?: string | null;
  url?: string | null;
  text?: string | null;
  html?: string | null;
  flagged?: boolean;
}

export declare interface PromoFeedRate {
  sourceId: string;
  total: number;
  flagged: number;
  rate: number;
  samples: Array<{ title: string; url: string }>;
}

export declare interface PromoRateAudit {
  feeds: PromoFeedRate[];
  offenders: PromoFeedRate[];
  minRate: number;
  minCount: number;
}

export declare function toPlainText(html: unknown): string;

export declare function findPromoSignals(text: unknown): PromoSignal[];

export declare function isPromotionalText(text: unknown): boolean;

export declare function lastWords(text: unknown, maxWords?: number): string;

export declare function aggregatePromoRates(
  articles: ReadonlyArray<PromoArticleInput | null | undefined> | null | undefined,
  options?: { minRate?: number; minCount?: number }
): PromoRateAudit;

export declare function formatPromoRate(rate: number): string;

/* ---- Offline-value filter (link dumps, polls/callouts, video trailers) ---- */

export declare const LINK_DUMP_MIN_LINK_ITEMS: number;
export declare const LINK_DUMP_MIN_LINKED_SHARE: number;
export declare const OFFLINE_USELESS_MAX_WORDS: number;

export declare const LINK_DUMP_TITLE_PATTERNS: readonly PromoPattern[];
export declare const OFFLINE_TITLE_PATTERNS: readonly PromoPattern[];
export declare const INTERACTIVE_TITLE_PATTERNS: readonly PromoPattern[];

export declare function findOfflineTitleSignals(title: unknown): PromoSignal[];

export declare function countWords(value: unknown): number;

export declare function isOutboundHref(href: unknown): boolean;

export declare interface LinkDumpStats {
  linkedItems: number;
  linkedWords: number;
  words: number;
  linkedShare: number;
}

export declare function listLinkDumpStats(html: unknown): LinkDumpStats;

export declare interface OfflineValueArticleInput {
  title?: string | null;
  html?: string | null;
  wordCount?: number | null;
}

export declare function findOfflineValueSignals(
  article?: OfflineValueArticleInput
): PromoSignal[];

export declare function isOfflineUselessArticle(
  article?: OfflineValueArticleInput
): boolean;

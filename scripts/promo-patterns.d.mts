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

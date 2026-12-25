export declare const TEASERS_PER_TOPIC: number;

export declare function sampleArticlesOf<
  T extends {
    title: string;
    sourceName?: string;
    wordCount?: number;
    heroImage?: string | null;
    regions?: string[];
  },
>(articles: T[]): T[];

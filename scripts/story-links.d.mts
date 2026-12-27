/** Types for the story link repair used by `scripts/build-feeds.mjs`. */

export declare function storyLinkAddress(
  href: string | null | undefined,
  articleUrl: string | null | undefined
): string | null;
export declare function fixStoryLinks(root: Element, articleUrl: string | null | undefined): void;

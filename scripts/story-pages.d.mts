/** Types for the shared-story page builder, graded by `e2e/story-pages.spec.ts`. */

export interface PastStory {
  id: string;
  title: string;
  sourceName: string;
  url: string;
  lastSeen: number;
}

export interface StoryPageInput {
  id: string;
  title: string;
  sourceName?: string;
  excerpt?: string;
  url?: string;
  /** Whether a `card.jpg` was written beside the page. */
  card?: boolean;
}

export const SITE: string;
export const PAST_STORY_DAYS: number;
export const MAX_PAST_STORIES: number;
export function readKnownStories(dataDir: string, now?: number): Promise<PastStory[]>;
export function selectPastStories(
  known: PastStory[],
  currentIds: Set<string>,
  now?: number
): PastStory[];
export function writePastStories(
  dataDir: string,
  known: PastStory[],
  now?: number
): Promise<number>;
export function escapeHtml(value: unknown): string;
export function renderStoryPage(shell: string, story: StoryPageInput): string;
export function buildStoryPages(options: {
  distDir: string;
  dataDir: string;
}): Promise<{ current: number; cards: number; past: number }>;

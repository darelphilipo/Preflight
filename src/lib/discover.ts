/**
 * Google Discover-style ordering for the **All stories** page.
 *
 * A newest-first list naturally clusters: a busy news desk publishes three
 * stories in an hour, so the front page becomes three headlines from the same
 * chapter (and often the same publisher) in a row. That reads like one feed
 * shouting rather than a magazine.
 *
 * `discoverOrder()` is a greedy round-robin across two dimensions at once:
 *
 *  1. never repeat the previous chapter (`topicOf`) when another chapter is
 *     available;
 *  2. never repeat the previous publisher (`sourceOf`) when another publisher
 *     is available;
 *  3. among the allowed stories, take the chapter and publisher that have been
 *     used least so far, then the story that was newest in the incoming list.
 *
 * The result is stable, keeps every story, and always satisfies the local rule:
 * a same-topic or same-source neighbour only appears when every remaining story
 * would continue that run (i.e. no alternative exists).
 *
 * Pure on purpose: the interleaving is unit-tested without a browser, and the
 * topic-filter pills deliberately bypass it (a single chapter keeps its normal
 * newest-first order).
 */

export interface DiscoverOrderOptions<T> {
  topicOf: (story: T) => string;
  sourceOf: (story: T) => string;
}

function compareScores(left: number[], right: number[]): number {
  const length = Math.min(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

/**
 * Interleave `stories` so consecutive cards come from different chapters and
 * publishers whenever the story mix allows it.
 */
export function discoverOrder<T>(
  stories: readonly T[],
  { topicOf, sourceOf }: DiscoverOrderOptions<T>
): T[] {
  const remaining = stories.slice();
  const ordered: T[] = [];
  const topicUses = new Map<string, number>();
  const sourceUses = new Map<string, number>();
  let lastTopic: string | null = null;
  let lastSource: string | null = null;

  while (remaining.length > 0) {
    let pick = 0;
    let bestScore: number[] | null = null;

    for (let index = 0; index < remaining.length; index += 1) {
      const story = remaining[index];
      const topic = topicOf(story);
      const source = sourceOf(story);
      const conflict = topic === lastTopic || source === lastSource ? 1 : 0;
      const score = [
        conflict,
        topicUses.get(topic) ?? 0,
        sourceUses.get(source) ?? 0,
        index,
      ];

      if (bestScore === null || compareScores(score, bestScore) < 0) {
        bestScore = score;
        pick = index;
      }
    }

    const [story] = remaining.splice(pick, 1);
    const topic = topicOf(story);
    const source = sourceOf(story);

    ordered.push(story);
    topicUses.set(topic, (topicUses.get(topic) ?? 0) + 1);
    sourceUses.set(source, (sourceUses.get(source) ?? 0) + 1);
    lastTopic = topic;
    lastSource = source;
  }

  return ordered;
}

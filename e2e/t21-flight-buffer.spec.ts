import { expect, test } from "@playwright/test";
import {
  ESTIMATE_WORDS_PER_STORY,
  FLIGHT_BUFFER,
  WORDS_PER_FLIGHT_HOUR,
  estimatePack,
  flightWordBudget,
  planPack,
  type CatalogArticle,
  type TopicPayload,
} from "../src/lib/flightPacker";
import { DEFAULT_WPM } from "../src/lib/readingSpeed";

/**
 * T21a — the generous flight-duration budget (engine seam).
 *
 * A 1:1 pack runs dry as soon as the traveller skips a story that does not fit
 * their mood, so the product target is 1.75× the selected duration in reading
 * time. This spec pins the *engine* half in Node, with no network and no
 * browser: the helper every selection path uses, the packer's round-robin draw
 * under a buffer, and the boarding card's estimate staying in step with it.
 *
 * T21b flipped the shipped defaults from 1 to `FLIGHT_BUFFER`: every caller
 * that omits a buffer now packs the generous target. A strict 1:1 budget is
 * still available by passing `1` explicitly, which these cases keep proving.
 */

const FLIGHT_ONE_HOUR = 60 as const;

function story(index: number, topicId: string, wordCount: number): CatalogArticle {
  return {
    id: `${topicId}-${index}`,
    topicId,
    sourceId: topicId,
    sourceName: topicId,
    title: `${topicId} story ${index}`,
    publishedAt: new Date(Date.parse("2026-11-29T00:00:00.000Z") - index * 3_600_000).toISOString(),
    url: `https://example.com/${topicId}/${index}`,
    excerpt: "A calm offline story.",
    html: "<p>word</p>",
    wordCount,
    readMinutes: Math.max(1, Math.round(wordCount / 220)),
    estimatedBytes: 1_000,
  };
}

function payload(topicId: string, count: number, wordCount: number): TopicPayload {
  return {
    topic: { id: topicId, name: topicId },
    articles: Array.from({ length: count }, (_, i) => story(i + 1, topicId, wordCount)),
  };
}

test.describe("flight buffer (pure)", () => {
  test("the packer's hour and the reader's pace are one number", () => {
    // Issue #45: the packer budget, the pre-pack estimate and the cover's
    // "time left" all derive from `DEFAULT_WPM` — one constant, one flight.
    expect(WORDS_PER_FLIGHT_HOUR).toBe(DEFAULT_WPM * 60);
    expect(DEFAULT_WPM).toBe(220);
    expect(WORDS_PER_FLIGHT_HOUR).toBe(13_200);
  });

  test("sizes a buffered word budget from the flight duration", () => {
    expect(FLIGHT_BUFFER).toBe(2.5);

    // The shipped default is now the generous 1.75× target. The UI label never
    // changes: a 1-hour flight still reads `1h`, it just carries extra reading.
    expect(flightWordBudget(60)).toBe(Math.round(WORDS_PER_FLIGHT_HOUR * FLIGHT_BUFFER));
    expect(flightWordBudget(180)).toBe(
      Math.round(3 * WORDS_PER_FLIGHT_HOUR * FLIGHT_BUFFER)
    );
    expect(flightWordBudget(360)).toBe(
      Math.round(6 * WORDS_PER_FLIGHT_HOUR * FLIGHT_BUFFER)
    );

    // A strict 1:1 budget is still available by asking for it explicitly.
    expect(flightWordBudget(60, 1)).toBe(WORDS_PER_FLIGHT_HOUR);
    expect(flightWordBudget(180, 1)).toBe(3 * WORDS_PER_FLIGHT_HOUR);
    expect(flightWordBudget(360, 1)).toBe(6 * WORDS_PER_FLIGHT_HOUR);

    // Junk in, honest numbers out: never a negative or NaN budget.
    expect(flightWordBudget(60, 0)).toBe(WORDS_PER_FLIGHT_HOUR);
    expect(flightWordBudget(60, -2)).toBe(WORDS_PER_FLIGHT_HOUR);
    expect(flightWordBudget(60, Number.NaN)).toBe(WORDS_PER_FLIGHT_HOUR);
    expect(flightWordBudget(0, FLIGHT_BUFFER)).toBe(0);
  });

  test("packs past the flight duration without breaking the 45 MB or dedupe rules", () => {
    // Enough stories that the 2.5× target is reachable rather than clamped by
    // the chapter running dry.
    const payloads = [payload("tech", 80, 500)];

    const base = planPack(payloads, FLIGHT_ONE_HOUR, undefined, 1);
    const buffered = planPack(payloads, FLIGHT_ONE_HOUR, undefined, FLIGHT_BUFFER);
    // The shipped default is the buffered plan, with no argument at all.
    expect(planPack(payloads, FLIGHT_ONE_HOUR).articles).toHaveLength(66);

    // Issue #45: 13,200 words (220 wpm) / 500 per story = 26 stories; the 2.5×
    // shipped buffer holds 66 stories (33,000 words).
    expect(base.articles).toHaveLength(26);
    expect(base.wordCount).toBe(13_000);
    expect(buffered.articles).toHaveLength(66);
    expect(buffered.wordCount).toBe(33_000);

    // The buffer really buys more reading, and lands within one story of target.
    expect(buffered.wordCount).toBeGreaterThan(base.wordCount);
    expect(buffered.wordCount).toBeGreaterThanOrEqual(
      flightWordBudget(FLIGHT_ONE_HOUR, FLIGHT_BUFFER) - 500
    );
    expect(buffered.wordCount).toBeLessThanOrEqual(
      flightWordBudget(FLIGHT_ONE_HOUR, FLIGHT_BUFFER)
    );

    // Same guarantees as before: no duplicate ids, no byte-cap overshoot.
    const ids = buffered.articles.map((article) => article.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(buffered.estimatedBytes).toBeLessThanOrEqual(45 * 1024 * 1024);
  });

  test("keeps the buffered draw balanced across chapters", () => {
    const payloads = [payload("tech", 20, 500), payload("science", 20, 500)];
    const buffered = planPack(payloads, FLIGHT_ONE_HOUR, undefined, FLIGHT_BUFFER);

    const perTopic = buffered.articles.reduce<Record<string, number>>((counts, article) => {
      counts[article.topicId] = (counts[article.topicId] ?? 0) + 1;
      return counts;
    }, {});

    // 40 stories over two chapters (20 each): round-robin takes them all.
    expect(buffered.articles).toHaveLength(40);
    expect(Math.abs(perTopic.tech - perTopic.science)).toBeLessThanOrEqual(1);
  });

  test("the boarding card's estimate follows the same buffer", () => {
    // 60 chapters of 2,000 bytes each: the chapters can easily fill the budget.
    const topics = Array.from({ length: 60 }, () => ({
      articleCount: 1,
      estimatedBytes: 2_000,
    }));

    const base = estimatePack(topics, FLIGHT_ONE_HOUR, { buffer: 1 });
    const buffered = estimatePack(topics, FLIGHT_ONE_HOUR, { buffer: FLIGHT_BUFFER });
    // The shipped default promises the buffered count too.
    expect(estimatePack(topics, FLIGHT_ONE_HOUR).stories).toBe(buffered.stories);

    expect(base.stories).toBe(
      Math.floor(WORDS_PER_FLIGHT_HOUR / ESTIMATE_WORDS_PER_STORY)
    );
    expect(buffered.stories).toBe(
      Math.floor((WORDS_PER_FLIGHT_HOUR * FLIGHT_BUFFER) / ESTIMATE_WORDS_PER_STORY)
    );
    expect(buffered.stories).toBeGreaterThan(base.stories);
    expect(buffered.stories).toBeLessThanOrEqual(buffered.available);
    expect(buffered.bytes).toBeGreaterThan(base.bytes);
  });

  test("still promises only what a narrow selection holds", () => {
    const narrow = [{ articleCount: 2, estimatedBytes: 48_000 }];

    const buffered = estimatePack(narrow, FLIGHT_ONE_HOUR, { buffer: FLIGHT_BUFFER });
    expect(buffered.stories).toBe(2);
    expect(buffered.available).toBe(2);
    expect(buffered.cappedByBytes).toBe(false);

    const packed = planPack([payload("tech", 2, 500)], FLIGHT_ONE_HOUR, undefined, FLIGHT_BUFFER);
    expect(packed.articles).toHaveLength(2);
  });

  test("shipped defaults carry the buffer in both the packer and the card", () => {
    const payloads = [payload("tech", 50, 500)];

    // No buffer argument anywhere in the app: both paths already promise 2.5×.
    expect(planPack(payloads, FLIGHT_ONE_HOUR).wordCount).toBe(25_000);
    expect(
      estimatePack([{ articleCount: 12, estimatedBytes: 24_000 }], FLIGHT_ONE_HOUR).stories
    ).toBe(12);
  });
});

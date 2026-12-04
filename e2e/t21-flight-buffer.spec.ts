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

/**
 * T21a — the generous flight-duration budget (engine seam).
 *
 * A 1:1 pack runs dry as soon as the traveller skips a story that does not fit
 * their mood, so the product target is 1.75× the selected duration in reading
 * time. This spec pins the *engine* half in Node, with no network and no
 * browser: the helper every selection path uses, the packer's round-robin draw
 * under a buffer, and the boarding card's estimate staying in step with it.
 *
 * T21b flips the shipped defaults from 1 (today) to `FLIGHT_BUFFER` and
 * migrates the fixture-dependent specs; the "defaults are still 1:1" case below
 * is deliberately the one assertion that must change then.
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
  test("sizes a buffered word budget from the flight duration", () => {
    expect(FLIGHT_BUFFER).toBe(1.75);

    // A strict 1:1 budget is unchanged, so existing callers keep their meaning.
    expect(flightWordBudget(60)).toBe(WORDS_PER_FLIGHT_HOUR);
    expect(flightWordBudget(180)).toBe(3 * WORDS_PER_FLIGHT_HOUR);
    expect(flightWordBudget(360)).toBe(6 * WORDS_PER_FLIGHT_HOUR);

    // The generous target really is 1.75×, and the UI label never changes.
    expect(flightWordBudget(60, FLIGHT_BUFFER)).toBe(
      Math.round(WORDS_PER_FLIGHT_HOUR * FLIGHT_BUFFER)
    );
    expect(flightWordBudget(180, FLIGHT_BUFFER)).toBe(
      Math.round(3 * WORDS_PER_FLIGHT_HOUR * FLIGHT_BUFFER)
    );
    expect(flightWordBudget(360, FLIGHT_BUFFER)).toBe(
      Math.round(6 * WORDS_PER_FLIGHT_HOUR * FLIGHT_BUFFER)
    );

    // Junk in, honest numbers out: never a negative or NaN budget.
    expect(flightWordBudget(60, 0)).toBe(WORDS_PER_FLIGHT_HOUR);
    expect(flightWordBudget(60, -2)).toBe(WORDS_PER_FLIGHT_HOUR);
    expect(flightWordBudget(60, Number.NaN)).toBe(WORDS_PER_FLIGHT_HOUR);
    expect(flightWordBudget(0, FLIGHT_BUFFER)).toBe(0);
  });

  test("packs past the flight duration without breaking the 45 MB or dedupe rules", () => {
    const payloads = [payload("tech", 50, 500)];

    const base = planPack(payloads, FLIGHT_ONE_HOUR);
    const buffered = planPack(payloads, FLIGHT_ONE_HOUR, undefined, FLIGHT_BUFFER);

    // 11,000 words / 500 per story = 22 stories; 1.75× holds 38.
    expect(base.articles).toHaveLength(22);
    expect(base.wordCount).toBe(11_000);
    expect(buffered.articles).toHaveLength(38);
    expect(buffered.wordCount).toBe(19_000);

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

    // 38 stories over two chapters: round-robin, so they stay within one story.
    expect(buffered.articles).toHaveLength(38);
    expect(Math.abs(perTopic.tech - perTopic.science)).toBeLessThanOrEqual(1);
  });

  test("the boarding card's estimate follows the same buffer", () => {
    // 60 chapters of 2,000 bytes each: the chapters can easily fill the budget.
    const topics = Array.from({ length: 60 }, () => ({
      articleCount: 1,
      estimatedBytes: 2_000,
    }));

    const base = estimatePack(topics, FLIGHT_ONE_HOUR);
    const buffered = estimatePack(topics, FLIGHT_ONE_HOUR, { buffer: FLIGHT_BUFFER });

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

  test("shipped defaults are still 1:1 until T21b flips them", () => {
    const payloads = [payload("tech", 50, 500)];

    // No buffer argument anywhere in the app yet: the packer and the card must
    // still agree on the same strict flight duration (T21b changes both).
    expect(planPack(payloads, FLIGHT_ONE_HOUR).wordCount).toBe(11_000);
    expect(
      estimatePack([{ articleCount: 12, estimatedBytes: 24_000 }], FLIGHT_ONE_HOUR).stories
    ).toBe(7);
  });
});

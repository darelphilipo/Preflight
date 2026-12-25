import { expect, test } from "@playwright/test";
import { sampleArticlesOf, TEASERS_PER_TOPIC } from "../scripts/samples.mjs";
import type { CatalogSample } from "../src/lib/flightPacker";
import { chooseTryStory, startNewVisit, tryStoryFor } from "../src/lib/tryStory";

/** Which teasers a build ships, and which one "Try one story" shows. */

const teasers = (...ids: string[]) =>
  ids.map((id) => ({ id, topicId: "tech", title: id }) as CatalogSample);

test("each visit shows the story not seen for longest", () => {
  const list = teasers("a", "b", "c");
  const shown: string[] = [];
  for (let visit = 0; visit < 5; visit += 1) {
    shown.push(chooseTryStory(list, { shown, opened: [] })!.id);
  }
  expect(shown).toEqual(["a", "b", "c", "a", "b"]);
});

test("opened stories are skipped until all have been opened", () => {
  const list = teasers("a", "b", "c");
  expect(chooseTryStory(list, { shown: ["b", "c"], opened: ["a"] })!.id).toBe("b");
  expect(chooseTryStory(list, { shown: ["b", "c", "a"], opened: ["a", "b", "c"] })!.id).toBe("b");
  expect(chooseTryStory([], { shown: [], opened: [] })).toBeNull();
});

test("the pick holds for a visit, even when the catalog refreshes", () => {
  startNewVisit();
  expect(tryStoryFor("tech|US", teasers("a", "b"))!.id).toBe("a");
  expect(tryStoryFor("tech|US", teasers("new", "a", "b"))!.id).toBe("a");
  expect(tryStoryFor("tech|US", teasers("new", "b"))!.id).toBe("new");
  expect(tryStoryFor("science|US", teasers("b"))!.id).toBe("b");
  startNewVisit();
});

let made = 0;
const story = (over: Record<string, unknown> = {}) => {
  made += 1;
  return {
    title: `Story ${made}`,
    sourceName: `Source ${made}`,
    wordCount: 900,
    heroImage: "./p.webp" as string | null,
    regions: undefined as string[] | undefined,
    ...over,
  };
};

test("teasers prefer a photo and a proper read, then variety", () => {
  const brief = story({ wordCount: 200 });
  const epic = story({ wordCount: 6_000 });
  const plain = story({ heroImage: null });
  const one = story({ sourceName: "Yahoo" });
  const two = story({ sourceName: "Yahoo" });
  const repeat = story({ title: one.title });
  const other = story();
  expect(sampleArticlesOf([plain, brief, epic, one, two, repeat, other])).toEqual([
    one,
    other,
    two,
    brief,
    epic,
  ]);
  expect(sampleArticlesOf([plain])).toEqual([plain]);
  expect(sampleArticlesOf([])).toEqual([]);
});

test("every region gets five teasers, and its own story near the top", () => {
  const globals = Array.from({ length: 9 }, () => story());
  const india = Array.from({ length: 3 }, () => story({ regions: ["IN"] }));
  const picked = sampleArticlesOf([...globals, ...india]);
  expect(picked[1]).toBe(india[0]);
  expect(picked.filter((article) => !article.regions)).toHaveLength(TEASERS_PER_TOPIC);

  // Few global stories: a Global visitor sees those alone, India is topped up.
  const scarce = sampleArticlesOf([globals[0], ...india]);
  expect(scarce).toHaveLength(4);
  expect(scarce.filter((article) => !article.regions)).toHaveLength(1);
});

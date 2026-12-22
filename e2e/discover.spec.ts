import fs from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { discoverOrder } from "../src/lib/discover";
import {
  CURIOSITY_TOPIC_ID,
  CURIOSITY_TOPIC_NAME,
} from "../scripts/curiosity.mjs";
import {
  DEFAULT_SELECTED_TOPIC_IDS,
  LEGACY_TOPIC_ID_MAP,
  PRIMARY_TOPIC_IDS,
  remapTopicId,
  remapTopicSelection,
  shortTopicName,
} from "../src/lib/topics";

/**
 * Issue — the Discover-style `All stories` mix and the consolidated lineup.
 *
 * Pure Node: the ordering helper is ordinary TypeScript, and `feeds.json` is
 * read straight from disk. No browser, viewport or IndexedDB is involved, so
 * this file runs once in the `unit` project instead of twice.
 */

const ROOT = process.cwd();

interface Story {
  id: string;
  topicId: string;
  sourceId: string;
}

const topicOf = (story: Story) => story.topicId;
const sourceOf = (story: Story) => story.sourceId;

/** A run of same-topic or same-source cards, given the available mix. */
function runs(stories: Story[], pick: (story: Story) => string): number {
  let count = 0;
  for (let index = 1; index < stories.length; index += 1) {
    if (pick(stories[index]) === pick(stories[index - 1])) count += 1;
  }
  return count;
}

test.describe("Discover-style interleaving", () => {
  test("alternates chapters and publishers instead of clustering a feed", () => {
    // Newest-first input mirrors the edition: four tech stories (two from one
    // publisher), then two science and two world stories.
    const stories: Story[] = [
      { id: "tech-2", topicId: "tech", sourceId: "ars-technica" },
      { id: "tech-3", topicId: "tech", sourceId: "the-verge" },
      { id: "tech-4", topicId: "tech", sourceId: "the-verge" },
      { id: "science-1", topicId: "science", sourceId: "quanta" },
      { id: "science-2", topicId: "science", sourceId: "quanta" },
      { id: "world-1", topicId: "world", sourceId: "bbc-world" },
      { id: "world-2", topicId: "world", sourceId: "bbc-world" },
    ];

    const ordered = discoverOrder(stories, { topicOf, sourceOf });

    expect(ordered.map((story) => story.id)).toEqual([
      "tech-2",
      "science-1",
      "world-1",
      "tech-3",
      "science-2",
      "world-2",
      "tech-4",
    ]);
    // No chapter and no publisher is repeated back-to-back.
    expect(runs(ordered, topicOf)).toBe(0);
    expect(runs(ordered, sourceOf)).toBe(0);
  });

  test("keeps every story exactly once", () => {
    const stories = Array.from({ length: 23 }, (_, index) => ({
      id: `story-${index}`,
      topicId: `topic-${index % 4}`,
      sourceId: `source-${index % 3}`,
    }));

    const ordered = discoverOrder(stories, { topicOf, sourceOf });

    expect(ordered).toHaveLength(stories.length);
    expect(new Set(ordered.map((story) => story.id))).toEqual(
      new Set(stories.map((story) => story.id))
    );
  });

  test("only repeats when no alternative is left", () => {
    // One chapter with four stories from one publisher: every card must follow
    // the previous one, and the original newest-first order is preserved.
    const sameFeed: Story[] = Array.from({ length: 4 }, (_, index) => ({
      id: `only-${index}`,
      topicId: "tech",
      sourceId: "ars-technica",
    }));

    expect(discoverOrder(sameFeed, { topicOf, sourceOf }).map((s) => s.id)).toEqual([
      "only-0",
      "only-1",
      "only-2",
      "only-3",
    ]);

    // A second publisher is enough to break the run even inside one chapter.
    const twoFeeds: Story[] = [
      { id: "a-1", topicId: "tech", sourceId: "ars-technica" },
      { id: "a-2", topicId: "tech", sourceId: "ars-technica" },
      { id: "b-1", topicId: "tech", sourceId: "the-verge" },
    ];
    expect(discoverOrder(twoFeeds, { topicOf, sourceOf }).map((s) => s.id)).toEqual([
      "a-1",
      "b-1",
      "a-2",
    ]);
  });

  test("is stable for an empty list", () => {
    expect(discoverOrder<Story>([], { topicOf, sourceOf })).toEqual([]);
  });
});

test.describe("consolidated topic lineup", () => {
  test("legacy ids remap to the chapter that absorbed them", () => {
    expect(LEGACY_TOPIC_ID_MAP).toMatchObject({
      culture: "entertainment",
      breaks: "light",
      visuals: "light",
      curiosity: "light",
      indie: "tech",
    });

    expect(remapTopicId("culture")).toBe("entertainment");
    expect(remapTopicId("breaks")).toBe("light");
    expect(remapTopicId("visuals")).toBe("light");
    expect(remapTopicId("curiosity")).toBe("light");
    expect(remapTopicId("indie")).toBe("tech");
    // A current or unknown id passes through untouched.
    expect(remapTopicId("tech")).toBe("tech");
    expect(remapTopicId("a-new-chapter")).toBe("a-new-chapter");
  });

  test("remaps a saved selection in order and de-duplicates the merge", () => {
    expect(
      remapTopicSelection(["culture", "entertainment", "visuals", "curiosity", "indie"])
    ).toEqual(["entertainment", "light", "tech"]);

    expect(remapTopicSelection(["tech", "indie", "world"])).toEqual(["tech", "world"]);
    expect(remapTopicSelection([])).toEqual([]);
  });

  test("the shipped catalog is the eleven mainstream chapters", async () => {
    const config = JSON.parse(await fs.readFile(path.join(ROOT, "feeds.json"), "utf-8"));
    const topicIds = config.topics.map((topic: { id: string }) => topic.id);

    expect(topicIds).toEqual([
      "world",
      "entertainment",
      "light",
      "life",
      "health",
      "food",
      "longreads",
      "tech",
      "science",
      "sports",
      "business",
    ]);

    for (const legacy of Object.keys(LEGACY_TOPIC_ID_MAP)) {
      expect(topicIds).not.toContain(legacy);
    }
  });

  test("the new regional entertainment and light feeds are wired up", async () => {
    const config = JSON.parse(await fs.readFile(path.join(ROOT, "feeds.json"), "utf-8"));
    const byTopic = new Map<string, { id: string; url: string; regions?: string[] }[]>(
      config.topics.map(
        (topic: { id: string; feeds: { id: string; url: string; regions?: string[] }[] }) => [
          topic.id,
          topic.feeds,
        ]
      )
    );
    const feed = (topicId: string, feedId: string) =>
      byTopic.get(topicId)?.find((entry) => entry.id === feedId);

    expect(feed("entertainment", "hindu-ent")).toMatchObject({
      url: "https://www.thehindu.com/entertainment/feeder/default.rss",
      regions: ["IN"],
    });
    expect(feed("entertainment", "bbc-entertainment")?.url).toBe(
      "https://feeds.bbci.co.uk/news/entertainment_and_arts/rss.xml"
    );
    expect(feed("light", "mental-floss")?.url).toBe("https://www.mentalfloss.com/rss.xml");

    // Weekly Feed QA — NASA moved its Image of the Day feed behind a redirect
    // (canonical `/feeds/iotd-feed`), Strange Horizons' old weekly URL 404s
    // (the site now serves `/feed/`), and Loading Artist went months without
    // a post inside the 30-day Light cap, so it was retired.
    expect(feed("light", "nasa-iotd")?.url).toBe("https://www.nasa.gov/feeds/iotd-feed");
    expect(feed("life", "strange-horizons")?.url).toBe("https://strangehorizons.com/feed/");
    expect(feed("light", "loading-artist")).toBeUndefined();

    // Weekly Feed QA removed Indian Express (WAF-blocked 403 from CI), The
    // Ringer (feed 404s) and the 50%-promo A Cup of Jo.
    for (const [topic, id] of [
      ["entertainment", "ie-bollywood"],
      ["entertainment", "the-ringer"],
      ["light", "ie-good-news"],
      ["life", "cup-of-jo"],
    ]) {
      expect(feed(topic, id), `${topic}/${id}`).toBeUndefined();
    }

    // The premium film/games desks moved with the chapter consolidation.
    for (const id of ["indiewire", "polygon"]) {
      expect(feed("entertainment", id), id).toBeTruthy();
    }
    for (const id of ["lobsters", "experimental-history"]) {
      expect(feed("tech", id), id).toBeTruthy();
    }
    // Issue fix — Kagi Small Web mixed unrelated personal blogs into Tech, so
    // the chapter is tech & AI only; the Hindu feed is national, not municipal.
    expect(feed("tech", "kagi-smallweb")).toBeUndefined();
    expect(feed("world", "the-hindu")?.url).toBe(
      "https://www.thehindu.com/news/national/feeder/default.rss"
    );
    const longreads = config.topics.find((topic: { id: string }) => topic.id === "longreads");
    expect(longreads?.minWords).toBe(450);
    // Health stays global except KFF's US policy coverage.
    expect(feed("health", "kff-health")?.regions).toEqual(["US"]);
  });

  test("Wikipedia reads fold into Light & Fun instead of a twelfth chapter", () => {
    expect(CURIOSITY_TOPIC_ID).toBe("light");
    expect(CURIOSITY_TOPIC_NAME).toBe("Light & Fun");
  });

  test("the first visit and the compact six stay inside the shipped lineup", async () => {
    const config = JSON.parse(await fs.readFile(path.join(ROOT, "feeds.json"), "utf-8"));
    const ids = new Set(config.topics.map((topic: { id: string }) => topic.id));

    expect([...DEFAULT_SELECTED_TOPIC_IDS]).toEqual([
      "world",
      "entertainment",
      "light",
      "longreads",
    ]);
    for (const id of DEFAULT_SELECTED_TOPIC_IDS) expect(ids.has(id), id).toBe(true);
    for (const id of PRIMARY_TOPIC_IDS) expect(ids.has(id), id).toBe(true);

    // Every default is visible on the compact first screen.
    expect(PRIMARY_TOPIC_IDS).toEqual(expect.arrayContaining([...DEFAULT_SELECTED_TOPIC_IDS]));
  });

  test("short chip labels name the consolidated chapters", () => {
    expect(shortTopicName({ id: "world", name: "News" })).toBe("News");
    expect(shortTopicName({ id: "entertainment", name: "Entertainment" })).toBe("Entertainment");
    expect(shortTopicName({ id: "light", name: "Light & Fun" })).toBe("Light & Fun");
  });
});

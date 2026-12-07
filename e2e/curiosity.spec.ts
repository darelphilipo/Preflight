import fs from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  CURIOSITY_MAX_ARTICLES,
  CURIOSITY_MAX_DAYS,
  CURIOSITY_MAX_WORDS,
  CURIOSITY_TOPIC_ID,
  CURIOSITY_TOPIC_NAME,
  curiosityArticleHtmlUrl,
  curiosityArticleUrl,
  curiosityDayKeys,
  curiosityExcerpt,
  curiosityFeedUrl,
  curiosityIndexEntry,
  curiosityTitle,
  curiosityTopicPayload,
  isCuriosityTooLong,
  isFeaturedPayload,
  pickCuriosityItems,
  resolveCuriosityLimit,
} from "../scripts/curiosity.mjs";
import {
  mockCuriosityCatalog,
  packAndOpenMagazine,
  waitForCuriosityBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  gotoApp,
  readCachePaths,
  readTable,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";

/**
 * T9c — Wikipedia curiosity reads.
 *
 * News feeds go quiet on a long flight, so the build also writes an evergreen
 * Wikipedia chapter. Two things are proven without a deploy or real network:
 *
 *  1. the pure normaliser (`scripts/curiosity.mjs`) turns Wikimedia's featured
 *     payload into ordered, de-duplicated, readable items;
 *  2. a curiosity-only catalog packs, opens and reads like any other Topic
 *     Chapter — no special casing anywhere in the app.
 */

// `page.route` cannot intercept service-worker requests, so packing specs run
// with the worker blocked; Cache Storage still works from the page context.
test.use({ serviceWorkers: "block" });

/** One day of the Wikimedia featured feed, shaped exactly like the real API. */
function featuredDay(overrides: Record<string, unknown> = {}) {
  return {
    date: "2026-11-30",
    tfa: {
      type: "standard",
      titles: { normalized: "Lighthouse_keepers", display: "Lighthouse keepers" },
      extract: "A <b>lighthouse</b> keeper &amp; the storms they kept watch over.",
      thumbnail: {
        source:
          "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/keeper.jpg/320px-keeper.jpg",
        width: 320,
        height: 240,
      },
      content_urls: {
        desktop: { page: "https://en.wikipedia.org/wiki/Lighthouse_keepers" },
      },
    },
    onthisday: [
      {
        year: 1874,
        text: "The first stone was laid.",
        pages: [
          {
            titles: { normalized: "First_light" },
            extract: "The first light was lit.",
            content_urls: { desktop: { page: "https://en.wikipedia.org/wiki/First_light" } },
          },
        ],
      },
      {
        year: 1969,
        text: "A landing.",
        pages: [
          {
            titles: { normalized: "Moon_landing" },
            extract: "A crew walked on the Moon.",
            content_urls: { desktop: { page: "https://en.wikipedia.org/wiki/Moon_landing" } },
          },
        ],
      },
      {
        // The same Featured Article, listed again under On This Day.
        year: 1900,
        pages: [
          {
            titles: { normalized: "Lighthouse_keepers" },
            extract: "Duplicate entry that must not become a second card.",
            content_urls: {
              desktop: { page: "https://en.wikipedia.org/wiki/Lighthouse_keepers" },
            },
          },
        ],
      },
    ],
    ...overrides,
  };
}

test("normalises a Wikimedia featured day into ordered curiosity reads", async () => {
  const items = pickCuriosityItems(featuredDay(), { day: "2026-11-30", maxItems: 4 });

  // Featured Article first, then On This Day newest year first, de-duplicated.
  expect(items.map((item) => item.title)).toEqual([
    "Lighthouse keepers",
    "Moon landing",
    "First light",
  ]);
  expect(items[0].kind).toBe("featured");
  expect(items[0].url).toBe("https://en.wikipedia.org/wiki/Lighthouse_keepers");
  expect(items[0].summary).toBe("A lighthouse keeper & the storms they kept watch over.");
  expect(items[0].imageSrc).toContain("/320px-keeper.jpg");
  expect(items[0].publishedAt).toBe("2026-11-30T00:00:00.000Z");
  expect(items[1].year).toBe(1969);

  // Underscored titles, entities and wiki markup never reach a card.
  expect(curiosityTitle("Lighthouse_keepers &amp; the_sea")).toBe(
    "Lighthouse keepers & the sea"
  );
  expect(curiosityTitle("<i>Moon</i>_landing")).toBe("Moon landing");

  // The preview is one clamped, entity-decoded line.
  const excerpt = curiosityExcerpt(`word ${"x".repeat(400)}`);
  expect(excerpt.length).toBeLessThanOrEqual(220);
  expect(excerpt.endsWith("…")).toBe(true);
  // Issue fix — a full stop at the cut must not become "graves.…".
  expect(curiosityExcerpt(`${"g".repeat(218)}. tail`)).toBe(`${"g".repeat(218)}…`);

  // Issue fix — one 44-minute Wikipedia entry must not swallow a short flight.
  // Anything past ~3,000 words (~14 min at 220 wpm) is skipped.
  expect(CURIOSITY_MAX_WORDS).toBe(3000);
  expect(isCuriosityTooLong(2999)).toBe(false);
  expect(isCuriosityTooLong(CURIOSITY_MAX_WORDS)).toBe(false);
  expect(isCuriosityTooLong(3001)).toBe(true);
  expect(isCuriosityTooLong("junk")).toBe(false);
  expect(isCuriosityTooLong(undefined)).toBe(false);

  // Malformed payloads degrade to "no reads", never to a crash or a blank card.
  expect(pickCuriosityItems(null)).toEqual([]);
  expect(pickCuriosityItems({})).toEqual([]);
  expect(isFeaturedPayload({})).toBe(false);
  expect(isFeaturedPayload({ tfa: {} })).toBe(true);
  expect(isFeaturedPayload({ onthisday: [{ year: 1 }] })).toBe(true);
  expect(isFeaturedPayload("nope")).toBe(false);

  // An item with no title or no link is skipped, and the cap is honoured.
  const partial = pickCuriosityItems(
    featuredDay({
      tfa: { titles: {}, extract: "No title here." },
      onthisday: [{ year: 2000, pages: [{ titles: { normalized: "Moon_landing" } }] }],
    }),
    { day: "2026-11-30" }
  );
  expect(partial.map((item) => item.title)).toEqual(["Moon landing"]);

  expect(
    pickCuriosityItems(featuredDay(), { day: "2026-11-30", maxItems: 2 })
  ).toHaveLength(2);
  expect(
    pickCuriosityItems(featuredDay(), { day: "2026-11-30", maxItems: 99 }).length
  ).toBeLessThanOrEqual(CURIOSITY_MAX_ARTICLES);

  // Issue fix — `feeds.json` speaks `maxArticles`; the builder used to read only
  // `maxItems` and silently fell back to the 6 default, ignoring the declared 10.
  expect(resolveCuriosityLimit({ maxArticles: 10 })).toBe(10);
  expect(resolveCuriosityLimit({ maxItems: 7 })).toBe(7);
  expect(resolveCuriosityLimit({ maxArticles: 10, maxItems: 7 })).toBe(10);
  expect(resolveCuriosityLimit({ maxArticles: 0, maxItems: "junk" })).toBe(
    CURIOSITY_MAX_ARTICLES
  );
  expect(resolveCuriosityLimit(undefined)).toBe(CURIOSITY_MAX_ARTICLES);
  expect(resolveCuriosityLimit({})).toBe(CURIOSITY_MAX_ARTICLES);

  // Archive days descend from the build date and never exceed the ceiling.
  expect(curiosityDayKeys("2026-11-30", 2)).toEqual(["2026-11-30", "2026-11-29"]);
  expect(curiosityDayKeys("2026-11-30", 99)).toHaveLength(CURIOSITY_MAX_DAYS);
  expect(curiosityDayKeys("not-a-date")).toEqual([]);

  // One URL for the feed, one for the readable HTML, one for the reader link.
  expect(curiosityFeedUrl("2026-11-30")).toMatch(/\/2026\/11\/30$/);
  expect(curiosityArticleUrl("Lighthouse keepers")).toContain("Lighthouse_keepers");
  expect(curiosityArticleHtmlUrl("Lighthouse keepers")).toContain(
    "/api/rest_v1/page/html/"
  );

  // The chapter is an ordinary topic payload + index entry.
  const payload = curiosityTopicPayload([{ estimatedBytes: 100 }], "2026-11-30T00:00:00.000Z");
  expect(payload.topic).toEqual({ id: CURIOSITY_TOPIC_ID, name: CURIOSITY_TOPIC_NAME });
  expect(payload.articles).toHaveLength(1);

  const entry = curiosityIndexEntry([{ estimatedBytes: 100 }, { estimatedBytes: 50 }]);
  expect(entry).toMatchObject({
    id: CURIOSITY_TOPIC_ID,
    name: CURIOSITY_TOPIC_NAME,
    articleCount: 2,
    estimatedBytes: 150,
    file: "./data/topics/light.json",
  });
  // The index entry also advertises the shared word/region stats every pill
  // uses; the exact region shape is owned by `feed-regions.mjs`.
  expect(entry.wordCount).toBe(0);
  expect(entry.regions.global).toMatchObject({ articleCount: 2, estimatedBytes: 150 });
});

test("the feed builder folds the Wikipedia reads into the Light & Fun chapter", async () => {
  const builder = await fs.readFile(
    path.join(process.cwd(), "scripts", "build-feeds.mjs"),
    "utf-8"
  );

  expect(builder).toContain('from "./curiosity.mjs"');
  expect(builder).toContain("await buildCuriosity(");
  // Issue — Wikipedia reads are merged into the Light & Fun topic payload
  // instead of appending a separate twelfth `curiosity` pill to the index.
  expect(builder).toContain("const curiosityArticles = await buildCuriosity(");
  expect(builder).toContain("topic.id === CURIOSITY_TOPIC_ID");
  expect(builder).toContain("...curiosityArticles");
  expect(builder).not.toContain("curiosityEntry");
  // Issue fix — the declared cap is read through one pure resolver.
  expect(builder).toContain("resolveCuriosityLimit(settings)");
  expect(builder).not.toContain("settings?.maxItems || CURIOSITY_MAX_ARTICLES");
  // Readability + the shared sanitize/localize pipeline, not a bespoke fetcher.
  expect(builder).toContain("curiosityArticleHtmlUrl(item.title)");
  expect(builder).toContain("localizeImages(cleanHtml, item.url");

  // Issue fix — oversized Wikipedia entries are skipped, and the loop keeps
  // looking at the next item so a chapter is never cut short by one of them.
  expect(builder).toContain("isCuriosityTooLong(wordCount)");
  expect(builder).toContain("for (const item of items) {");
  expect(builder).not.toContain("items.slice(0, maxArticles)");
  expect(builder).toContain("if (articles.length >= maxArticles) break;");

  const config = JSON.parse(
    await fs.readFile(path.join(process.cwd(), "feeds.json"), "utf-8")
  );
  expect(config.curiosity.enabled).toBe(true);
  expect(config.curiosity.days).toBeGreaterThan(0);
  expect(config.curiosity.days).toBeLessThanOrEqual(CURIOSITY_MAX_DAYS);
  // The declared limit is the one the builder must honour.
  expect(resolveCuriosityLimit(config.curiosity)).toBe(config.curiosity.maxArticles);
  expect(config.curiosity.maxArticles).toBeGreaterThan(CURIOSITY_MAX_ARTICLES);
});

test("a curiosity-only edition packs, opens and reads like any chapter", async ({
  page,
}) => {
  const errors = watchForErrors(page);

  await mockCuriosityCatalog(page);
  await gotoApp(page);
  await waitForCuriosityBoardingCard(page);

  await packAndOpenMagazine(page);

  // The cover belongs to the Light & Fun chapter and says so.
  await expect(page.getByTestId(`chapter-${CURIOSITY_TOPIC_ID}`)).toContainText(
    CURIOSITY_TOPIC_NAME
  );
  await expect(page.getByTestId("cover-story")).toContainText("curiosity read 1");
  await expect(page.getByTestId("cover-story")).toContainText("Wikipedia");

  // All three reads are stored with their bodies, so the chapter is readable
  // offline rather than only its card titles.
  const contents = (await readTable<{ id: string; topicId: string; sourceName: string }>(
    page,
    "articleContent"
  )) ?? [];
  expect(contents.map((row) => row.id).sort()).toEqual([
    "light-1",
    "light-2",
    "light-3",
  ]);
  expect(contents.every((row) => row.topicId === CURIOSITY_TOPIC_ID)).toBe(true);
  expect(contents.every((row) => row.sourceName === "Wikipedia")).toBe(true);

  const packed = await waitForAnalyticsEvent(page, "pack_completed");
  expect(packed.props?.status).toBe("ready");
  expect(packed.props?.articleCount).toBe(3);

  // The chapter's photos are verified into Cache Storage like any story hero.
  const cached = await readCachePaths(page);
  expect(cached.images.some((entry) => entry.endsWith("light-2.webp"))).toBe(true);

  // A curiosity read opens in the ordinary cabin reader.
  await page.getByTestId("open-light-2").click();
  await expect(page.getByTestId("reader-title")).toContainText("curiosity read 2");
  await expect(page.getByTestId("reader-body")).toContainText("word");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("article-reader")).toHaveCount(0);

  expectNoErrors(errors);
});

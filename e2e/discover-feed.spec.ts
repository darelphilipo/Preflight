import { expect, test, type Page } from "@playwright/test";
import {
  GENERATED_AT,
  IMAGE_BYTES,
  makeArticle,
  type TestArticle,
  type TestIndex,
  type TestTopicPayload,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  watchForErrors,
} from "./support/harness";

/**
 * Issue — the `All stories` page reads like a magazine, not a feed.
 *
 * A newest-first list clusters whatever desk published last: three tech
 * headlines from one publisher in a row. The fixture makes that clustering
 * explicit (four tech stories, two from one publisher) and proves the merged
 * page alternates chapters and publishers while a single chapter pill keeps its
 * ordinary newest-first order.
 *
 * Both viewports run this file: mobile 390x844 and desktop 1280x800.
 */

test.use({ serviceWorkers: "block" });

const MINUTE = 60 * 1000;

function article(
  index: number,
  topicId: string,
  sourceId: string,
  sourceName: string,
  minutesAgo: number
): TestArticle {
  return {
    ...makeArticle(index, topicId),
    sourceId,
    sourceName,
    publishedAt: new Date(Date.parse(GENERATED_AT) - minutesAgo * MINUTE).toISOString(),
  };
}

/** Four tech (two per publisher), two science, two world — newest first. */
const DISCOVER_TOPICS: TestTopicPayload[] = [
  {
    generatedAt: GENERATED_AT,
    topic: { id: "tech", name: "Tech" },
    articles: [
      article(1, "tech", "ars-technica", "Ars Technica", 0),
      article(2, "tech", "ars-technica", "Ars Technica", 10),
      article(3, "tech", "the-verge", "The Verge", 20),
      article(4, "tech", "the-verge", "The Verge", 30),
    ],
  },
  {
    generatedAt: GENERATED_AT,
    topic: { id: "science", name: "Science" },
    articles: [
      article(1, "science", "quanta", "Quanta Magazine", 40),
      article(2, "science", "quanta", "Quanta Magazine", 50),
    ],
  },
  {
    generatedAt: GENERATED_AT,
    topic: { id: "world", name: "News" },
    articles: [
      article(1, "world", "bbc-world", "BBC World", 60),
      article(2, "world", "bbc-world", "BBC World", 70),
    ],
  },
];

const DISCOVER_INDEX: TestIndex = {
  version: 2,
  generatedAt: GENERATED_AT,
  totalArticles: 8,
  totalImagesBytes: 8 * IMAGE_BYTES.byteLength,
  topics: DISCOVER_TOPICS.map((payload) => ({
    id: payload.topic.id,
    name: payload.topic.name,
    articleCount: payload.articles.length,
    wordCount: payload.articles.length * 3000,
    estimatedBytes: payload.articles.length * 12_000,
    file: `./data/topics/${payload.topic.id}.json`,
  })),
};

async function mockDiscoverCatalog(page: Page): Promise<void> {
  await page.route("**/data/index.json", (route) => route.fulfill({ json: DISCOVER_INDEX }));
  await page.route("**/data/topics/*.json", (route) => {
    const file = new URL(route.request().url()).pathname.split("/").pop() ?? "";
    const id = file.replace(/\.json$/, "");
    const payload = DISCOVER_TOPICS.find((topic) => topic.topic.id === id) ?? DISCOVER_TOPICS[0];
    return route.fulfill({ json: payload });
  });
  await page.route("**/data/images/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES })
  );
}

async function cardIds(page: Page): Promise<string[]> {
  return page
    .locator('article[data-testid^="story-"]')
    .evaluateAll((cards) => cards.map((card) => card.getAttribute("data-testid") ?? ""));
}

test.describe("Discover-style All stories", () => {
  test("interleaves chapters and publishers on the front page", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockDiscoverCatalog(page);
    await gotoApp(page);
    await page.getByRole("button", { name: "Download for flight" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline", {
      timeout: 20_000,
    });

    await page.getByTestId("open-edition").click();
    await expect(page.getByTestId("cover-story")).toBeVisible();
    // The newest story with a verified photo still leads the magazine.
    await expect(page.getByTestId("cover-story")).toContainText("tech story 1");

    // Newest-first would be tech-2, tech-3, tech-4, science-1, science-2,
    // world-1, world-2. The merged page alternates instead.
    await expect
      .poll(() => cardIds(page))
      .toEqual([
        "story-tech-2",
        "story-science-1",
        "story-world-1",
        "story-tech-3",
        "story-science-2",
        "story-world-2",
        "story-tech-4",
      ]);

    // No adjacent card repeats a chapter or a publisher.
    const topics = await page
      .locator('article[data-testid^="story-"]')
      .evaluateAll((cards) =>
        cards.map((card) => card.querySelector('[data-testid^="story-topic-"]')?.textContent ?? "")
      );
    for (let index = 1; index < topics.length; index += 1) {
      expect(topics[index], `card ${index} repeats the previous chapter`).not.toBe(topics[index - 1]);
    }

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("a single chapter keeps its newest-first order", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockDiscoverCatalog(page);
    await gotoApp(page);
    await page.getByRole("button", { name: "Download for flight" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline", {
      timeout: 20_000,
    });
    await page.getByTestId("open-edition").click();
    await expect(page.getByTestId("cover-story")).toBeVisible();

    await page.getByTestId("chapter-tech").click();
    await expect
      .poll(() => cardIds(page))
      .toEqual(["story-tech-2", "story-tech-3", "story-tech-4"]);

    // Back to the merged page: interleaving returns without a reload.
    await page.getByTestId("chapter-all").click();
    await expect.poll(() => cardIds(page)).toHaveLength(7);
    await expect
      .poll(() => cardIds(page))
      .toEqual([
        "story-tech-2",
        "story-science-1",
        "story-world-1",
        "story-tech-3",
        "story-science-2",
        "story-world-2",
        "story-tech-4",
      ]);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

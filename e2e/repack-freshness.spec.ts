import { expect, test, type Page } from "@playwright/test";
import { waitForBoardingCard } from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  watchForErrors,
} from "./support/harness";

/**
 * Issue — repacking must rotate the Cover Story and lead with unread stories.
 *
 * The fixture is deliberately too big for a 1-hour flight: two chapters of five
 * 4,000-word stories (40,000 words) against a 2.5× buffered budget (33,000
 * words), so the first pack holds eight stories — tech-1 through tech-4 and
 * science-1 through science-4. Finishing every Tech story then rotates the cover
 * to the newest unread story, and a fresh pack finally spends its budget on the
 * unread tech-5 instead of re-downloading the read tech-4.
 *
 * Runs on BOTH viewports: mobile (390x844) and desktop (1280x800).
 */

test.use({ serviceWorkers: "block" });

const GENERATED_AT = "2026-12-01T00:00:00.000Z";

type TestStory = {
  id: string;
  topicId: string;
  sourceId: string;
  sourceName: string;
  title: string;
  publishedAt: string;
  url: string;
  excerpt: string;
  html: string;
  imageUrls: string[];
  wordCount: number;
  readMinutes: number;
  estimatedBytes: number;
};

function story(topicId: "tech" | "science", index: number): TestStory {
  const offset = topicId === "tech" ? 0 : 30 * 60 * 1000;
  return {
    id: `${topicId}-${index}`,
    topicId,
    sourceId: topicId === "tech" ? "ars-technica" : "quanta",
    sourceName: topicId === "tech" ? "Ars Technica" : "Quanta",
    title: `${topicId} story ${index}`,
    publishedAt: new Date(
      Date.parse(GENERATED_AT) - index * 3_600_000 - offset
    ).toISOString(),
    url: `https://example.com/${topicId}/${index}`,
    excerpt: `A long read from the ${topicId} desk.`,
    // Pictureless on purpose: the pack stays fast and the cover falls back to
    // the newest story with a body, which is exactly the rotation under test.
    html: `<p>${"word ".repeat(4000)}</p>`,
    imageUrls: [],
    wordCount: 4000,
    readMinutes: 18,
    estimatedBytes: 12_000,
  };
}

const TOPIC_NAMES = { tech: "Tech", science: "Science" } as const;

const FRESHNESS_INDEX = {
  version: 2,
  generatedAt: GENERATED_AT,
  totalArticles: 10,
  totalImagesBytes: 0,
  topics: [
    {
      id: "tech",
      name: TOPIC_NAMES.tech,
      articleCount: 5,
      wordCount: 20_000,
      estimatedBytes: 60_000,
      file: "./data/topics/tech.json",
    },
    {
      id: "science",
      name: TOPIC_NAMES.science,
      articleCount: 5,
      wordCount: 20_000,
      estimatedBytes: 60_000,
      file: "./data/topics/science.json",
    },
  ],
};

const FRESHNESS_TOPICS: Record<string, unknown> = {
  tech: {
    generatedAt: GENERATED_AT,
    topic: { id: "tech", name: TOPIC_NAMES.tech },
    articles: [1, 2, 3, 4, 5].map((index) => story("tech", index)),
  },
  science: {
    generatedAt: GENERATED_AT,
    topic: { id: "science", name: TOPIC_NAMES.science },
    articles: [1, 2, 3, 4, 5].map((index) => story("science", index)),
  },
};

async function mockFreshnessCatalog(page: Page): Promise<void> {
  await page.route("**/data/index.json", (route) =>
    route.fulfill({ json: FRESHNESS_INDEX })
  );
  await page.route("**/data/topics/*.json", (route) => {
    const id = route.request().url().endsWith("/science.json")
      ? "science"
      : "tech";
    return route.fulfill({ json: FRESHNESS_TOPICS[id] });
  });
  await page.route("**/data/images/**", (route) =>
    route.fulfill({ status: 404, body: "" })
  );
}

async function pack(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Download for flight" }).click();
  await expect(page.getByTestId("flight-ready")).toContainText("Ready offline", {
    timeout: 20_000,
  });
  await page.getByTestId("open-edition").click();
  await expect(page.getByTestId("cover-story")).toBeVisible();
}

test.describe("repack freshness", () => {
  test("rotates the cover and spends the next flight on unread stories", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await mockFreshnessCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await pack(page);

    // First pack: eight stories, newest first, tech-1 on the cover.
    await expect(page.getByTestId("cover-title")).toHaveText("tech story 1");
    await expect(page.getByTestId("story-tech-4")).toBeVisible();

    // Finish every Tech story from the first pack.
    for (const id of ["tech-1", "tech-2", "tech-3", "tech-4"]) {
      await page.getByTestId(`mark-read-${id}`).click();
      await expect(page.getByTestId(`mark-read-${id}`)).toHaveAttribute(
        "aria-pressed",
        "true"
      );
    }

    // The cover rotates off the finished story to the newest unread one.
    await expect(page.getByTestId("cover-title")).toHaveText("science story 1");

    // A fresh copy from the same choices.
    await primaryNav(page).getByRole("button", { name: "Preflight" }).click();
    await waitForBoardingCard(page);
    await expect(page.getByTestId("flight-ready")).toBeVisible();
    await page.getByTestId("repack").click();
    await page.getByRole("button", { name: "Download a fresh copy" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline", {
      timeout: 20_000,
    });
    await page.getByTestId("open-edition").click();
    await expect(page.getByTestId("cover-story")).toBeVisible();

    // The unread tech-5 now travels; the finished tech-4 gave up its slot.
    await expect(page.getByTestId("story-tech-5")).toBeVisible();
    await expect(page.getByTestId("story-tech-4")).toHaveCount(0);
    await expect(page.getByTestId("mark-read-tech-4")).toHaveCount(0);

    // Reading state survives the replace: tech-1 is still finished.
    await expect(page.getByTestId("mark-read-tech-1")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    // And the cover still prefers the unread front page.
    await expect(page.getByTestId("cover-title")).toHaveText("science story 1");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

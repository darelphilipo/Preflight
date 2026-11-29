import { expect, type Page } from "@playwright/test";

/**
 * Deterministic catalog fixture shared by the packing specs.
 *
 * `public/data/` is generated at deploy time and is gitignored, so every spec
 * that exercises the boarding card mocks the same tiny catalog itself. Keeping
 * one fixture here means a change to the payload shape (or the "4 stories"
 * summary wording) is fixed once instead of per spec.
 *
 * Two topics × two stories keeps a 1-hour pack (≈11k words) partially filled at
 * three stories, which is enough to prove word-budget selection.
 */

export const GENERATED_AT = "2026-11-29T00:00:00.000Z";

/** 43-byte 1x1 GIF — any non-empty body proves the image really reached cache. */
export const IMAGE_BYTES = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  "base64"
);

export type TestArticle = {
  id: string;
  topicId: string;
  sourceName: string;
  title: string;
  publishedAt: string;
  url: string;
  html: string;
  imageUrls: string[];
  wordCount: number;
  readMinutes: number;
  estimatedBytes: number;
};

export type TestTopic = {
  id: string;
  name: string;
  articleCount: number;
  estimatedBytes: number;
  file: string;
};

export type TestIndex = {
  version: number;
  generatedAt: string;
  totalArticles: number;
  totalImagesBytes: number;
  topics: TestTopic[];
};

export type TestTopicPayload = {
  generatedAt: string;
  topic: { id: string; name: string };
  articles: TestArticle[];
};

export function makeArticle(index: number, topicId: string): TestArticle {
  return {
    id: `${topicId}-${index}`,
    topicId,
    sourceName: topicId === "tech" ? "Ars Technica" : "Quanta",
    title: `${topicId} story ${index}`,
    publishedAt: new Date(Date.parse(GENERATED_AT) - index * 3_600_000).toISOString(),
    url: `https://example.com/${topicId}/${index}`,
    html: `<p>${"word ".repeat(120)}</p>`,
    imageUrls: [`./data/images/${topicId}-${index}.webp`],
    wordCount: 3000,
    readMinutes: 14,
    estimatedBytes: 12_000,
  };
}

export const CATALOG_INDEX: TestIndex = {
  version: 2,
  generatedAt: GENERATED_AT,
  totalArticles: 4,
  totalImagesBytes: 4 * IMAGE_BYTES.byteLength,
  topics: [
    {
      id: "tech",
      name: "Tech & Engineering",
      articleCount: 2,
      estimatedBytes: 24_000,
      file: "./data/topics/tech.json",
    },
    {
      id: "science",
      name: "Science & Space",
      articleCount: 2,
      estimatedBytes: 24_000,
      file: "./data/topics/science.json",
    },
  ],
};

export const CATALOG_TOPICS: Record<string, TestTopicPayload> = {
  tech: {
    generatedAt: GENERATED_AT,
    topic: { id: "tech", name: "Tech & Engineering" },
    articles: [makeArticle(1, "tech"), makeArticle(2, "tech")],
  },
  science: {
    generatedAt: GENERATED_AT,
    topic: { id: "science", name: "Science & Space" },
    articles: [makeArticle(1, "science"), makeArticle(2, "science")],
  },
};

/** Serve the catalog: index + both topic payloads + tiny images. */
export async function mockCatalog(page: Page): Promise<{ imageRequests: () => number }> {
  let imageRequests = 0;

  page.on("request", (request) => {
    if (new URL(request.url()).pathname.includes("/data/images/")) imageRequests += 1;
  });

  await page.route("**/data/index.json", (route) => route.fulfill({ json: CATALOG_INDEX }));
  await page.route("**/data/topics/*.json", (route) => {
    const id = route.request().url().endsWith("/science.json") ? "science" : "tech";
    return route.fulfill({ json: CATALOG_TOPICS[id] });
  });
  await page.route("**/data/images/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES })
  );

  return { imageRequests: () => imageRequests };
}

/** Wait for the card to have read the catalog and lit every topic pill. */
export async function waitForBoardingCard(page: Page): Promise<void> {
  await expect(page.getByTestId("catalog-summary")).toContainText("4 stories");
  await expect(page.getByTestId("topic-pill-tech")).toHaveAttribute("aria-pressed", "true");
}

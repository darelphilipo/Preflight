import { expect, test, type Page } from "@playwright/test";
import {
  DB_NAME,
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  readTable,
  waitForAnalyticsEvent,
  watchForErrors,
  type AnalyticsEventRow,
} from "./support/harness";

/**
 * T2c — Per-topic flight packer & offline verifier.
 *
 * The packer is the one component that deliberately uses the network, so the
 * whole suite runs with the service worker blocked: `page.route` cannot see
 * requests issued from inside a service worker, and a real SW would make the
 * mocked catalog/image fixtures non-deterministic. Cache Storage itself works
 * fine without a worker (it is a page-context API).
 *
 * Fixtures mirror `scripts/build-feeds.mjs` exactly: `index.json` + one
 * `topics/<id>.json` payload + `data/images/*.webp`.
 */

test.use({ serviceWorkers: "block" });

const GENERATED_AT = "2026-11-29T00:00:00.000Z";
/** 43-byte 1x1 GIF — any non-empty body is enough to prove Cache Storage writes. */
const IMAGE_BYTES = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  "base64"
);

type TestArticle = {
  id: string;
  topicId: string;
  sourceId: string;
  sourceName: string;
  title: string;
  byline: string;
  publishedAt: string;
  url: string;
  excerpt: string;
  html: string;
  heroImage: string;
  imageUrls: string[];
  wordCount: number;
  readMinutes: number;
  estimatedBytes: number;
};

type TestTopic = {
  id: string;
  name: string;
  articleCount: number;
  estimatedBytes: number;
  file: string;
};

type TestIndex = {
  version: number;
  generatedAt: string;
  totalArticles: number;
  totalImagesBytes: number;
  topics: TestTopic[];
};

type TestEdition = {
  id: string;
  packedAt: number;
  flightMinutes: number;
  totalBytes: number;
  articleCount: number;
  verifiedImageCount: number;
  status: string;
};

type TestArticleRow = {
  id: string;
  editionId: string;
  topicId: string;
  verifiedOffline: boolean;
  verifiedImageCount: number;
};

function makeArticle(index: number, overrides: Partial<TestArticle> = {}): TestArticle {
  const id = `article-${index}`;
  return {
    id,
    topicId: "tech",
    sourceId: "ars-technica",
    sourceName: "Ars Technica",
    title: `Story ${index}`,
    byline: "Test Author",
    publishedAt: new Date(Date.parse(GENERATED_AT) - index * 3_600_000).toISOString(),
    url: `https://example.com/${id}`,
    excerpt: "A calm offline story.",
    html: `<p>${"word ".repeat(120)}</p>`,
    heroImage: `./data/images/story-${index}.webp`,
    imageUrls: [`./data/images/story-${index}.webp`],
    // 3,000 words each means a 1-hour pack (11k words) fits exactly three.
    wordCount: 3000,
    readMinutes: 14,
    estimatedBytes: 12_000,
    ...overrides,
  };
}

const TECH_ARTICLES = [makeArticle(1), makeArticle(2), makeArticle(3)];

const INDEX: TestIndex = {
  version: 2,
  generatedAt: GENERATED_AT,
  totalArticles: 5,
  totalImagesBytes: 5 * IMAGE_BYTES.byteLength,
  topics: [
    {
      id: "tech",
      name: "Tech & Engineering",
      articleCount: 3,
      estimatedBytes: 36_000,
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

const TECH_TOPIC = {
  generatedAt: GENERATED_AT,
  topic: { id: "tech", name: "Tech & Engineering" },
  articles: TECH_ARTICLES,
};

/** Write the `selectedTopics` preference before the pack runs. */
async function seedSelectedTopics(page: Page, topicIds: string[]): Promise<void> {
  await page.evaluate(
    async ({ dbName, value }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(dbName);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });

      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction("preferences", "readwrite");
          tx.objectStore("preferences").put({
            key: "selectedTopics",
            value,
            updatedAt: Date.now(),
          });
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        });
      } finally {
        db.close();
      }
    },
    { dbName: DB_NAME, value: topicIds }
  );
}

/** Read the paths of every entry in the two packer caches. */
async function readCachePaths(page: Page) {
  return page.evaluate(async () => {
    const toPath = (request: Request) => new URL(request.url).pathname;
    const images = await caches.open("preflight-images-v1");
    const catalog = await caches.open("preflight-catalog-v1");

    return {
      images: (await images.keys()).map(toPath),
      catalog: (await catalog.keys()).map(toPath),
    };
  });
}

test.describe("flight packer", () => {
  test("packs only the selected topic and verifies every image offline", async ({ page }) => {
    const errors = watchForErrors(page);
    const requested: string[] = [];

    page.on("request", (request) => {
      requested.push(new URL(request.url()).pathname);
    });

    await page.route("**/data/index.json", (route) => route.fulfill({ json: INDEX }));
    await page.route("**/data/topics/*.json", (route) => {
      if (route.request().url().endsWith("/data/topics/tech.json")) {
        return route.fulfill({ json: TECH_TOPIC });
      }
      return route.fulfill({ status: 404, body: "not found" });
    });
    await page.route("**/data/images/**", (route) =>
      route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES })
    );

    await gotoApp(page);
    await expect(page.getByTestId("catalog-summary")).toContainText("5 stories");

    // The database is created on boot; seed the traveller's topic choice, then
    // reload so the packer reads it like a real second visit.
    await expect
      .poll(async () => (await readTable(page, "preferences")) !== null, {
        message: "Dexie should exist before seeding preferences",
      })
      .toBe(true);
    await seedSelectedTopics(page, ["tech"]);

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();

    await page.getByRole("button", { name: "Pack for flight" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("Flight ready", {
      timeout: 20_000,
    });

    // Only the selected topic was downloaded — never the unselected chapter.
    expect(requested.some((path) => path.endsWith("/data/topics/tech.json"))).toBe(true);
    expect(requested.some((path) => path.endsWith("/data/topics/science.json"))).toBe(false);

    // Dexie: exactly one verified edition with three offline articles.
    const editions = (await readTable<TestEdition>(page, "editions")) ?? [];
    expect(editions).toHaveLength(1);
    const edition = editions[0];
    expect(edition.status).toBe("ready");
    expect(edition.flightMinutes).toBe(60);
    expect(edition.articleCount).toBe(3);
    expect(edition.verifiedImageCount).toBe(3);
    expect(edition.totalBytes).toBeGreaterThan(0);

    const articles = (await readTable<TestArticleRow>(page, "articles")) ?? [];
    expect(articles).toHaveLength(3);
    expect(articles.every((row) => row.editionId === edition.id)).toBe(true);
    expect(articles.every((row) => row.topicId === "tech")).toBe(true);
    expect(articles.every((row) => row.verifiedOffline)).toBe(true);
    expect(articles.every((row) => row.verifiedImageCount === 1)).toBe(true);

    // Cache Storage: images plus the catalog payloads a packed edition needs.
    const cached = await readCachePaths(page);
    expect(cached.images.filter((path) => path.endsWith(".webp"))).toHaveLength(3);
    expect(cached.catalog.some((path) => path.endsWith("/data/index.json"))).toBe(true);
    expect(cached.catalog.some((path) => path.endsWith("/data/topics/tech.json"))).toBe(true);

    // Anonymous analytics: counts only, no titles or URLs.
    const started = await waitForAnalyticsEvent(page, "pack_started");
    expect(started.props).toMatchObject({
      topics: 1,
      topicIds: "tech",
      flightMinutes: 60,
      imageMode: "full",
    });

    const completed = await waitForAnalyticsEvent(page, "pack_completed");
    expect(completed.props).toMatchObject({
      status: "ready",
      articleCount: 3,
      verifiedImageCount: 3,
      totalImages: 3,
    });
    expect(completed.props).not.toHaveProperty("url");
    expect(completed.isOffline).toBe(false);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("isolates a broken image instead of failing the whole pack", async ({ page }) => {
    const errors = watchForErrors(page);

    await page.route("**/data/index.json", (route) =>
      route.fulfill({
        json: { ...INDEX, totalArticles: 3, topics: [INDEX.topics[0]] },
      })
    );
    await page.route("**/data/topics/tech.json", (route) =>
      route.fulfill({ json: TECH_TOPIC })
    );
    await page.route("**/data/images/**", (route) => {
      if (route.request().url().includes("story-2")) {
        return route.fulfill({ status: 500, body: "image backend down" });
      }
      return route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES });
    });

    await gotoApp(page);
    await page.getByRole("button", { name: "Pack for flight" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("1 image missing", {
      timeout: 20_000,
    });

    const editions = (await readTable<TestEdition>(page, "editions")) ?? [];
    expect(editions).toHaveLength(1);
    expect(editions[0].status).toBe("partial");
    expect(editions[0].articleCount).toBe(3);
    expect(editions[0].verifiedImageCount).toBe(2);

    const articles = (await readTable<TestArticleRow>(page, "articles")) ?? [];
    expect(articles).toHaveLength(3);
    // Every article is still readable offline — only its image is missing.
    expect(articles.every((row) => row.verifiedOffline)).toBe(true);
    expect(articles.find((row) => row.id === "article-2")?.verifiedImageCount).toBe(0);
    expect(
      articles.filter((row) => row.id !== "article-2").every((row) => row.verifiedImageCount === 1)
    ).toBe(true);

    const completed = await waitForAnalyticsEvent(page, "pack_completed");
    expect(completed.props).toMatchObject({
      status: "partial",
      articleCount: 3,
      verifiedImageCount: 2,
      totalImages: 3,
    });

    const queued = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
    expect(queued.some((row) => row.name === "pack_failed")).toBe(false);

    await expectNoHorizontalOverflow(page);
    // The 500 is the fixture: Chromium logs every failed resource load, so this
    // one expected network error is explicitly allowed.
    expectNoErrors(errors, { allowConsole: [/status of 500/] });
  });
});

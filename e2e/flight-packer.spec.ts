import { expect, test, type Page } from "@playwright/test";
import {
  planPack,
  type CatalogArticle,
  type TopicPayload,
} from "../src/lib/flightPacker";
import {
  DB_NAME,
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  readCachePaths,
  readTable,
  seedTable,
  waitForAnalyticsEvent,
  watchForErrors,
  type AnalyticsEventRow,
} from "./support/harness";
import {
  mockCatalog,
  packAndOpenMagazine,
  toggleSimulatedOffline,
  waitForBoardingCard,
} from "./support/catalogFixture";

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
    // 3,000 words each: a 1-hour pack (13,200 words, 23,100 buffered) holds all
    // three, so this fixture is about selection and images, not the budget edge.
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
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline", {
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
    await expect(page.getByTestId("flight-ready")).toContainText("1 photo missing", {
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

  /**
   * Issue #45 — a long story at the head of a chapter must not end the draw.
   *
   * Before this, `planPack()` shifted each queue's head once per round: if every
   * head was too big for the remaining budget the loop exited, leaving smaller
   * stories behind those heads unpacked. This is a pure engine case (no browser,
   * no network) so it proves the rule itself, not the UI around it.
   */
  test("scans past an oversized story instead of under-filling the edition", () => {
    const story = (index: number, topicId: string, wordCount: number): CatalogArticle => ({
      id: `${topicId}-${index}`,
      topicId,
      sourceId: topicId,
      sourceName: topicId,
      title: `${topicId} story ${index}`,
      publishedAt: new Date(
        Date.parse(GENERATED_AT) - index * 3_600_000
      ).toISOString(),
      url: `https://example.com/${topicId}/${index}`,
      excerpt: "A calm offline story.",
      html: "<p>word</p>",
      wordCount,
      readMinutes: Math.max(1, Math.round(wordCount / 220)),
      estimatedBytes: 12_000,
    });

    const queue = (topicId: string): CatalogArticle[] => [
      story(1, topicId, 500),
      // A 20,000-word read is larger than a 1-hour budget (13,200 words).
      story(2, topicId, 20_000),
      ...Array.from({ length: 20 }, (_, offset) => story(offset + 3, topicId, 500)),
    ];

    const payloads: TopicPayload[] = [
      { topic: { id: "tech", name: "Tech" }, articles: queue("tech") },
      { topic: { id: "science", name: "Science" }, articles: queue("science") },
    ];

    const plan = planPack(payloads, 60, undefined, 1);

    // Both chapters keep feeding the draw: 13,000 words of small stories fit.
    expect(plan.articles).toHaveLength(26);
    expect(plan.wordCount).toBe(13_000);
    expect(plan.articles.some((article) => article.wordCount === 20_000)).toBe(false);
    expect(plan.articles.filter((article) => article.topicId === "tech")).toHaveLength(13);
    expect(plan.articles.filter((article) => article.topicId === "science")).toHaveLength(13);
  });

  /**
   * Issue #45 — a repack must never cost the traveller a bookmark.
   *
   * The shared fixture packs all four stories. `science story 2` is bookmarked
   * and given a highlight, then the flight is repacked without the `science`
   * chapter: the story is no longer part of the edition, but its row, body,
   * highlight and cached photo must all survive — and `tech story 1`, which is
   * bookmarked *and* still packed, keeps its read state.
   */
  test("keeps bookmarked stories, highlights and photos across a repack", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    // Bookmark + finish the cover story (it stays in the next edition).
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await page.getByTestId("reader-bookmark").click();
    await expect(page.getByTestId("reader-bookmark")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("reader-scroll").evaluate((element) => {
      element.scrollTop = element.scrollHeight - element.clientHeight;
    });
    await expect(page.getByTestId("reader-finished")).toBeVisible();

    // Bookmark the last story too: this one the repack will drop.
    for (let step = 0; step < 3; step += 1) {
      await page.getByTestId("reader-next").click();
    }
    await expect(page.getByTestId("reader-title")).toHaveText("science story 2");
    await page.getByTestId("reader-bookmark").click();
    await expect(page.getByTestId("reader-bookmark")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    // A kept passage on the soon-to-be-dropped story, exactly as the reader writes it.
    await seedTable(page, "highlights", [
      {
        articleId: "science-2",
        text: "A kept passage about deep ocean mapping.",
        note: "Kept for the connection.",
        createdAt: Date.now(),
      },
    ]);

    // Repack without the science chapter.
    await primaryNav(page).getByRole("button", { name: "Pre-Flight" }).click();
    await page.getByTestId("repack").click();
    await page.getByTestId("topic-pill-science").click();
    await expect(page.getByTestId("topic-pill-science")).toHaveAttribute(
      "aria-pressed",
      "false"
    );
    await page.getByRole("button", { name: "Pack for flight" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline", {
      timeout: 20_000,
    });

    // Dexie: the two new tech stories plus the kept science bookmark.
    const articles =
      (await readTable<{
        id: string;
        editionId: string;
        isBookmarked: boolean;
        isRead: boolean;
        scrollProgress: number;
      }>(page, "articles")) ?? [];
    expect(articles.map((row) => row.id).sort()).toEqual(["science-2", "tech-1", "tech-2"]);

    const keptBookmark = articles.find((row) => row.id === "science-2");
    expect(keptBookmark?.isBookmarked).toBe(true);

    // The story that stayed in the edition keeps its bookmark *and* read state.
    const merged = articles.find((row) => row.id === "tech-1");
    expect(merged?.isBookmarked).toBe(true);
    expect(merged?.isRead).toBe(true);
    expect(merged?.scrollProgress ?? 0).toBeGreaterThan(0.5);

    const contents =
      (await readTable<{ id: string; heroImage?: string | null }>(page, "articleContent")) ?? [];
    expect(contents.map((row) => row.id).sort()).toEqual(["science-2", "tech-1", "tech-2"]);
    // The dropped story keeps its photo reference (the photo itself is asserted below).
    expect(contents.find((row) => row.id === "science-2")?.heroImage).toBe(
      "./data/images/science-2.webp"
    );

    // Cache Storage: the kept bookmark's photo survives, the dropped story's does not.
    const cached = await readCachePaths(page);
    expect(cached.images.some((path) => path.endsWith("/science-2.webp"))).toBe(true);
    expect(cached.images.some((path) => path.endsWith("/science-1.webp"))).toBe(false);
    expect(cached.images.some((path) => path.endsWith("/tech-1.webp"))).toBe(true);

    // The receipt counts what was kept (a number, never a title).
    await expect
      .poll(async () => {
        const rows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
        return rows.filter((row) => row.name === "pack_completed").at(-1)?.props.keptBookmarks;
      })
      .toBe(2);

    // The Saved tab still has the story and its passage — no "Removed story".
    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await expect(page.getByTestId("saved-story-science-2")).toContainText("science story 2");
    const highlight = page.locator('[data-testid^="saved-highlight-"]');
    await expect(highlight).toContainText("A kept passage about deep ocean mapping.");
    await expect(highlight).toContainText("From science story 2 · Quanta");
    await expect(highlight).not.toContainText("Removed story");

    // And it still opens with the radios off: the body never left the device.
    await toggleSimulatedOffline(page);
    await page.getByTestId("open-saved-science-2").click();
    await expect(page.getByTestId("reader-title")).toHaveText("science story 2");
    await expect(page.getByTestId("reader-body")).toContainText("word word");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  /**
   * Issue #45 — a saved topic that no longer exists must be pruned, not trusted.
   *
   * A build can retire a chapter; a returning traveller's saved choice would then
   * light nothing, and the card would demand a topic they cannot see. The stale
   * slug is dropped on load (and rewritten to Dexie) and the defaults take over.
   */
  test("prunes a stale saved topic instead of demanding one that is gone", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    await expect
      .poll(async () => (await readTable(page, "preferences")) !== null, {
        message: "Dexie should exist before seeding preferences",
      })
      .toBe(true);
    await seedSelectedTopics(page, ["removed-topic"]);

    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForBoardingCard(page);

    // No ghost error: the catalog's own topics are selected instead.
    await expect(page.getByText("Pick at least one topic to pack.")).toHaveCount(0);
    await expect(page.getByTestId("topic-pill-tech")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("topic-pill-science")).toHaveAttribute("aria-pressed", "true");

    // The dead slug is gone from the saved choice too, not just from the render.
    await expect
      .poll(async () => {
        const rows = (await readTable<{ key: string; value: unknown }>(page, "preferences")) ?? [];
        return rows.find((row) => row.key === "selectedTopics")?.value;
      })
      .toEqual(["tech", "science"]);

    // And the card can pack immediately.
    await page.getByRole("button", { name: "Pack for flight" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline", {
      timeout: 20_000,
    });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

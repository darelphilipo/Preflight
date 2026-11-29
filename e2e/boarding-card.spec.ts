import { expect, test, type Page } from "@playwright/test";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  readTable,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";

/**
 * T3a — Calm boarding card (Mode 1).
 *
 * Proves the three-tap promise: pick a topic pill, pick a flight length, press
 * Pack for flight. The suite mocks the catalog payloads so it never depends on
 * third-party RSS availability, and blocks the service worker so `page.route`
 * can see the packer's own fetches (a worker would bypass Playwright routing).
 */

test.use({ serviceWorkers: "block" });

const GENERATED_AT = "2026-11-29T00:00:00.000Z";
/** 43-byte 1x1 GIF — any non-empty body proves the image really reached cache. */
const IMAGE_BYTES = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  "base64"
);

type TestArticle = {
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

function makeArticle(index: number, topicId: string): TestArticle {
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

const INDEX = {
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

const TOPICS: Record<string, { generatedAt: string; topic: { id: string; name: string }; articles: TestArticle[] }> = {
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

type TestEdition = {
  id: string;
  flightMinutes: number;
  articleCount: number;
  verifiedImageCount: number;
  totalBytes: number;
  status: string;
};

type PreferenceRow = { key: string; value: unknown; updatedAt: number };

/** Serve a deterministic catalog: index + both topic payloads + tiny images. */
async function mockCatalog(page: Page): Promise<{ imageRequests: () => number }> {
  let imageRequests = 0;

  page.on("request", (request) => {
    if (new URL(request.url()).pathname.includes("/data/images/")) imageRequests += 1;
  });

  await page.route("**/data/index.json", (route) => route.fulfill({ json: INDEX }));
  await page.route("**/data/topics/*.json", (route) => {
    const id = route.request().url().endsWith("/science.json") ? "science" : "tech";
    return route.fulfill({ json: TOPICS[id] });
  });
  await page.route("**/data/images/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES })
  );

  return { imageRequests: () => imageRequests };
}

/** Wait for the card to have read the catalog and lit every topic pill. */
async function waitForBoardingCard(page: Page): Promise<void> {
  await expect(page.getByTestId("catalog-summary")).toContainText("4 stories");
  await expect(page.getByTestId("topic-pill-tech")).toHaveAttribute("aria-pressed", "true");
}

test.describe("boarding card", () => {
  test("packs in three taps and reports a verified flight", async ({ page }) => {
    const errors = watchForErrors(page);
    const requested: string[] = [];
    page.on("request", (request) => requested.push(new URL(request.url()).pathname));

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // Tap 1 — drop the topic we do not want this flight.
    const science = page.getByTestId("topic-pill-science");
    await science.click();
    await expect(science).toHaveAttribute("aria-pressed", "false");

    // Tap 2 — a three-hour flight.
    await page.getByTestId("flight-length-180").click();
    await expect(page.getByTestId("flight-length-180")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("flight-length-badge")).toHaveText("3 hours");

    // Tap 3 — pack.
    await page.getByRole("button", { name: "Pack for flight" }).click();

    const ready = page.getByTestId("flight-ready");
    await expect(ready).toContainText("Flight ready", { timeout: 20_000 });
    await expect(ready).toContainText("2 stories");
    await expect(ready).toContainText("2 images verified offline");

    // The storage meter always states the ceiling in plain megabytes.
    await expect(page.getByTestId("storage-meter")).toContainText("of 45 MB");

    // Only the chosen chapter was downloaded.
    expect(requested.some((path) => path.endsWith("/data/topics/tech.json"))).toBe(true);
    expect(requested.some((path) => path.endsWith("/data/topics/science.json"))).toBe(false);

    const editions = (await readTable<TestEdition>(page, "editions")) ?? [];
    expect(editions).toHaveLength(1);
    expect(editions[0]).toMatchObject({
      flightMinutes: 180,
      articleCount: 2,
      verifiedImageCount: 2,
      status: "ready",
    });
    expect(editions[0].totalBytes).toBeGreaterThan(0);

    // Anonymous analytics: topic slugs and counts only, never titles or URLs.
    const selected = await waitForAnalyticsEvent(page, "topics_selected");
    expect(selected.props).toMatchObject({ count: 1, topicIds: "tech" });

    const length = await waitForAnalyticsEvent(page, "flight_length_changed");
    expect(length.props).toMatchObject({ minutes: 180 });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("remembers topic, length and image-lite choices across a reload", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    await page.getByTestId("topic-pill-science").click();
    await page.getByTestId("flight-length-360").click();
    await page.getByRole("switch", { name: "Image-lite" }).click();
    await expect(page.getByRole("switch", { name: "Image-lite" })).toHaveAttribute(
      "aria-checked",
      "true"
    );

    // Everything is written to Dexie, not held in React state.
    await expect
      .poll(async () => {
        const rows = (await readTable<PreferenceRow>(page, "preferences")) ?? [];
        const byKey = new Map(rows.map((row) => [row.key, row.value]));
        return {
          selectedTopics: byKey.get("selectedTopics"),
          flightMinutes: byKey.get("flightMinutes"),
          imageMode: byKey.get("imageMode"),
        };
      })
      .toEqual({
        selectedTopics: ["tech"],
        flightMinutes: 360,
        imageMode: "lite",
      });

    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForBoardingCard(page);

    await expect(page.getByTestId("topic-pill-tech")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("topic-pill-science")).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId("flight-length-360")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("flight-length-badge")).toHaveText("6+ hours");
    await expect(page.getByRole("switch", { name: "Image-lite" })).toHaveAttribute(
      "aria-checked",
      "true"
    );

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("image-lite packs text-first and downloads no images", async ({ page }) => {
    const errors = watchForErrors(page);
    const catalog = await mockCatalog(page);

    await gotoApp(page);
    await waitForBoardingCard(page);

    await page.getByRole("switch", { name: "Image-lite" }).click();
    await page.getByRole("button", { name: "Pack for flight" }).click();

    const ready = page.getByTestId("flight-ready");
    await expect(ready).toContainText("Flight ready", { timeout: 20_000 });
    await expect(ready).toContainText("0 images verified offline");

    expect(catalog.imageRequests()).toBe(0);

    const editions = (await readTable<TestEdition>(page, "editions")) ?? [];
    expect(editions).toHaveLength(1);
    expect(editions[0]).toMatchObject({
      // 1h ≈ 11k words, 3k per story: three stories fit, the fourth is skipped.
      articleCount: 3,
      verifiedImageCount: 0,
      status: "ready",
    });

    const mode = await waitForAnalyticsEvent(page, "image_mode_changed");
    expect(mode.props).toMatchObject({ imageMode: "lite" });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("refuses to pack with no topic selected", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    await page.getByTestId("topic-pill-tech").click();
    await page.getByTestId("topic-pill-science").click();

    await expect(page.getByText("Pick at least one topic to pack.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Pack for flight" })).toBeDisabled();

    const editions = (await readTable<TestEdition>(page, "editions")) ?? [];
    expect(editions).toHaveLength(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

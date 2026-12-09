import { expect, test, type Page } from "@playwright/test";
import {
  CATALOG_INDEX,
  CATALOG_TOPICS,
  mockCatalog,
  waitForBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";

/**
 * Issue — "Peek inside before packing".
 *
 * A cold visitor can read three real stories from the topics they already chose
 * before downloading anything. The teaser cards are painted straight from
 * `index.json` (mounting the card reads no `/data/topics/*.json` file); only the
 * tapped sample's chapter is read, lazily, to fill the real cabin reader with its
 * `Sample preview` pill and sticky **Download for flight** bar. Back closes it.
 *
 * A failed catalog read is also retryable here: one tap on **Retry** (or the
 * device coming back online) re-runs the index read instead of dead-ending.
 *
 * Runs on BOTH viewports: mobile (390x844) and desktop (1280x800).
 */

test.use({ serviceWorkers: "block" });

async function openBoardingCard(page: Page) {
  await gotoApp(page);
  await waitForBoardingCard(page);
  await expect(page.getByTestId("sample-preview")).toBeVisible();
}

test.describe("sample preview", () => {
  test("paints its cards without reading a topic file", async ({ page }) => {
    const errors = watchForErrors(page);
    const topicRequests: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (path.includes("/data/topics/")) topicRequests.push(path);
    });

    await mockCatalog(page);
    await openBoardingCard(page);

    const preview = page.getByTestId("sample-preview");
    await expect(
      preview.locator('button[data-testid^="preview-card-"]')
    ).toHaveCount(3);

    // The whole point of the index teasers: mounting `#preflight` reads no
    // chapter payload at all.
    expect(topicRequests.filter((path) => path.endsWith(".json"))).toEqual([]);

    // The body is read lazily, and only for the chapter the traveller opened.
    await preview.getByTestId("preview-card-tech-1").click();
    await expect(page.getByTestId("reader-title")).toHaveText("tech story 1");
    expect(topicRequests.some((path) => path.endsWith("/data/topics/tech.json"))).toBe(
      true
    );

    // Anonymous receipt: the chapter slug only, never the title or URL.
    const opened = await waitForAnalyticsEvent(page, "preview_sample_opened");
    expect(opened.props).toEqual({ topicId: "tech" });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("shows three real stories from the selected topics", async ({ page }) => {
    const errors = watchForErrors(page);
    const { imageRequests } = await mockCatalog(page);

    await openBoardingCard(page);

    const preview = page.getByTestId("sample-preview");
    await expect(preview).toContainText("Peek inside before packing");

    // Round-robin across tech + science: tech-1, science-1, tech-2.
    await expect(preview.getByTestId("preview-card-tech-1")).toBeVisible();
    await expect(preview.getByTestId("preview-card-science-1")).toBeVisible();
    await expect(preview.getByTestId("preview-card-tech-2")).toBeVisible();
    await expect(
      preview.locator('button[data-testid^="preview-card-"]')
    ).toHaveCount(3);

    // Source, reading time and the serif headline are all on the card.
    const card = preview.getByTestId("preview-card-tech-1");
    await expect(card).toContainText("Ars Technica · 14 min read");
    await expect(card).toContainText("tech story 1");
    await expect(card).toContainText("Preview");

    // A peek is text only: no photo is downloaded for it.
    expect(imageRequests()).toBe(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("follows the topic pills", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await openBoardingCard(page);

    const preview = page.getByTestId("sample-preview");
    await expect(
      preview.locator('button[data-testid^="preview-card-"]')
    ).toHaveCount(3);

    // Drop Science: only Tech stories remain, and the list shrinks with it.
    await page.getByTestId("topic-pill-science").click();
    await expect(
      page.getByTestId("topic-pill-science")
    ).toHaveAttribute("aria-pressed", "false");
    await expect(preview.getByTestId("preview-card-science-1")).toHaveCount(0);
    await expect(
      preview.locator('button[data-testid^="preview-card-"]')
    ).toHaveCount(2);
    await expect(preview.getByTestId("preview-card-tech-1")).toBeVisible();
    await expect(preview.getByTestId("preview-card-tech-2")).toBeVisible();

    // Add it back: the three-story mix returns.
    await page.getByTestId("topic-pill-science").click();
    await expect(preview.getByTestId("preview-card-science-1")).toBeVisible();
    await expect(
      preview.locator('button[data-testid^="preview-card-"]')
    ).toHaveCount(3);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("opens a sample in the reader and Back returns to the card", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await openBoardingCard(page);

    const card = page.getByTestId("preview-card-tech-1");
    await card.click();

    await expect(page.getByTestId("article-reader")).toBeVisible();
    await expect(page.getByTestId("reader-title")).toHaveText("tech story 1");
    await expect(page.getByTestId("reader-sample-pill")).toHaveText(
      "Sample preview"
    );
    // A sample is not on this device: no bookmark, no minutes-left pill.
    await expect(page.getByTestId("reader-bookmark")).toHaveCount(0);
    await expect(page.getByTestId("reader-progress-pill")).toHaveCount(0);

    // The sticky footer keeps the one next step in reach.
    const download = page.getByTestId("preview-download");
    await expect(download).toBeVisible();
    await expect(download).toContainText("Download for flight");
    await expect(page.getByTestId("reader-bar")).toHaveAttribute(
      "data-hidden",
      "false"
    );

    // Browser/Android Back closes the sample, not the app.
    await page.goBack();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect(page.getByTestId("sample-preview")).toBeVisible();
    await expect(page.getByTestId("boarding-pass-header")).toBeVisible();

    // The X (here: the reader's own Back control) consumes the entry too.
    await card.click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("starts the real download from the sample footer", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await openBoardingCard(page);

    await page.getByTestId("preview-card-tech-1").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();

    await page.getByTestId("preview-download").click();

    // The sample closes and the boarding card packs the chosen flight.
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect(page.getByTestId("flight-ready")).toContainText(
      "Ready offline",
      { timeout: 20_000 }
    );
    await expect(page.getByTestId("open-edition")).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("an older index offers one quiet button before reading a chapter", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    const topicRequests: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (path.includes("/data/topics/")) topicRequests.push(path);
    });

    await mockCatalog(page);
    // A deployed index from before `samples` existed: no teasers to paint.
    const legacyIndex = { ...CATALOG_INDEX };
    delete legacyIndex.samples;
    await page.route("**/data/index.json", (route) =>
      route.fulfill({ json: legacyIndex })
    );

    await gotoApp(page);
    await waitForBoardingCard(page);

    // Nothing is fetched on mount; the card waits for a real tap.
    const preview = page.getByTestId("sample-preview");
    const fetchButton = preview.getByTestId("preview-fetch");
    await expect(fetchButton).toBeVisible();
    await expect(fetchButton).toHaveText("Preview sample stories");
    expect(topicRequests).toEqual([]);

    await fetchButton.click();

    await expect(
      preview.locator('button[data-testid^="preview-card-"]')
    ).toHaveCount(3);
    await expect(preview.getByTestId("preview-card-tech-1")).toBeVisible();
    await expect(preview.getByTestId("preview-card-science-1")).toBeVisible();
    await expect(preview.getByTestId("preview-card-tech-2")).toBeVisible();
    await expect(preview.getByTestId("preview-fetch")).toHaveCount(0);

    // Only the two selected chapters were read, never the third (there is none).
    expect(topicRequests).toHaveLength(2);
    expect(topicRequests.some((path) => path.endsWith("/data/topics/tech.json"))).toBe(
      true
    );
    expect(
      topicRequests.some((path) => path.endsWith("/data/topics/science.json"))
    ).toBe(true);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

test.describe("catalog retry", () => {
  test("a failed catalog read is retryable on tap", async ({ page }) => {
    const errors = watchForErrors(page);
    let calls = 0;

    await page.route("**/data/index.json", (route) => {
      calls += 1;
      return calls === 1
        ? route.fulfill({ status: 404, body: "not found" })
        : route.fulfill({ json: CATALOG_INDEX });
    });
    await page.route("**/data/topics/*.json", (route) => {
      const id = route.request().url().endsWith("/science.json")
        ? "science"
        : "tech";
      return route.fulfill({ json: CATALOG_TOPICS[id] });
    });

    await gotoApp(page);
    await expect(page.getByTestId("catalog-summary")).toContainText(
      "Catalog unavailable"
    );

    const retry = page.getByTestId("catalog-retry");
    await expect(retry).toBeVisible();
    await retry.click();

    await waitForBoardingCard(page);
    await expect(page.getByTestId("catalog-retry")).toHaveCount(0);
    await expect(page.getByTestId("sample-preview")).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors, { allowConsole: [/404/] });
  });

  test("retries once when the device comes back online", async ({ page }) => {
    const errors = watchForErrors(page);
    let ready = false;

    await page.route("**/data/index.json", (route) =>
      ready
        ? route.fulfill({ json: CATALOG_INDEX })
        : route.fulfill({ status: 404, body: "not found" })
    );
    await page.route("**/data/topics/*.json", (route) => {
      const id = route.request().url().endsWith("/science.json")
        ? "science"
        : "tech";
      return route.fulfill({ json: CATALOG_TOPICS[id] });
    });

    await gotoApp(page);
    await expect(page.getByTestId("catalog-retry")).toBeVisible();

    // The network comes back: one automatic retry, no tap required.
    ready = true;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));

    await waitForBoardingCard(page);
    await expect(page.getByTestId("catalog-retry")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors, { allowConsole: [/404/] });
  });
});

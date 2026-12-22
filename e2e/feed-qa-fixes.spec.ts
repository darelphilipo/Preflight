import { expect, test } from "@playwright/test";
import {
  CATALOG_TOPICS,
  mockCatalog,
  packAndOpenMagazine,
  pngBytes,
  waitForBoardingCard,
  type TestTopicPayload,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  watchForErrors,
} from "./support/harness";

/**
 * Weekly Feed QA — NASA Image of the Day.
 *
 * The pipeline now resolves NASA's canonical feed URL, tolerates its generic
 * image content types, retries once, and falls back to the article page's
 * `og:image`. Whichever path packed the story, it must reach the device with a
 * real, verified thumbnail on both the story card and inside the reader.
 *
 * `mockCatalog` serves a 1×1 GIF for the shared fixture; this spec replaces the
 * NASA card's photo with a 640×360 PNG so the browser really decodes it.
 */

test.use({ serviceWorkers: "block" });

test.describe("weekly Feed QA fixes", () => {
  test("NASA Image of the Day keeps a decodable thumbnail on the card and in the reader", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await mockCatalog(page);

    const nasaStory = {
      ...CATALOG_TOPICS.tech.articles[1],
      sourceId: "nasa-iotd",
      sourceName: "NASA Image of the Day",
      title: "Space Out in the Large Magellanic Cloud",
      excerpt: "A satellite galaxy of our Milky Way.",
      html: [
        '<figure><img src="./data/images/nasa-iotd.webp" alt="The Large Magellanic Cloud" loading="lazy" /></figure>',
        "<p>The Large Magellanic Cloud, imaged by NASA’s Nancy Grace Roman Space Telescope.</p>",
      ].join(""),
      imageUrls: ["./data/images/nasa-iotd.webp"],
      heroImage: "./data/images/nasa-iotd.webp",
      wordCount: 40,
      readMinutes: 1,
      estimatedBytes: 12_000,
    };

    const topics: Record<string, TestTopicPayload> = {
      ...CATALOG_TOPICS,
      tech: {
        ...CATALOG_TOPICS.tech,
        articles: [CATALOG_TOPICS.tech.articles[0], nasaStory],
      },
    };

    await page.route("**/data/topics/*.json", (route) => {
      const id = route.request().url().endsWith("/science.json") ? "science" : "tech";
      return route.fulfill({ json: topics[id] });
    });
    await page.route("**/data/images/nasa-iotd.webp", (route) =>
      route.fulfill({ status: 200, contentType: "image/png", body: pngBytes(640, 360) })
    );

    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    const card = page.getByTestId("story-tech-2");
    await expect(card).toContainText("NASA Image of the Day");
    const thumb = page.getByTestId("thumb-tech-2");
    await expect(thumb).toBeVisible();
    await expect
      .poll(() => thumb.evaluate((img) => (img as HTMLImageElement).naturalWidth))
      .toBe(640);

    await page.getByTestId("open-tech-2").click();
    await expect(page.getByTestId("reader-title")).toHaveText(
      "Space Out in the Large Magellanic Cloud"
    );
    const bodyImage = page.getByTestId("reader-body").locator("img").first();
    await expect(bodyImage).toBeVisible();
    await expect
      .poll(() => bodyImage.evaluate((img) => (img as HTMLImageElement).naturalWidth))
      .toBe(640);

    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

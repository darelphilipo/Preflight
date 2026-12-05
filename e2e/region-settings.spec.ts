import { expect, test, type Page } from "@playwright/test";
import {
  GENERATED_AT,
  IMAGE_BYTES,
  makeArticle,
  packAndOpenMagazine,
  waitForBoardingCard,
  type TestArticle,
  type TestIndex,
  type TestTopicPayload,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";

/**
 * Regional feed localization (browser, both viewports).
 *
 * `feeds.json` tags a few regional publishers; the packer keeps them only for a
 * matching flight and Settings offers a coarse override. No GPS, no IP lookup
 * and no server: the region comes from the device's time zone and the choice is
 * one `preflight:region` localStorage value.
 *
 * The service worker is blocked so `page.route` can serve the mocked catalog.
 */

test.use({ serviceWorkers: "block" });

const REGION_ARTICLES: TestArticle[] = [
  {
    ...makeArticle(1, "tech"),
    id: "global-1",
    sourceId: "bbc-world",
    sourceName: "BBC World",
    title: "Global headline",
  },
  {
    ...makeArticle(2, "tech"),
    id: "hindu-1",
    sourceId: "the-hindu",
    sourceName: "The Hindu",
    title: "India headline",
    regions: ["IN"],
  },
  {
    ...makeArticle(3, "tech"),
    id: "abc-1",
    sourceId: "abc-australia",
    sourceName: "ABC News Australia",
    title: "Australia headline",
    regions: ["AU"],
  },
];

const REGION_TOPICS: Record<string, TestTopicPayload> = {
  tech: {
    generatedAt: GENERATED_AT,
    topic: { id: "tech", name: "Tech & AI" },
    articles: REGION_ARTICLES,
  },
};

const REGION_INDEX: TestIndex = {
  version: 2,
  generatedAt: GENERATED_AT,
  totalArticles: REGION_ARTICLES.length,
  totalImagesBytes: REGION_ARTICLES.length * IMAGE_BYTES.byteLength,
  topics: [
    {
      id: "tech",
      name: "Tech & AI",
      articleCount: REGION_ARTICLES.length,
      estimatedBytes: REGION_ARTICLES.length * 12_000,
      file: "./data/topics/tech.json",
    },
  ],
};

async function mockRegionCatalog(page: Page): Promise<void> {
  await page.route("**/data/index.json", (route) => route.fulfill({ json: REGION_INDEX }));
  await page.route("**/data/topics/tech.json", (route) =>
    route.fulfill({ json: REGION_TOPICS.tech })
  );
  await page.route("**/data/images/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES })
  );
}

/** Seed the stored preference before the app boots (a returning traveller). */
async function seedRegion(page: Page, region: "IN" | "global"): Promise<void> {
  await page.addInitScript((value) => {
    window.localStorage.setItem("preflight:region", value);
  }, region);
}

async function openSettings(page: Page) {
  await page.getByTestId("open-settings").click();
  const dialog = page.getByTestId("settings-modal");
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe("news region settings", () => {
  test("offers an Auto (detected) choice, persists an override, and closes on Back", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await gotoApp(page);

    const dialog = await openSettings(page);
    await expect(dialog.getByRole("heading", { name: "News region" })).toBeVisible();

    const select = dialog.getByTestId("region-select");
    await expect(select).toBeVisible();
    await expect(select).toHaveValue("auto");

    // The auto label names the device's own coarse suggestion, e.g. "Auto (US)".
    await expect(select.locator("option").first()).toHaveText(/^Auto \(.+\)$/);
    for (const label of [
      "Global",
      "India",
      "US",
      "UK",
      "Europe",
      "Australia",
      "Canada",
      "Asia-Pacific",
    ]) {
      await expect(select.locator("option", { hasText: label }).first()).toBeAttached();
    }

    await select.selectOption("IN");
    await expect(select).toHaveValue("IN");
    expect(await page.evaluate(() => localStorage.getItem("preflight:region"))).toBe("IN");

    const changed = await waitForAnalyticsEvent(page, "region_changed");
    expect(changed.props).toEqual({ region: "IN" });

    // The choice survives a reload (localStorage, not React state).
    await page.reload({ waitUntil: "domcontentloaded" });
    const reopened = await openSettings(page);
    await expect(reopened.getByTestId("region-select")).toHaveValue("IN");

    // Settings owns a history entry, so real Back closes it in place.
    await page.goBack();
    await expect(page.getByTestId("settings-modal")).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("an India flight carries The Hindu beside global news, never ABC Australia", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await seedRegion(page, "IN");
    await mockRegionCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    await expect(page.getByTestId("story-hindu-1")).toBeVisible();
    await expect(page.getByTestId("story-source-hindu-1")).toContainText("The Hindu");
    await expect(page.getByTestId("story-abc-1")).toHaveCount(0);
    await expect(page.getByTestId("cover-title")).toHaveText("Global headline");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("an explicit Global flight carries only global stories", async ({ page }) => {
    const errors = watchForErrors(page);
    await seedRegion(page, "global");
    await mockRegionCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    await expect(page.getByTestId("cover-title")).toHaveText("Global headline");
    await expect(page.getByTestId("story-hindu-1")).toHaveCount(0);
    await expect(page.getByTestId("story-abc-1")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

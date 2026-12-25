import { expect, test, type Page } from "@playwright/test";
import {
  CATALOG_TOPICS,
  mockCatalog,
  packAndOpenMagazine,
  waitForBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";

/**
 * Share a story, and open a friend's link. Runs on BOTH viewports.
 *
 * `vite preview` answers `/preflight/s/<id>/` with the app shell, exactly like
 * the generated story page, so only `story.json` has to be mocked here.
 */

test.use({ serviceWorkers: "block" });

const ARTICLE = CATALOG_TOPICS.tech.articles[0];
const LINK = `s/${ARTICLE.id}/`;

async function stubShare(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const scope = window as unknown as { __shared: unknown[] };
    scope.__shared = [];
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: async (data: unknown) => void scope.__shared.push(data),
    });
  });
}

const shared = (page: Page) =>
  page.evaluate(() => (window as unknown as { __shared: unknown[] }).__shared);

async function openLink(page: Page, body: unknown, status = 200): Promise<void> {
  await mockCatalog(page);
  await page.route("**/s/*/story.json", (route) => route.fulfill({ status, json: body }));
  await page.goto(LINK);
}

test.describe("sharing a story", () => {
  test("the reader bar and the end of the story share a Preflight link", async ({ page }) => {
    const errors = watchForErrors(page);
    await stubShare(page);
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);
    await page.getByTestId("open-cover-story").click();

    await expect(page.getByTestId("reader-title")).toHaveText(ARTICLE.title);
    const button = page.getByTestId("reader-share");
    await expect(button).toBeVisible();
    const box = await button.boundingBox();
    expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(44);
    await button.click();
    const event = await waitForAnalyticsEvent(page, "story_shared");
    expect(event.props).toEqual({ method: "native", surface: "reader_bar" });
    await page.getByTestId("reader-share-end").click();

    const payload = {
      title: ARTICLE.title,
      text: `${ARTICLE.title} (${ARTICLE.sourceName})`,
      url: `https://pre-flight.in/s/${ARTICLE.id}/`,
    };
    await expect.poll(() => shared(page)).toEqual([payload, payload]);
    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the six-button bar fits a 320px phone", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);
    await page.getByTestId("open-cover-story").click();

    const spill = await page.getByTestId("reader-bar").evaluate((bar) =>
      [...bar.querySelectorAll("button")]
        .filter((node) => node.scrollWidth > node.clientWidth + 1 || node.clientWidth < 40)
        .map((node) => `${node.getAttribute("aria-label")} ${node.scrollWidth}/${node.clientWidth}`)
    );
    expect(spill).toEqual([]);
  });
});

test.describe("opening a friend's link", () => {
  test("opens the story, credits the publisher, and Back lands on Preflight", async ({ page }) => {
    const errors = watchForErrors(page);
    await openLink(page, { topicName: "Tech & Engineering", article: ARTICLE });

    await expect(page.getByTestId("reader-title")).toHaveText(ARTICLE.title);
    await expect(page.getByTestId("reader-sample-pill")).toHaveText("Shared story");
    await expect(page.getByTestId("reader-original")).toHaveAttribute("href", ARTICLE.url);
    await expect(page.getByTestId("reader-original")).toContainText(ARTICLE.sourceName);
    await expect(page.getByTestId("preview-download")).toBeVisible();
    await expect(page.getByTestId("reader-share-end")).toHaveCount(1);
    const event = await waitForAnalyticsEvent(page, "shared_story_opened");
    expect(event.props).toEqual({ result: "story" });
    await expectNoHorizontalOverflow(page);

    // A discarded phone tab reloads the same address and gets the story back.
    await page.reload();
    await expect(page.getByTestId("reader-title")).toHaveText(ARTICLE.title);

    await page.goBack();
    await expect(page.getByTestId("reader-title")).toHaveCount(0);
    await waitForBoardingCard(page);
    await expect(page).toHaveURL(/\/preflight\/#preflight$/);
    await expect(primaryNav(page).getByRole("button", { name: "Preflight" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    expectNoErrors(errors);
  });

  test("closing the story from the bar also returns to the plain address", async ({ page }) => {
    await openLink(page, { topicName: "Tech", article: ARTICLE });
    await page.getByTestId("reader-back").click();
    await waitForBoardingCard(page);
    await expect(page).toHaveURL(/\/preflight\/#preflight$/);
    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await primaryNav(page).getByRole("button", { name: "Preflight" }).click();
    await waitForBoardingCard(page);
    await expect(page.getByTestId("reader-title")).toHaveCount(0);
  });

  test("Download from a shared story starts a real download", async ({ page }) => {
    await openLink(page, { topicName: "Tech", article: ARTICLE });
    await page.getByTestId("preview-download").click();
    await expect(page).toHaveURL(/\/preflight\/#read$/, { timeout: 20_000 });
  });

  test("a story that left shows its headline, the original link and today's stories", async ({
    page,
  }) => {
    await openLink(page, {
      gone: true,
      title: "Yesterday's headline",
      sourceName: "BBC",
      url: "https://example.com/old",
    });

    const notice = page.getByTestId("shared-story-notice");
    await expect(notice).toContainText("no longer on Preflight");
    await expect(notice).toContainText("Yesterday's headline");
    await expect(page.getByTestId("shared-story-original")).toHaveAttribute(
      "href",
      "https://example.com/old"
    );
    await expect(page.getByTestId("sample-preview")).toBeVisible();
    await expect(page).toHaveURL(/\/preflight\/#preflight$/);
    await expectNoHorizontalOverflow(page);

    await page.getByTestId("shared-story-dismiss").click();
    await expect(notice).toHaveCount(0);
  });

  test("an unknown story never dead-ends", async ({ page }) => {
    // No mock: the preview server answers with the app's own HTML.
    await mockCatalog(page);
    await page.goto("s/never-heard-of-it/");
    await expect(page.getByTestId("shared-story-notice")).toContainText("no longer on Preflight");
    await waitForBoardingCard(page);
  });

  test("a failed request can be retried", async ({ page }) => {
    let calls = 0;
    await mockCatalog(page);
    await page.route("**/s/*/story.json", (route) => {
      calls += 1;
      return calls === 1
        ? route.abort()
        : route.fulfill({ json: { topicName: "Tech", article: ARTICLE } });
    });
    await page.goto(LINK);
    await page.getByTestId("shared-story-retry").click();
    await expect(page.getByTestId("reader-title")).toHaveText(ARTICLE.title);
  });
});

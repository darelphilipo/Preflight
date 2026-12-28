import { expect, test, type Page, type Route } from "@playwright/test";
import {
  CATALOG_INDEX,
  LANDING_CATALOG_INDEX,
  LANDING_DEFAULT_TOPIC_IDS,
  downloadForFlight,
  mockCatalog,
  mockLandingCatalog,
  openReadyPreflight,
  packAndOpenMagazine,
  waitForBoardingCard,
  waitForLandingBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  readTable,
  waitForAnalyticsEvent,
  watchForErrors,
  type AnalyticsEventRow,
} from "./support/harness";

/**
 * v2.3d — enabled custom feeds pack into offline editions under `My Feeds`.
 *
 * The optional RSS proxy is still off in the public build: with no proxy URL
 * (or no enabled feed) packing is byte-for-byte the same four-story catalog
 * download and makes zero proxy requests. When a proxy and enabled feeds are
 * configured, `packEdition()` fetches them in parallel with the chosen topics,
 * isolates a broken feed to itself, keeps `my-feeds` out of `selectedTopics`,
 * and the packed custom stories work offline in the edition, reader, Triage
 * deck and content filters. Cancelling a repack while feeds are in flight is a
 * quiet stop that keeps the previous edition.
 *
 * Runs on BOTH viewports: mobile (390x844) and desktop (1280x800).
 */

test.use({ serviceWorkers: "block" });

const PROXY_URL = "https://proxy.example/rss";
const FEED_A = "https://blog.example/feed.xml";
const FEED_B = "https://journal.example/atom.xml";
const FEED_A_LINK = "https://blog.example/posts";
const FEED_B_LINK = "https://journal.example/posts";

type SeedFeed = {
  id: string;
  title: string;
  url: string;
  enabled: boolean;
};

type SeedOptions = {
  proxyUrl?: string;
  feeds?: SeedFeed[];
};

async function seedCustomFeeds(page: Page, options: SeedOptions = {}): Promise<void> {
  await page.addInitScript(
    ({ feeds, proxyUrl }: { feeds: SeedFeed[]; proxyUrl: string | null }) => {
      if (proxyUrl) {
        (
          window as unknown as { __PREFLIGHT_RSS_PROXY_URL__?: string }
        ).__PREFLIGHT_RSS_PROXY_URL__ = proxyUrl;
      }

      try {
        localStorage.setItem(
          "preflight:customFeeds",
          JSON.stringify(
            feeds.map((feed) => ({
              ...feed,
              addedAt: 1_700_000_000_000,
            }))
          )
        );
      } catch {
        // A locked-down storage context is already covered by the unit tests.
      }
    },
    {
      feeds: options.feeds ?? [],
      proxyUrl: options.proxyUrl ?? null,
    }
  );
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

type RssItem = {
  title: string;
  slug: string;
  body: string;
  hour?: number;
};

function rssXml(title: string, linkBase: string, items: RssItem[]): string {
  const rows = items
    .map((item) => {
      const hour = String(item.hour ?? 10).padStart(2, "0");
      return `<item>
        <title>${escapeXml(item.title)}</title>
        <link>${linkBase}/${item.slug}</link>
        <guid>${linkBase}/${item.slug}</guid>
        <pubDate>Wed, 23 Dec 2026 ${hour}:00:00 GMT</pubDate>
        <description><![CDATA[<p>${item.body}</p>]]></description>
      </item>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
  <rss version="2.0">
    <channel>
      <title>${escapeXml(title)}</title>
      <link>${linkBase}</link>
      ${rows}
    </channel>
  </rss>`;
}

const FEED_A_XML = rssXml("Mock Feed A", FEED_A_LINK, [
  {
    title: "Feed A alpha story",
    slug: "alpha",
    body: "Alpha notes from a quiet custom feed for offline reading.",
    hour: 11,
  },
  {
    title: "Feed A beta story",
    slug: "beta",
    body: "Beta notes from a quiet custom feed for offline sorting.",
    hour: 10,
  },
]);

const FEED_B_XML = rssXml("Mock Feed B", FEED_B_LINK, [
  {
    title: "Feed B gamma story",
    slug: "gamma",
    body: "Gamma notes from another custom feed for the flight.",
    hour: 12,
  },
]);

function proxyXml(route: Route, xml: string) {
  return route.fulfill({
    status: 200,
    headers: {
      "access-control-allow-origin": "*",
      "content-type": "application/rss+xml; charset=utf-8",
    },
    body: xml,
  });
}

async function analyticsEvents(page: Page, name: string): Promise<AnalyticsEventRow[]> {
  const rows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
  return rows.filter((row) => row.name === name);
}

test.describe("custom feeds in a packed flight", () => {
  test("makes zero custom-feed requests when no proxy is configured", async ({ page }) => {
    const errors = watchForErrors(page);
    const customRequests: string[] = [];
    page.on("request", (request) => {
      const url = request.url();
      if (
        url.startsWith("https://proxy.example/") ||
        url.startsWith("https://blog.example/") ||
        url.startsWith("https://journal.example/")
      ) {
        customRequests.push(url);
      }
    });

    // Even an enabled stored feed stays completely inert with no proxy URL.
    await seedCustomFeeds(page, {
      feeds: [{ id: "feed-a", title: "Mock Feed A", url: FEED_A, enabled: true }],
    });
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    await expect(page.getByTestId("edition-summary")).toContainText("4 stories");
    await expect(page.getByTestId("chapter-my-feeds")).toHaveCount(0);

    const editions = (await readTable<{ articleCount: number }>(page, "editions")) ?? [];
    expect(editions).toHaveLength(1);
    expect(editions[0].articleCount).toBe(4);
    const articles = (await readTable<{ topicId: string }>(page, "articles")) ?? [];
    expect(articles).toHaveLength(4);
    expect(articles.every((row) => row.topicId !== "my-feeds")).toBe(true);
    expect(await analyticsEvents(page, "custom_feeds_packed")).toHaveLength(0);
    expect(customRequests).toEqual([]);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("makes zero requests when a proxy exists but no feed is enabled", async ({ page }) => {
    const errors = watchForErrors(page);
    const proxyRequests: string[] = [];
    page.on("request", (request) => {
      if (request.url().startsWith("https://proxy.example/")) {
        proxyRequests.push(request.url());
      }
    });

    await seedCustomFeeds(page, {
      proxyUrl: PROXY_URL,
      feeds: [{ id: "feed-a", title: "Mock Feed A", url: FEED_A, enabled: false }],
    });
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    await expect(page.getByTestId("edition-summary")).toContainText("4 stories");
    await expect(page.getByTestId("chapter-my-feeds")).toHaveCount(0);
    expect((await readTable(page, "articles")) ?? []).toHaveLength(4);
    expect(await analyticsEvents(page, "custom_feeds_packed")).toHaveLength(0);
    expect(proxyRequests).toEqual([]);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("packs enabled feeds under My Feeds and reads, triages and filters them offline", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await seedCustomFeeds(page, {
      proxyUrl: PROXY_URL,
      feeds: [
        { id: "feed-a", title: "Mock Feed A", url: FEED_A, enabled: true },
        { id: "feed-b", title: "Mock Feed B", url: FEED_B, enabled: true },
      ],
    });

    const proxyRequests: string[] = [];
    await page.route(/^https:\/\/proxy\.example\//, async (route) => {
      const requestUrl = route.request().url();
      proxyRequests.push(requestUrl);
      const target = new URL(requestUrl).searchParams.get("url");
      if (target === FEED_A) {
        await proxyXml(route, FEED_A_XML);
        return;
      }
      if (target === FEED_B) {
        await proxyXml(route, FEED_B_XML);
        return;
      }
      await route.fulfill({
        status: 404,
        headers: { "access-control-allow-origin": "*" },
        body: "unknown feed",
      });
    });

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    await downloadForFlight(page);
    await expect(page.getByTestId("ready-toast")).toContainText("7 stories");

    // Both enabled feeds were fetched through the mocked proxy, once each.
    expect(proxyRequests.sort()).toEqual(
      [
        `${PROXY_URL}/?url=${encodeURIComponent(FEED_A)}`,
        `${PROXY_URL}/?url=${encodeURIComponent(FEED_B)}`,
      ].sort()
    );

    // Count-only analytics: no feed URLs, titles or story names leak.
    const customEvent = await waitForAnalyticsEvent(page, "custom_feeds_packed");
    expect(customEvent.props).toEqual({ feeds: 2, articles: 3, failed: 0 });
    const serialized = JSON.stringify(customEvent.props);
    for (const forbidden of [
      "blog.example",
      "journal.example",
      "Mock Feed",
      "Feed A",
      "Feed B",
      "https://",
    ]) {
      expect(serialized).not.toContain(forbidden);
    }
    const completed = await waitForAnalyticsEvent(page, "pack_completed");
    expect(completed.props).toMatchObject({
      status: "ready",
      articleCount: 7,
      topicCount: 3,
    });
    expect((await analyticsEvents(page, "pack_failed")).length).toBe(0);

    // Dexie stores the catalog plus three custom stories under My Feeds, and
    // never writes `my-feeds` into the catalog topic selection preference.
    const editions =
      (await readTable<{ articleCount: number; status: string }>(page, "editions")) ?? [];
    expect(editions).toHaveLength(1);
    expect(editions[0]).toMatchObject({ articleCount: 7, status: "ready" });

    const articleRows = (await readTable<{ id: string; topicId: string }>(page, "articles")) ?? [];
    expect(articleRows).toHaveLength(7);
    expect(articleRows.filter((row) => row.topicId === "my-feeds")).toHaveLength(3);

    const contentRows =
      (await readTable<{
        title: string;
        topicId: string;
        topicName: string;
        sourceName: string;
      }>(page, "articleContent")) ?? [];
    const customContent = contentRows.filter((row) => row.topicId === "my-feeds");
    expect(customContent).toHaveLength(3);
    expect(customContent.every((row) => row.topicName === "My Feeds")).toBe(true);
    expect(
      customContent.some(
        (row) => row.title === "Feed A alpha story" && row.sourceName === "Mock Feed A"
      )
    ).toBe(true);
    expect(customContent.some((row) => row.title === "Feed B gamma story")).toBe(true);

    await expect
      .poll(async () => {
        const rows =
          (await readTable<{ key: string; value: unknown }>(page, "preferences")) ?? [];
        return rows.find((row) => row.key === "selectedTopics")?.value;
      })
      .toEqual(["tech", "science"]);

    // The completed download already opened the magazine; go completely offline.
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(page.getByTestId("edition-summary")).toContainText("7 stories");

    const myFeedsChapter = page.getByTestId("chapter-my-feeds");
    await expect(myFeedsChapter).toContainText("My Feeds");
    await expect(myFeedsChapter).toContainText("3");

    await page.context().setOffline(true);
    await expect(page.getByTestId("offline-banner")).toBeVisible();

    await myFeedsChapter.click();
    const list = page.getByTestId("story-list");
    await expect(list).toContainText("Feed A alpha story");
    await expect(list).toContainText("Feed A beta story");
    await expect(list).toContainText("Feed B gamma story");
    await expect(list).not.toContainText("tech story 1");

    // Offline reading works from the stored custom-feed body.
    await page.getByRole("button", { name: "Read Feed A alpha story" }).click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await expect(page.getByTestId("reader-title")).toHaveText("Feed A alpha story");
    await expect(page.getByTestId("reader-body")).toContainText(
      "Alpha notes from a quiet custom feed for offline reading."
    );
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    // Triage sees the custom stories too. The short custom story fits one
    // screen, so reading it offline completes it and leaves six unread items.
    const triagePill = page.getByTestId("open-triage");
    await expect(triagePill).toHaveAttribute("data-count", "6");
    await triagePill.click();
    await expect(page.getByTestId("triage-deck")).toBeVisible();
    await expect(page.getByTestId("triage-count")).toHaveAttribute("data-count", "6");
    await expect(page.getByTestId("triage-headline")).toContainText(/Feed [AB] /);
    await page.getByTestId("triage-close").click();
    await expect(page.getByTestId("triage-deck")).toHaveCount(0);

    // Content filters include the custom publisher and hide its stories offline.
    await page.getByTestId("open-settings").click();
    const settings = page.getByTestId("settings-modal");
    await expect(settings).toBeVisible();
    await expect(settings.getByTestId("edition-sources-list")).toContainText("Mock Feed A");
    await settings.getByTestId("blocked-word-input").fill("beta");
    await settings.getByTestId("blocked-word-add").click();
    await expect(settings.getByTestId("filters-hidden-count")).toContainText(
      "1 story hidden by your filters"
    );

    await page.goBack();
    await expect(settings).toHaveCount(0);
    await expect(page).toHaveURL(/#read$/);
    await expect(primaryNav(page).getByRole("button", { name: "Read" })).toHaveAttribute(
      "aria-current",
      "page"
    );
    await expect(page.getByTestId("filters-hidden-notice")).toContainText("1 hidden by filters");
    await expect(page.getByTestId("edition-summary")).toContainText("6 stories");
    await expect(myFeedsChapter).toContainText("2");
    await expect(list).not.toContainText("Feed A beta story");
    await expect(list).toContainText("Feed A alpha story");
    await expect(list).toContainText("Feed B gamma story");
    await expect(page.getByTestId("open-triage")).toHaveAttribute("data-count", "5");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("isolates an unreachable feed and still packs the healthy one", async ({ page }) => {
    const errors = watchForErrors(page);

    await seedCustomFeeds(page, {
      proxyUrl: PROXY_URL,
      feeds: [
        { id: "feed-a", title: "Mock Feed A", url: FEED_A, enabled: true },
        { id: "feed-b", title: "Mock Feed B", url: FEED_B, enabled: true },
      ],
    });

    await page.route(/^https:\/\/proxy\.example\//, async (route) => {
      const target = new URL(route.request().url()).searchParams.get("url");
      if (target === FEED_A) {
        await proxyXml(route, FEED_A_XML);
        return;
      }
      if (target === FEED_B) {
        await route.fulfill({
          status: 503,
          headers: { "access-control-allow-origin": "*" },
          body: "feed unavailable",
        });
        return;
      }
      await route.fulfill({
        status: 404,
        headers: { "access-control-allow-origin": "*" },
        body: "unknown feed",
      });
    });

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    // Four catalog stories plus the two from Feed A; Feed B is simply skipped.
    await expect(page.getByTestId("edition-summary")).toContainText("6 stories");
    const customEvent = await waitForAnalyticsEvent(page, "custom_feeds_packed");
    expect(customEvent.props).toEqual({ feeds: 2, articles: 2, failed: 1 });
    const completed = await waitForAnalyticsEvent(page, "pack_completed");
    expect(completed.props).toMatchObject({
      status: "ready",
      articleCount: 6,
      topicCount: 3,
    });
    expect((await analyticsEvents(page, "pack_failed")).length).toBe(0);

    const articles = (await readTable<{ topicId: string }>(page, "articles")) ?? [];
    expect(articles).toHaveLength(6);
    expect(articles.filter((row) => row.topicId === "my-feeds")).toHaveLength(2);

    const myFeedsChapter = page.getByTestId("chapter-my-feeds");
    await expect(myFeedsChapter).toContainText("2");
    await myFeedsChapter.click();
    const list = page.getByTestId("story-list");
    await expect(list).toContainText("Feed A alpha story");
    await expect(list).toContainText("Feed A beta story");
    await expect(list).not.toContainText("Feed B gamma story");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors, { allowConsole: [/status of 503/] });
  });

  test("cancels a repack while custom feeds are downloading and keeps the prior edition", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await seedCustomFeeds(page, {
      proxyUrl: PROXY_URL,
      feeds: [{ id: "feed-a", title: "Mock Feed A", url: FEED_A, enabled: true }],
    });

    let feedDelayMs = 0;
    await page.route(/^https:\/\/proxy\.example\//, async (route) => {
      if (feedDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, feedDelayMs));
      }
      await proxyXml(route, FEED_A_XML).catch(() => {});
    });

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    await downloadForFlight(page);
    await expect(page.getByTestId("ready-toast")).toContainText("6 stories");
    await openReadyPreflight(page);

    const firstEditions =
      (await readTable<{ id: string; articleCount: number }>(page, "editions")) ?? [];
    expect(firstEditions).toHaveLength(1);
    expect(firstEditions[0].articleCount).toBe(6);
    expect(await analyticsEvents(page, "custom_feeds_packed")).toHaveLength(1);

    // Hold the feed request open, then ask for a fresh copy and cancel it.
    feedDelayMs = 4_000;
    await page.getByTestId("repack").click();
    await expect(page.getByTestId("replace-reassurance")).toBeVisible();
    await page.getByRole("button", { name: "Download a fresh copy" }).click();

    const cancel = page.getByTestId("pack-cancel");
    await expect(cancel).toBeVisible();
    await cancel.click();

    await expect(page.getByTestId("pack-cancelled")).toHaveText("Download cancelled.");
    await expect(page.getByTestId("pack-progress")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Download a fresh copy" })).toBeEnabled();

    // The previous edition, its custom story and every row are untouched.
    const editionsAfter =
      (await readTable<{ id: string; articleCount: number }>(page, "editions")) ?? [];
    expect(editionsAfter).toHaveLength(1);
    expect(editionsAfter[0].id).toBe(firstEditions[0].id);
    expect(editionsAfter[0].articleCount).toBe(6);
    const articleRows = (await readTable<{ topicId: string }>(page, "articles")) ?? [];
    expect(articleRows).toHaveLength(6);
    expect(articleRows.filter((row) => row.topicId === "my-feeds")).toHaveLength(2);

    // A cancelled download is never a failure and never logs a second pack.
    expect((await analyticsEvents(page, "pack_failed")).length).toBe(0);
    expect(await analyticsEvents(page, "custom_feeds_packed")).toHaveLength(1);
    await expect.poll(async () => {
      const rows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
      return rows.filter((row) => row.name === "pack_completed").length;
    }).toBe(1);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("My Feeds is a topic: it can be left out, or be the whole download", async ({ page }) => {
    const errors = watchForErrors(page);
    const proxyRequests: string[] = [];

    await seedCustomFeeds(page, {
      proxyUrl: PROXY_URL,
      feeds: [
        { id: "feed-a", title: "Mock Feed A", url: FEED_A, enabled: true },
        { id: "feed-b", title: "Mock Feed B", url: FEED_B, enabled: true },
      ],
    });
    await page.route(/^https:\/\/proxy\.example\//, async (route) => {
      proxyRequests.push(route.request().url());
      const target = new URL(route.request().url()).searchParams.get("url");
      await proxyXml(route, target === FEED_A ? FEED_A_XML : FEED_B_XML);
    });
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // On by default, and nothing is fetched just to paint the card. Feeds that
    // were never read have no known size, so the line names them instead.
    const pill = page.getByTestId("topic-pill-my-feeds");
    const download = page.getByRole("button", { name: "Download to read offline" });
    await expect(pill).toHaveAttribute("aria-pressed", "true");
    await expect(pill).toHaveAccessibleName("My Feeds — 2 feeds");
    await expect(page.getByTestId("topic-pills").locator("..")).toContainText("3 of 3 selected");
    await expect(page.getByTestId("pack-estimate")).toContainText("About 4 stories");
    await expect(page.getByTestId("pack-estimate")).toContainText("plus My Feeds");
    expect(proxyRequests).toEqual([]);

    // Left out: the feeds are not requested at all.
    await pill.click();
    await expect(pill).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId("pack-estimate")).not.toContainText("My Feeds");
    await downloadForFlight(page);
    await expect(page.getByTestId("edition-summary")).toContainText("4 stories");
    expect(proxyRequests).toEqual([]);

    // The choice survives a reload.
    await openReadyPreflight(page);
    await page.reload();
    await waitForBoardingCard(page);
    await expect(pill).toHaveAttribute("aria-pressed", "false");

    // Nothing selected at all cannot download; My Feeds alone can.
    await page.getByTestId("topic-pill-tech").click();
    await page.getByTestId("topic-pill-science").click();
    await expect(page.getByText("Pick at least one topic to download.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Download a fresh copy" })).toBeDisabled();
    await pill.click();
    await expect(page.getByText("Pick at least one topic to download.")).toHaveCount(0);
    await expect(page.getByTestId("pack-estimate")).toContainText("Stories from My Feeds");

    // "Only my feeds" is a real choice, so a reload keeps it over the defaults.
    // The choice is stored just after the tap; wait for that, then reload.
    await expect
      .poll(async () => {
        const rows = (await readTable<{ key: string; value: unknown }>(page, "preferences")) ?? [];
        return rows.find((row) => row.key === "myFeedsMode")?.value;
      })
      .toBe("only");
    await page.reload();
    await expect(pill).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("topic-pill-tech")).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId("topic-pill-science")).toHaveAttribute("aria-pressed", "false");

    await page.getByTestId("repack").click();
    await page.getByRole("button", { name: "Download a fresh copy" }).click();
    await expect(page.getByTestId("ready-toast")).toContainText("3 stories");
    await expect(page.getByTestId("edition-summary")).toContainText("3 stories");
    const rows = (await readTable<{ topicId: string }>(page, "articles")) ?? [];
    expect(rows.map((row) => row.topicId)).toEqual(["my-feeds", "my-feeds", "my-feeds"]);
    expect(proxyRequests).toHaveLength(2);

    // The download measured the feeds, so the estimate can now count them.
    await openReadyPreflight(page);
    await page.getByTestId("repack").click();
    await expect(page.getByTestId("pack-estimate")).toContainText("About 3 stories");
    await page.getByTestId("topic-pill-tech").click();
    await expect(page.getByTestId("pack-estimate")).toContainText("About 5 stories");
    await expect(download).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("explains a feeds-only download that found nothing, and keeps the old edition", async ({
    page,
  }) => {
    await seedCustomFeeds(page, {
      proxyUrl: PROXY_URL,
      feeds: [{ id: "feed-a", title: "Mock Feed A", url: FEED_A, enabled: true }],
    });
    await page.route(/^https:\/\/proxy\.example\//, (route) => route.abort());
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await downloadForFlight(page);
    await openReadyPreflight(page);

    await page.getByTestId("topic-pill-tech").click();
    await page.getByTestId("topic-pill-science").click();
    await page.getByRole("button", { name: "Download a fresh copy" }).click();
    await expect(page.getByTestId("pack-status")).toContainText(
      "No stories could be loaded from your feeds."
    );
    expect((await readTable(page, "articles")) ?? []).toHaveLength(4);
  });

  test("a feed added in the sheet joins the topics, already counted, and Back returns to it", async ({
    page,
  }) => {
    await seedCustomFeeds(page, { proxyUrl: PROXY_URL });
    await page.route(/^https:\/\/proxy\.example\//, (route) => proxyXml(route, FEED_A_XML));
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await expect(page.getByTestId("topic-pill-my-feeds")).toHaveCount(0);

    await page.getByTestId("more-options-toggle").click();
    await page.getByTestId("open-my-feeds").click();
    await page.getByTestId("my-feeds-url-input").fill(FEED_A);
    await page.getByTestId("my-feeds-add").click();
    await expect(page.getByTestId("my-feed-row")).toHaveCount(1);
    await page.goBack();
    await expect(page.getByTestId("my-feeds-modal")).toHaveCount(0);

    await expect(page.getByTestId("topic-pill-my-feeds")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("pack-estimate")).toContainText("About 6 stories");
  });

  test("the extra chip keeps the download button in the first view on a small phone", async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== "mobile", "models a small phone browser");
    await seedCustomFeeds(page, {
      proxyUrl: PROXY_URL,
      feeds: [{ id: "feed-a", title: "Mock Feed A", url: FEED_A, enabled: true }],
    });
    await mockLandingCatalog(page);
    const samples = (CATALOG_INDEX.samples ?? []).map((sample, index) => ({
      ...sample,
      topicId: LANDING_DEFAULT_TOPIC_IDS[index % LANDING_DEFAULT_TOPIC_IDS.length],
    }));
    await page.route("**/data/index.json*", (route) =>
      route.fulfill({ json: { ...LANDING_CATALOG_INDEX, samples } })
    );
    await page.setViewportSize({ width: 360, height: 640 });
    await gotoApp(page);
    await waitForLandingBoardingCard(page);
    await expect(page.getByTestId("topic-pill-my-feeds")).toBeVisible();
    await expect(page.getByTestId("topics-toggle")).toHaveText("+6 more");

    const button = (await page
      .getByRole("button", { name: "Download to read offline" })
      .boundingBox())!;
    expect(button.y + button.height).toBeLessThanOrEqual(
      (await primaryNav(page).boundingBox())!.y
    );
  });

  test("stores one shrunk photo per feed story, and a failed photo costs nothing", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    const photoRequests: string[] = [];
    const withPhotos = FEED_A_XML.replace(/<description>/g, (tag) => {
      const name = photoRequests.length === 0 ? "good" : "gone";
      photoRequests.push(name);
      return `<enclosure url="https://blog.example/${name}.jpg" type="image/jpeg" length="1"/>${tag}`;
    });
    photoRequests.length = 0;

    await seedCustomFeeds(page, {
      proxyUrl: PROXY_URL,
      feeds: [{ id: "feed-a", title: "Mock Feed A", url: FEED_A, enabled: true }],
    });
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // A real 1680px wide picture, as a camera or a publisher would send it.
    const jpeg = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 1680;
      canvas.height = 1000;
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#1d4ed8";
      context.fillRect(0, 0, 1680, 1000);
      return canvas.toDataURL("image/jpeg").split(",")[1];
    });
    await page.route(/^https:\/\/proxy\.example\//, (route) => {
      const query = new URL(route.request().url()).searchParams;
      const photo = query.get("image");
      if (!photo) return proxyXml(route, withPhotos);
      photoRequests.push(photo);
      const headers = { "access-control-allow-origin": "*" };
      return photo.endsWith("good.jpg")
        ? route.fulfill({ headers, contentType: "image/jpeg", body: Buffer.from(jpeg, "base64") })
        : route.fulfill({ status: 404, headers, body: "gone" });
    });

    await downloadForFlight(page);
    await expect(page.getByTestId("ready-toast")).toContainText("6 stories");
    expect(photoRequests.sort()).toEqual([
      "https://blog.example/gone.jpg",
      "https://blog.example/good.jpg",
    ]);

    const editions = (await readTable<{ status: string }>(page, "editions")) ?? [];
    expect(editions[0].status).toBe("ready");
    const rows =
      (await readTable<{ title: string; heroImage: string | null }>(page, "articleContent")) ?? [];
    const heroOf = (title: string) => rows.find((row) => row.title === title)?.heroImage;
    expect(heroOf("Feed A alpha story")).toMatch(/\/data\/images\/feed-\w+\.webp$/);
    expect(heroOf("Feed A beta story")).toBeNull();

    const stored = await page.evaluate(async () => {
      const cache = await caches.open("preflight-images-v1");
      const keys = (await cache.keys()).filter((request) => request.url.includes("/feed-"));
      const blob = await (await cache.match(keys[0]))!.blob();
      const bitmap = await createImageBitmap(blob);
      return { count: keys.length, type: blob.type, width: bitmap.width, height: bitmap.height };
    });
    expect(stored).toEqual({ count: 1, type: "image/webp", width: 840, height: 500 });
    expectNoErrors(errors, { allowConsole: [/404/] });
  });

  test("Text only downloads no feed photos", async ({ page }) => {
    const photoRequests: string[] = [];
    await seedCustomFeeds(page, {
      proxyUrl: PROXY_URL,
      feeds: [{ id: "feed-a", title: "Mock Feed A", url: FEED_A, enabled: true }],
    });
    await page.route(/^https:\/\/proxy\.example\//, (route) => {
      if (route.request().url().includes("image=")) photoRequests.push(route.request().url());
      return proxyXml(
        route,
        FEED_A_XML.replace(
          /<description>/g,
          '<enclosure url="https://blog.example/a.jpg" type="image/jpeg"/><description>'
        )
      );
    });
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await page.getByTestId("more-options-toggle").click();
    await page.getByTestId("image-lite-row").getByRole("switch").click();
    await downloadForFlight(page);
    await expect(page.getByTestId("ready-toast")).toContainText("6 stories");
    expect(photoRequests).toEqual([]);
  });
});

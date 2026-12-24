import { expect, test, type Page } from "@playwright/test";
import {
  expandMoreOptions,
  mockCatalog,
  openSettingsSheet,
  waitForBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  readTable,
  primaryNav,
  watchForErrors,
  type AnalyticsEventRow,
} from "./support/harness";

/**
 * v2.3c — My Feeds sheet (add/toggle/delete feeds, OPML import/export).
 *
 * Runs on BOTH viewports: mobile (390x844) and desktop (1280x800).
 * The public build has no RSS proxy configured, so the sheet must show a clear
 * disabled state and make zero proxy requests. The second case sets the E2E
 * seam (`window.__PREFLIGHT_RSS_PROXY_URL__`) and mocks the proxy in Playwright
 * to prove URL validation, CRUD, OPML import/export, count-only analytics and
 * Back navigation.
 */

test.use({ serviceWorkers: "block" });

const PROXY_URL = "https://proxy.example/rss";
const FEED_A = "https://blog.example/feed.xml";
const FEED_B = "https://journal.example/atom.xml";
const IMPORTED_URL = "https://imported.example/rss.xml";

function rssFor(title: string, link: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>${title}</title>
    <link>${link}</link>
    <item>
      <title>${title} story</title>
      <link>${link}/story-1</link>
      <guid>${title}-story-1</guid>
      <pubDate>Wed, 23 Dec 2026 10:00:00 GMT</pubDate>
      <description><![CDATA[<p>A short summary from ${title}.</p>]]></description>
    </item>
  </channel>
</rss>`;
}

const OPML_IMPORT = `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <head><title>My reads</title></head>
  <body>
    <outline text="Reading" title="Reading">
      <outline type="rss" text="Imported Journal" title="Imported Journal" xmlUrl="${IMPORTED_URL}" />
    </outline>
  </body>
</opml>`;

async function eventsNamed(page: Page, name: string): Promise<AnalyticsEventRow[]> {
  const rows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
  return rows.filter((row) => row.name === name);
}

async function openMyFeedsFromPreflight(page: Page) {
  await expandMoreOptions(page);
  await page.getByTestId("open-my-feeds").click();
  const modal = page.getByTestId("my-feeds-modal");
  await expect(modal).toBeVisible();
  await expect(modal).toHaveAttribute("aria-modal", "true");
  return modal;
}

test.describe("My Feeds sheet", () => {
  test("shows a clear disabled state when no proxy is configured and Back closes it from both entry points", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    const proxyRequests: string[] = [];
    page.on("request", (request) => {
      if (request.url().startsWith(PROXY_URL)) proxyRequests.push(request.url());
    });

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    await expect(page.getByTestId("open-my-feeds")).toHaveCount(0);
    const modal = await openMyFeedsFromPreflight(page);
    await expect(page).toHaveURL(/#preflight~preflightMyFeeds$/);

    const disabled = modal.getByTestId("my-feeds-disabled");
    await expect(disabled).toBeVisible();
    await expect(disabled).toContainText(
      "Custom feeds are not enabled in this copy of Preflight."
    );
    await expect(disabled).toContainText("Export unlocks once you save a feed.");
    await expect(disabled).not.toContainText("VITE_RSS_PROXY_URL");
    await expect(disabled).not.toContainText("proxy");
    await expect(modal).toContainText("It is checked before saving.");
    await expect(modal.getByTestId("my-feeds-url-input")).toBeDisabled();
    await expect(modal.getByTestId("my-feeds-add")).toBeDisabled();
    await expect(modal.getByTestId("my-feeds-opml-import")).toBeDisabled();
    await expect(modal.getByTestId("my-feeds-opml-input")).toBeDisabled();
    await expect(modal.getByTestId("my-feeds-opml-export")).toBeDisabled();
    await expect(modal.getByTestId("my-feeds-empty")).toContainText("No custom feeds yet");

    // Touch targets and text floors inside the sheet.
    for (const testId of [
      "my-feeds-close",
      "my-feeds-url-input",
      "my-feeds-add",
      "my-feeds-opml-import",
      "my-feeds-opml-export",
    ]) {
      const box = await modal.getByTestId(testId).boundingBox();
      expect(box, `${testId} has a layout box`).not.toBeNull();
      expect(box!.height, `${testId} is a 44px target`).toBeGreaterThanOrEqual(43.5);
    }
    const emptySize = await modal
      .getByTestId("my-feeds-empty")
      .evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
    expect(emptySize).toBeGreaterThanOrEqual(12);

    // Unconfigured means zero network attempts.
    expect(proxyRequests).toEqual([]);
    await expectNoHorizontalOverflow(page);

    // Android/browser Back closes the sheet and keeps the boarding card.
    await page.goBack();
    await expect(page.getByTestId("my-feeds-modal")).toHaveCount(0);
    await expect(page).toHaveURL(/#preflight$/);
    await expect(primaryNav(page)).toBeVisible();
    await expect(page.getByRole("button", { name: "Download to read offline" })).toBeVisible();

    // Second entry point: Settings → My Feeds stacks above the settings sheet.
    await openSettingsSheet(page);
    const settings = page.getByTestId("settings-modal");
    await expect(settings).toBeVisible();
    await settings.getByTestId("settings-my-feeds").click();
    await expect(page.getByTestId("my-feeds-modal")).toBeVisible();
    await expect(page).toHaveURL(/#preflight~preflightSettings~preflightMyFeeds$/);
    await expect(page.getByTestId("my-feeds-disabled")).toBeVisible();

    await page.goBack();
    await expect(page.getByTestId("my-feeds-modal")).toHaveCount(0);
    await expect(settings).toBeVisible();
    await expect(page).toHaveURL(/#preflight~preflightSettings$/);

    await page.goBack();
    await expect(settings).toHaveCount(0);
    await expect(primaryNav(page)).toBeVisible();

    expectNoErrors(errors);
  });

  test("keeps OPML export available for saved feeds when custom feeds are off", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    const proxyRequests: string[] = [];
    page.on("request", (request) => {
      if (request.url().startsWith(PROXY_URL)) proxyRequests.push(request.url());
    });
    await page.addInitScript(() => {
      window.localStorage.setItem(
        "preflight:customFeeds",
        JSON.stringify([
          {
            id: "feed-saved",
            title: "Saved Journal",
            url: "https://journal.example/feed.xml",
            addedAt: 1,
            enabled: true,
          },
        ])
      );
    });

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    const modal = await openMyFeedsFromPreflight(page);
    const disabled = modal.getByTestId("my-feeds-disabled");
    await expect(disabled).toContainText(
      "Custom feeds are not enabled in this copy of Preflight."
    );
    await expect(disabled).toContainText("Your saved list can still be exported.");
    await expect(disabled).not.toContainText("Export unlocks once you save a feed.");

    // The saved row renders and export stays enabled without any proxy.
    await expect(modal.getByTestId("my-feed-row")).toHaveCount(1);
    await expect(modal.getByTestId("my-feed-row")).toContainText("Saved Journal");
    await expect(modal.getByTestId("my-feeds-opml-export")).toBeEnabled();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      modal.getByTestId("my-feeds-opml-export").click(),
    ]);
    expect(download.suggestedFilename()).toBe("preflight-feeds.opml");
    expect(proxyRequests).toEqual([]);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("validates via the mocked proxy, toggles/deletes feeds and imports/exports OPML", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await page.addInitScript((proxyUrl) => {
      (window as unknown as { __PREFLIGHT_RSS_PROXY_URL__?: string }).__PREFLIGHT_RSS_PROXY_URL__ =
        proxyUrl;
    }, PROXY_URL);

    const proxied: string[] = [];
    await page.route(/^https:\/\/proxy\.example\//, async (route) => {
      const url = route.request().url();
      proxied.push(url);
      const target = new URL(url).searchParams.get("url");
      if (target === FEED_A) {
        await route.fulfill({
          status: 200,
          headers: {
            "access-control-allow-origin": "*",
            "content-type": "application/rss+xml",
          },
          body: rssFor("Mock Feed A", FEED_A),
        });
        return;
      }
      if (target === FEED_B) {
        await route.fulfill({
          status: 200,
          headers: {
            "access-control-allow-origin": "*",
            "content-type": "application/rss+xml",
          },
          body: rssFor("Mock Feed B", FEED_B),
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

    const modal = await openMyFeedsFromPreflight(page);
    await expect(modal.getByTestId("my-feeds-disabled")).toHaveCount(0);

    // Invalid URLs fail locally without touching the proxy.
    await modal.getByTestId("my-feeds-url-input").fill("not-a-feed-url");
    await modal.getByTestId("my-feeds-add").click();
    await expect(modal.getByTestId("my-feeds-status")).toContainText(
      "Enter a full http:// or https:// feed URL."
    );
    expect(proxied).toEqual([]);
    await expect
      .poll(async () => (await eventsNamed(page, "custom_feed_add_failed"))[0]?.props)
      .toEqual({ reason: "invalid_url" });

    // A real feed is validated through the proxy, then saved with its title.
    await modal.getByTestId("my-feeds-url-input").fill(FEED_A);
    await modal.getByTestId("my-feeds-add").click();
    await expect(modal.getByTestId("my-feed-row")).toHaveCount(1);
    await expect(modal.getByTestId("my-feed-row")).toContainText("Mock Feed A");
    await expect(modal.getByTestId("my-feed-row")).toContainText(FEED_A);
    expect(proxied).toEqual([
      `${PROXY_URL}/?url=${encodeURIComponent(FEED_A)}`,
    ]);
    await expect(modal.getByTestId("my-feeds-url-input")).toHaveValue("");
    await expect(modal.getByTestId("my-feeds-status")).toContainText("Added Mock Feed A.");
    await expect
      .poll(async () => (await eventsNamed(page, "custom_feed_added")).at(-1)?.props)
      .toEqual({ count: 1 });

    // Second feed.
    await modal.getByTestId("my-feeds-url-input").fill(FEED_B);
    await modal.getByTestId("my-feeds-add").click();
    await expect(modal.getByTestId("my-feed-row")).toHaveCount(2);
    await expect(modal.getByTestId("my-feeds-count")).toHaveText("2 / 25");
    await expect
      .poll(async () => (await eventsNamed(page, "custom_feed_added")).at(-1)?.props)
      .toEqual({ count: 2 });

    // Duplicate URLs are refused before another proxy request.
    const proxyCallsBeforeDuplicate = proxied.length;
    await modal.getByTestId("my-feeds-url-input").fill(FEED_A);
    await modal.getByTestId("my-feeds-add").click();
    await expect(modal.getByTestId("my-feeds-status")).toContainText(
      "That feed is already in your list."
    );
    expect(proxied.length).toBe(proxyCallsBeforeDuplicate);
    await expect
      .poll(async () => (await eventsNamed(page, "custom_feed_add_failed")).at(-1)?.props)
      .toEqual({ reason: "duplicate" });

    // Disable and re-enable one feed; the state persists locally.
    const rowA = modal.getByTestId("my-feed-row").filter({ hasText: "Mock Feed A" });
    const toggleA = rowA.getByTestId("my-feed-toggle");
    await expect(toggleA).toHaveAttribute("aria-checked", "true");
    await toggleA.click();
    await expect(toggleA).toHaveAttribute("aria-checked", "false");
    await expect(rowA).toHaveAttribute("data-enabled", "false");
    await expect
      .poll(() =>
        page.evaluate(() => {
          const raw = localStorage.getItem("preflight:customFeeds");
          return raw ? JSON.parse(raw) : [];
        })
      )
      .toContainEqual(expect.objectContaining({ url: FEED_A, enabled: false }));
    await expect
      .poll(async () => (await eventsNamed(page, "custom_feed_toggled")).at(-1)?.props)
      .toEqual({ enabled: false, count: 2 });

    const toggleBox = await toggleA.boundingBox();
    expect(toggleBox!.height).toBeGreaterThanOrEqual(43.5);

    // Delete the second feed.
    const rowB = modal.getByTestId("my-feed-row").filter({ hasText: "Mock Feed B" });
    const deleteB = rowB.getByTestId("my-feed-delete");
    const deleteBox = await deleteB.boundingBox();
    expect(deleteBox!.height).toBeGreaterThanOrEqual(43.5);
    await deleteB.click();
    await expect(modal.getByTestId("my-feed-row")).toHaveCount(1);
    await expect(modal.getByTestId("my-feeds-count")).toHaveText("1 / 25");
    await expect
      .poll(async () => (await eventsNamed(page, "custom_feed_removed")).at(-1)?.props)
      .toEqual({ count: 1 });

    // Import an OPML file — nested folder feeds land with their URL intact.
    const importBox = await modal.getByTestId("my-feeds-opml-import").boundingBox();
    expect(importBox!.height).toBeGreaterThanOrEqual(43.5);
    await modal.getByTestId("my-feeds-opml-input").setInputFiles({
      name: "feeds.opml",
      mimeType: "text/x-opml",
      buffer: Buffer.from(OPML_IMPORT),
    });
    await expect(modal.getByTestId("my-feed-row")).toHaveCount(2);
    await expect(modal.getByTestId("my-feeds-list")).toContainText("Imported Journal");
    await expect(modal.getByTestId("my-feeds-list")).toContainText(IMPORTED_URL);
    await expect(modal.getByTestId("my-feeds-opml-status")).toContainText(
      "Imported 1 feed."
    );
    await expect
      .poll(async () => (await eventsNamed(page, "opml_imported")).at(-1)?.props)
      .toEqual({ added: 1, skipped: 0, count: 2 });

    // Export the list as a downloadable OPML 2.0 file.
    const exportBox = await modal.getByTestId("my-feeds-opml-export").boundingBox();
    expect(exportBox!.height).toBeGreaterThanOrEqual(43.5);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      modal.getByTestId("my-feeds-opml-export").click(),
    ]);
    expect(download.suggestedFilename()).toBe("preflight-feeds.opml");
    const stream = await download.createReadStream();
    let exported = "";
    for await (const chunk of stream) exported += chunk.toString();
    expect(exported).toContain('<opml version="2.0">');
    expect(exported).toContain("Mock Feed A");
    expect(exported).toContain(FEED_A);
    expect(exported).toContain("Imported Journal");
    expect(exported).toContain(IMPORTED_URL);
    await expect(modal.getByTestId("my-feeds-opml-status")).toContainText("Exported 2 feeds.");
    await expect
      .poll(async () => (await eventsNamed(page, "opml_exported")).at(-1)?.props)
      .toEqual({ count: 2 });

    // Analytics stay count-only: no URL, hostname or title ever rides along.
    const allRows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
    const feedEvents = allRows.filter(
      (row) => row.name.startsWith("custom_feed_") || row.name.startsWith("opml_")
    );
    expect(feedEvents.length).toBeGreaterThanOrEqual(7);
    for (const row of feedEvents) {
      const serialized = JSON.stringify(row.props);
      for (const forbidden of [
        "blog.example",
        "journal.example",
        "imported.example",
        "Mock Feed",
        "Imported Journal",
        "https://",
      ]) {
        expect(serialized).not.toContain(forbidden);
      }
    }

    await expectNoHorizontalOverflow(page);

    // Back closes the sheet cleanly.
    await page.goBack();
    await expect(page.getByTestId("my-feeds-modal")).toHaveCount(0);
    await expect(page).toHaveURL(/#preflight$/);
    await expect(primaryNav(page)).toBeVisible();

    expectNoErrors(errors);
  });
});

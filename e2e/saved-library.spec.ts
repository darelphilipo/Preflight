import { expect, test, type Page } from "@playwright/test";
import {
  expandMoreOptions,
  mockCatalog,
  packAndOpenMagazine,
  waitForBoardingCard,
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
 * T6a — the Saved library.
 *
 * Every test runs on BOTH viewports (`mobile` 390x844 and `desktop` 1280x800).
 * The service worker is blocked so `page.route` can serve the mocked catalog,
 * while IndexedDB and Cache Storage stay real.
 *
 * The shared fixture always packs `tech story 1`, `science story 1`, `tech
 * story 2`, so the cover story is `tech story 1` and its in-body link points at
 * `https://example.com/report/tech/1`.
 */

test.use({ serviceWorkers: "block" });

async function openPackedEdition(page: Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
}

async function openSavedTab(page: Page): Promise<void> {
  await primaryNav(page).getByRole("button", { name: "Saved" }).click();
  await expect(page.getByTestId("reading-stats")).toBeVisible();
}

/** T18b-b: privacy moved into the header's ⚙ sheet. */
async function openSettingsSheet(page: Page): Promise<void> {
  await page.getByTestId("open-settings").click();
  await expect(page.getByTestId("settings-modal")).toBeVisible();
}

test.describe("saved library", () => {
  test("lists bookmarked stories, reopens one in the reader and forgets it", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    // Bookmark the cover story from the cabin reader.
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await page.getByTestId("reader-bookmark").click();
    await expect(page.getByTestId("reader-bookmark")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    await openSavedTab(page);

    const saved = page.getByTestId("saved-story-tech-1");
    await expect(saved).toBeVisible();
    await expect(saved).toContainText("tech story 1");
    await expect(saved).toContainText("Ars Technica");
    await expect(saved).toContainText("14 min read");

    const opened = await waitForAnalyticsEvent(page, "saved_opened");
    expect(opened.props).toMatchObject({ bookmarks: 1, links: 0 });

    // A saved story reopens without going back through the cover.
    await page.getByTestId("open-saved-tech-1").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await expect(page.getByTestId("reader-title")).toHaveText("tech story 1");
    await expect(page.getByTestId("reader-bookmark")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("reader-back").click();

    // Forget it: the library empties and says so.
    await page.getByTestId("unbookmark-tech-1").click();
    await expect(page.getByTestId("saved-story-tech-1")).toHaveCount(0);
    await expect(page.getByTestId("saved-bookmarks-empty")).toContainText("Nothing saved yet");

    const removed = await waitForAnalyticsEvent(page, "saved_bookmark_removed");
    expect(removed.props).toMatchObject({ topicId: "tech" });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("collects Read After Landing links and lets the traveller clear them", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // Pack on Wi-Fi, then fly.
    await page.getByRole("button", { name: "Pack for flight" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("Flight ready", {
      timeout: 20_000,
    });
    // T15a-b: the simulator is one quiet row behind the technical disclosure.
    await expandMoreOptions(page);
    await page.getByRole("switch", { name: "Simulate offline" }).click();
    await expect(page.getByTestId("offline-banner")).toBeVisible();
    await page.getByTestId("open-edition").click();
    await expect(page.getByTestId("cover-story")).toBeVisible();

    // Two links from two stories, both caught while offline.
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await page.getByTestId("reader-body").getByRole("link", { name: "Read the full report" }).click();
    await expect(page.getByTestId("reader-toast")).toHaveText("Saved to Read After Landing");

    await page.getByTestId("reader-next").click();
    await expect(page.getByTestId("reader-title")).toHaveText("science story 1");
    await page.getByTestId("reader-body").getByRole("link", { name: "Read the full report" }).click();
    await expect(page.getByTestId("reader-toast")).toHaveText("Saved to Read After Landing");

    // Tapping a link scrolls the column down, which hides the bar: scroll back
    // up so it returns before closing (same behaviour the traveller sees).
    await page.getByTestId("reader-scroll").evaluate((element) => {
      element.scrollTop = 0;
      element.dispatchEvent(new Event("scroll"));
    });
    await expect(page.getByTestId("reader-back")).toBeInViewport();
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    await openSavedTab(page);

    await expect(page.getByTestId("queued-links").locator("li")).toHaveCount(2);
    await expect(page.getByTestId("queued-links")).toContainText("Read the full report");
    // The host is shown, never a full URL with a path or query.
    await expect(page.getByTestId("queued-links")).toContainText("example.com");
    await expect(page.getByTestId("queued-links")).not.toContainText("/report/");

    const [first] = await page
      .getByTestId("queued-links")
      .locator("li")
      .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-testid")));
    const firstId = String(first).replace("queued-link-", "");

    await page.getByTestId(`remove-link-${firstId}`).click();
    await expect(page.getByTestId("queued-links").locator("li")).toHaveCount(1);

    const dropped = await waitForAnalyticsEvent(page, "queued_link_removed");
    expect(dropped.props).toMatchObject({ host: "example.com" });
    expect(JSON.stringify(dropped.props)).not.toContain("/report/");

    // Clear all is destructive, so it asks once before wiping the queue.
    await page.getByTestId("clear-links").click();
    await expect(page.getByTestId("clear-links")).toHaveText("Confirm clear?");
    await expect(page.getByTestId("queued-links").locator("li")).toHaveCount(1);

    await page.getByTestId("clear-links").click();
    await expect(page.getByTestId("queued-links")).toHaveCount(0);
    await expect(page.getByTestId("queued-links-empty")).toBeVisible();

    const cleared = await waitForAnalyticsEvent(page, "queued_links_cleared");
    expect(cleared.props).toMatchObject({ count: 1 });

    // The queue really is gone from the device.
    await expect
      .poll(async () => ((await readTable(page, "queuedLinks")) ?? []).length)
      .toBe(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("opens a saved Read After Landing link only when the radios are on", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // Pack on Wi-Fi, then fly: the in-body link is caught by the reader.
    await page.getByRole("button", { name: "Pack for flight" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("Flight ready", {
      timeout: 20_000,
    });
    // T15a-b: the simulator is one quiet row behind the technical disclosure.
    await expandMoreOptions(page);
    await page.getByRole("switch", { name: "Simulate offline" }).click();
    await expect(page.getByTestId("offline-banner")).toBeVisible();
    await page.getByTestId("open-edition").click();
    await expect(page.getByTestId("cover-story")).toBeVisible();

    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await page.getByTestId("reader-body").getByRole("link", { name: "Read the full report" }).click();
    await expect(page.getByTestId("reader-toast")).toHaveText("Saved to Read After Landing");

    await page.getByTestId("reader-scroll").evaluate((element) => {
      element.scrollTop = 0;
      element.dispatchEvent(new Event("scroll"));
    });
    await expect(page.getByTestId("reader-back")).toBeInViewport();
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    await openSavedTab(page);

    const [first] = await page
      .getByTestId("queued-links")
      .locator("li")
      .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-testid")));
    const linkId = String(first).replace("queued-link-", "");
    const link = page.getByTestId(`open-link-${linkId}`);

    // A real anchor with a real http(s) URL — not a div with a click handler.
    await expect(link).toHaveAttribute("href", "https://example.com/report/tech/1");
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", /noopener/);
    await expect(link).toHaveAttribute("rel", /noreferrer/);

    // Tapped in the air it answers politely instead of navigating to an error page.
    const offlinePopup = page.waitForEvent("popup", { timeout: 1_500 }).catch(() => null);
    await link.click();
    expect(await offlinePopup, "an offline tap must not open a new tab").toBeNull();
    await expect(page.getByTestId("link-status")).toContainText("still in the air");
    await expect(page.getByTestId(`queued-link-${linkId}`)).toBeVisible();

    // Land: switch the simulation off, and the polite line goes away by itself.
    await primaryNav(page).getByRole("button", { name: "Pre-Flight" }).click();
    // T15a-b: back on the boarding card, the simulator needs the disclosure open.
    await expandMoreOptions(page);
    await page.getByRole("switch", { name: "Simulate offline" }).click();
    await expect(page.getByTestId("offline-banner")).toHaveCount(0);

    // The destination is stubbed: this proves navigation, not the network.
    await page.context().route("https://example.com/**", (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: "<h1>Landed</h1>" })
    );

    await openSavedTab(page);
    await expect(page.getByTestId("link-status")).toHaveCount(0);

    const [popup] = await Promise.all([page.waitForEvent("popup"), link.click()]);
    await popup.waitForLoadState("domcontentloaded");
    expect(popup.url()).toBe("https://example.com/report/tech/1");
    await popup.close();

    // Analytics keeps the host only — never the path or query.
    const opened = await waitForAnalyticsEvent(page, "saved_link_opened");
    expect(opened.props).toMatchObject({ host: "example.com" });
    expect(JSON.stringify(opened.props)).not.toContain("/report/");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("shows on-device reading stats and honours the analytics opt-out", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    // One real reading moment: open the cover story, then leave it.
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await page.getByTestId("reader-back").click();

    await openSavedTab(page);

    await expect(page.getByTestId("stats-stories")).toHaveText("1");
    await expect(page.getByTestId("stats-days")).toHaveText("1");

    // An opened-but-unfinished story teaches no pace, so the card says so
    // instead of inventing a number (T13b-a).
    await expect(page.getByTestId("stats-pace")).toHaveText("Measuring");
    await expect(page.getByTestId("stats-finished")).toHaveText("0");

    // T18b-b: the analytics switch and its explainer moved into the ⚙ sheet.
    await openSettingsSheet(page);
    const optOut = page.getByTestId("settings-modal").getByTestId("analytics-optout");
    await expect(optOut).toHaveAttribute("aria-checked", "true");

    // Turning tracking off is itself recorded, then nothing new is queued.
    await optOut.click();
    await expect(optOut).toHaveAttribute("aria-checked", "false");

    const changed = await waitForAnalyticsEvent(page, "analytics_optout_changed");
    expect(changed.props).toMatchObject({ optedOut: true });

    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-modal")).toHaveCount(0);

    const before = ((await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? []).length;
    await page.getByTestId("theme-cycle").click();
    await page.waitForTimeout(300);
    const after = ((await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? []).length;
    expect(after, "no events may be queued while opted out").toBe(before);

    // The choice survives a reload — opt-out must never be a session-only thing.
    await page.reload({ waitUntil: "domcontentloaded" });
    await openSavedTab(page);
    await openSettingsSheet(page);
    await expect(page.getByTestId("analytics-optout")).toHaveAttribute("aria-checked", "false");

    // And it can be turned back on.
    await page.getByTestId("analytics-optout").click();
    await expect(page.getByTestId("analytics-optout")).toHaveAttribute("aria-checked", "true");

    await expect
      .poll(async () => {
        const rows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
        return rows.filter((row) => row.name === "analytics_optout_changed").at(-1)?.props
          .optedOut;
      })
      .toBe(false);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

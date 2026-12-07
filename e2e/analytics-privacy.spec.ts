import { expect, test, type Page } from "@playwright/test";
import {
  CATALOG_INDEX,
  CATALOG_TOPICS,
  IMAGE_BYTES,
  mockCatalog,
  mockMasonryGalleryCatalog,
  packAndOpenMagazine,
  toggleSimulatedOffline,
  waitForBoardingCard,
  waitForVisualBoardingCard,
  type TestTopicPayload,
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
 * T13a-c — zero-PII receipts and an honest privacy explainer.
 *
 * Every test runs on BOTH viewports (`mobile` 390x844 and `desktop` 1280x800).
 * The service worker is blocked so `page.route` can serve the mocked catalog.
 *
 * The fixture cover story is `tech story 1` (feed `ars-technica`) whose in-body
 * link points at `example.com/report/tech/1`, so every assertion can prove the
 * queue carries buckets and counts — never text, titles, queries or URLs.
 */

test.use({ serviceWorkers: "block" });

/** The same two-topic fixture, but the cover story really has a hero image. */
const HERO_TOPICS: Record<string, TestTopicPayload> = {
  ...CATALOG_TOPICS,
  tech: {
    ...CATALOG_TOPICS.tech,
    articles: CATALOG_TOPICS.tech.articles.map((article, index) =>
      index === 0 ? { ...article, heroImage: article.imageUrls[0] } : article
    ),
  },
};

async function mockHeroCatalog(page: Page): Promise<void> {
  await page.route("**/data/index.json", (route) => route.fulfill({ json: CATALOG_INDEX }));
  await page.route("**/data/topics/*.json", (route) => {
    const id = route.request().url().endsWith("/science.json") ? "science" : "tech";
    return route.fulfill({ json: HERO_TOPICS[id] });
  });
  await page.route("**/data/images/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES })
  );
}

/** Select `characters` chars of the first body paragraph and return the text. */
async function selectPassage(page: Page, characters: number): Promise<string> {
  return page.getByTestId("reader-body").evaluate((body, length) => {
    const paragraph = body.querySelector("p");
    const node = paragraph?.firstChild;
    if (!paragraph || !node) throw new Error("the fixture body has no first paragraph");

    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, Math.min(length as number, node.textContent?.length ?? 0));

    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    body.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    return selection?.toString() ?? "";
  }, characters);
}

/** The bar auto-hides after a scroll; bring it back before tapping Back. */
async function showReaderBar(page: Page): Promise<void> {
  await page.getByTestId("reader-scroll").evaluate((element) => {
    element.scrollTop = 0;
    element.dispatchEvent(new Event("scroll"));
  });
  await expect(page.getByTestId("reader-bar")).toHaveAttribute("data-hidden", "false");
}

/**
 * Pocket the phone: Chromium does not let a spec change the real page
 * visibility, so override `visibilityState` and fire the same event the app
 * listens to. Restoring it afterwards keeps every later interaction normal.
 */
async function setVisibility(page: Page, state: "hidden" | "visible"): Promise<void> {
  await page.evaluate((next) => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => next,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);
}

/** Every `session_exited` row currently in the local queue. */
async function sessionExitRows(page: Page): Promise<AnalyticsEventRow[]> {
  const rows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
  return rows.filter((row) => row.name === "session_exited");
}

/**
 * Hide the document, wait for exactly the one new receipt, then show it again.
 * A `visible` event that queued anything would make the count two and fail.
 */
async function hideAndReadScreen(page: Page): Promise<AnalyticsEventRow> {
  const before = (await sessionExitRows(page)).length;

  await setVisibility(page, "hidden");
  await expect
    .poll(async () => (await sessionExitRows(page)).length, {
      message: "one session_exited receipt should be queued per hide",
    })
    .toBe(before + 1);

  const rows = await sessionExitRows(page);
  await setVisibility(page, "visible");
  return rows.at(-1)!;
}

/** Every prop must be a primitive; no caller may smuggle an object in. */
function expectPrimitiveProps(event: AnalyticsEventRow): void {
  for (const [key, value] of Object.entries(event.props)) {
    const type = typeof value;
    expect(
      value === null || ["string", "number", "boolean"].includes(type),
      `${event.name}.${key} must be primitive, received ${type}`
    ).toBe(true);
  }
}

/** No receipt may carry quoted text, a story URL or a query string. */
function expectNoPayloadLeak(events: AnalyticsEventRow[]): void {
  const serialized = JSON.stringify(events.map((event) => event.props));
  expect(serialized).not.toContain("tech story 1");
  expect(serialized).not.toContain("word word");
  expect(serialized).not.toContain("https://");
  expect(serialized).not.toContain("/report/");
  expect(serialized).not.toContain("Read the full report");
}

test.describe("zero-PII analytics receipts", () => {
  test("every receipt is counts and buckets only, on both viewports", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockHeroCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // Pack on Wi-Fi; the boarding card is the source of the pack receipt.
    await page.getByRole("button", { name: "Download for flight" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline", {
      timeout: 20_000,
    });

    const packed = await waitForAnalyticsEvent(page, "pack_completed");
    expect(packed.props).toMatchObject({
      topicCount: 2,
      imageMode: "full",
    });
    // Issue #45: the receipt stays within the collector's 12-prop limit, so it
    // is actually accepted; a partial pack still shows up as verified < total.
    expect(packed.props.verifiedImageCount).toBe(packed.props.totalImages);
    expect(Object.keys(packed.props)).toHaveLength(12);
    expect(typeof packed.props.packDurationMs).toBe("number");
    expect(packed.props.packDurationMs as number).toBeGreaterThanOrEqual(0);

    // Fly: queues the external link instead of opening a browser error page.
    await toggleSimulatedOffline(page);
    await expect(page.getByTestId("offline-banner")).toBeVisible();
    await page.getByTestId("open-edition").click();
    await expect(page.getByTestId("cover-story")).toBeVisible();

    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();

    const opened = await waitForAnalyticsEvent(page, "article_opened");
    expect(opened.props).toMatchObject({
      topicId: "tech",
      sourceId: "ars-technica",
      hasHeroImage: true,
    });

    // The `Aa` popover reports the size bucket, never the story it is rendered in.
    await page.getByTestId("reader-typography").click();
    await page.getByTestId("reader-font-up").click();
    const resized = await waitForAnalyticsEvent(page, "font_size_changed");
    expect(resized.props).toMatchObject({ fontSize: 19 });
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("reader-typography-popover")).toHaveCount(0);

    // Saved stories and kept passages carry the feed id, never the passage.
    await page.getByTestId("reader-bookmark").click();
    const bookmarked = await waitForAnalyticsEvent(page, "article_bookmarked");
    expect(bookmarked.props).toMatchObject({
      bookmarked: true,
      topicId: "tech",
      sourceId: "ars-technica",
    });

    const selected = await selectPassage(page, 48);
    expect(selected.trim().length).toBeGreaterThan(20);
    await expect(page.getByTestId("highlight-pill")).toBeVisible();
    await page.getByTestId("highlight-pill").click();
    await page.getByTestId("highlight-note").fill("check the battery detail");
    await page.getByTestId("confirm-highlight").click();
    await expect(page.getByTestId("highlight-composer")).toHaveCount(0);

    const highlighted = await waitForAnalyticsEvent(page, "highlight_created");
    expect(highlighted.props).toMatchObject({
      topicId: "tech",
      sourceId: "ars-technica",
      hasNote: true,
    });
    expect(typeof highlighted.props.textLength).toBe("number");

    await page
      .getByTestId("reader-body")
      .getByRole("link", { name: "Read the full report" })
      .click();
    await expect(page.getByTestId("reader-toast")).toHaveText("Saved for later");

    const queued = await waitForAnalyticsEvent(page, "offline_link_queued");
    expect(queued.props).toMatchObject({ host: "example.com" });
    expect(queued.isOffline).toBe(true);

    // Finishing the story keeps the feed slug and counts — never the title.
    await page.getByTestId("reader-scroll").evaluate((element) => {
      element.scrollTop = element.scrollHeight - element.clientHeight;
    });
    const completed = await waitForAnalyticsEvent(page, "article_completed");
    expect(completed.props).toMatchObject({
      topicId: "tech",
      sourceId: "ars-technica",
    });
    expect(typeof completed.props.activeSeconds).toBe("number");

    // The length filter still reports its bucket after landing.
    await showReaderBar(page);
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await page.getByTestId("length-quick").click();
    const filtered = await waitForAnalyticsEvent(page, "filter_used");
    expect(filtered.props).toMatchObject({ filter: "quick" });

    const receipts = [
      packed,
      opened,
      resized,
      bookmarked,
      highlighted,
      queued,
      completed,
      filtered,
    ];
    receipts.forEach(expectPrimitiveProps);
    expectNoPayloadLeak(receipts);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the ⚙ sheet names what is counted and what never is", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await expect(page.getByTestId("reading-stats")).toBeVisible();

    // T18b-b: the privacy explainer now lives in the ⚙ sheet.
    await page.getByTestId("open-settings").click();
    const dialog = page.getByTestId("settings-modal");
    await expect(dialog).toBeVisible();

    await expect(dialog.getByTestId("analytics-sent")).toContainText("Counted, never quoted");
    await expect(dialog.getByTestId("analytics-sent")).toContainText("Topics downloaded");
    await expect(dialog.getByTestId("analytics-sent")).toContainText("just basic counts");
    await expect(dialog.getByTestId("analytics-never-sent")).toContainText("Never recorded");
    await expect(dialog.getByTestId("analytics-never-sent")).toContainText(
      "Story titles and quotes"
    );
    await expect(dialog.getByTestId("analytics-never-sent")).toContainText("search words");
    await expect(dialog.getByTestId("analytics-never-sent")).toContainText("story links");

    // The Saved tab no longer hosts the switch, only the library.
    await expect(page.getByRole("main").getByTestId("analytics-optout")).toHaveCount(0);

    // Opting out still queues nothing at all.
    const optOut = dialog.getByTestId("analytics-optout");
    await expect(optOut).toHaveAttribute("aria-checked", "true");
    await optOut.click();
    await expect(optOut).toHaveAttribute("aria-checked", "false");

    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-modal")).toHaveCount(0);

    const before = ((await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? []).length;
    await page.getByTestId("theme-cycle").click();
    await page.waitForTimeout(300);
    const after = ((await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? []).length;
    expect(after, "no events may be queued while opted out").toBe(before);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

/**
 * Issue — anonymous PWA install counting.
 *
 * Chromium reports an install with `appinstalled`; iOS Safari and Android
 * Firefox only reveal it on the next home-screen launch. Both paths must queue
 * exactly one `pwa_installed` receipt carrying only the coarse `via` bucket.
 */
test.describe("anonymous PWA install receipts", () => {
  test("counts a Chromium install once and keeps it zero-PII", async ({ page }, testInfo) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // Chromium's own signal for a finished install.
    await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));

    const installed = await waitForAnalyticsEvent(page, "pwa_installed");
    expect(installed.props).toEqual({ via: "browser_prompt" });
    expect(installed.viewport).toBe(testInfo.project.name);
    expect(installed.isOffline).toBe(false);
    expectPrimitiveProps(installed);

    // The durable one-time claim is a flag, never an identifier.
    expect(
      await page.evaluate(() => localStorage.getItem("preflight:pwa-installed-tracked"))
    ).toBe("1");

    // A repeated event cannot double-count the same device.
    await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
    await page.waitForTimeout(300);

    const rows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
    const receipts = rows.filter((row) => row.name === "pwa_installed");
    expect(receipts).toHaveLength(1);
    expectNoPayloadLeak(receipts);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("counts the first home-screen launch once and marks app_opened standalone", async ({
    page,
  }, testInfo) => {
    const errors = watchForErrors(page);

    // Legacy iOS Safari exposes install state as `navigator.standalone`.
    await page.addInitScript(() => {
      Object.defineProperty(window.navigator, "standalone", { get: () => true });
    });

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    const opened = await waitForAnalyticsEvent(page, "app_opened");
    expect(opened.props).toMatchObject({ standalone: true });
    expect(opened.viewport).toBe(testInfo.project.name);

    const installed = await waitForAnalyticsEvent(page, "pwa_installed");
    expect(installed.props).toEqual({ via: "homescreen_launch" });
    expectPrimitiveProps(installed);

    expect(
      await page.evaluate(() => localStorage.getItem("preflight:pwa-installed-tracked"))
    ).toBe("1");

    // A second home-screen launch still reports `app_opened`, but the install is
    // never counted again — the flag already claimed the receipt.
    const appOpenedRows = async () =>
      ((await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? []).filter(
        (row) => row.name === "app_opened"
      ).length;
    const before = await appOpenedRows();

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
    await expect.poll(appOpenedRows).toBeGreaterThan(before);

    const rows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
    expect(rows.filter((row) => row.name === "pwa_installed")).toHaveLength(1);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

/**
 * Aggregate drop-off — `session_exited { screen }`.
 *
 * Backgrounding or closing the app records only the high-level screen that was
 * on view. Six of the seven buckets are reachable in one flight; every hide
 * must queue exactly one receipt whose only prop is the bucket name, never the
 * route or story id, and opting out must silence it completely.
 */
test.describe("aggregate screen exit", () => {
  test("each high-level screen reports its own bucket and nothing else", async ({ page }) => {
    const errors = watchForErrors(page);

    // The masonry flight carries a real gallery, so the Photos chapter — and
    // therefore the `photos` bucket — is reachable on both viewports.
    await mockMasonryGalleryCatalog(page);
    await gotoApp(page);
    await waitForVisualBoardingCard(page);

    // 1. The boarding card is `preflight`.
    expect((await hideAndReadScreen(page)).props).toEqual({ screen: "preflight" });

    // 2. The edition cover is `read`.
    await packAndOpenMagazine(page);
    expect((await hideAndReadScreen(page)).props).toEqual({ screen: "read" });

    // 3. An open story is `article` — the hash carries a real story id that
    //    must never appear in the receipt.
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    expect((await hideAndReadScreen(page)).props).toEqual({ screen: "article" });

    // 4. The Photos chapter is `photos`.
    await showReaderBar(page);
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await page.getByTestId("chapter-photos").click();
    await expect(page.getByTestId("photos-chapter")).toBeVisible();
    expect((await hideAndReadScreen(page)).props).toEqual({ screen: "photos" });

    // 5. A different top-level tab is `saved`.
    await page.getByTestId("chapter-all").click();
    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await expect(page.getByTestId("reading-stats")).toBeVisible();
    expect((await hideAndReadScreen(page)).props).toEqual({ screen: "saved" });

    // 6. The ⚙ sheet is `settings` (its overlay entry sits on the current tab).
    await page.getByTestId("open-settings").click();
    await expect(page.getByTestId("settings-modal")).toBeVisible();
    expect((await hideAndReadScreen(page)).props).toEqual({ screen: "settings" });
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-modal")).toHaveCount(0);

    // 7. Wind Down is `winddown` — never the edition underneath it.
    await primaryNav(page).getByRole("button", { name: "Read" }).click();
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await page.getByTestId("open-winddown").click();
    await expect(page.getByTestId("winddown-overlay")).toBeVisible();
    expect((await hideAndReadScreen(page)).props).toEqual({ screen: "winddown" });

    const rows = await sessionExitRows(page);
    expect(rows).toHaveLength(7);
    for (const row of rows) {
      expect(Object.keys(row.props)).toEqual(["screen"]);
      expectPrimitiveProps(row);
    }
    // No route, story id or quoted content ever reaches the queue.
    expect(JSON.stringify(rows.map((row) => row.props))).not.toContain("#");
    expect(JSON.stringify(rows.map((row) => row.props))).not.toContain("tech");
    expectNoPayloadLeak(rows);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the opt-out switch silences the exit receipt entirely", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    await page.getByTestId("open-settings").click();
    const dialog = page.getByTestId("settings-modal");
    await expect(dialog).toBeVisible();

    const optOut = dialog.getByTestId("analytics-optout");
    await expect(optOut).toHaveAttribute("aria-checked", "true");
    await optOut.click();
    await expect(optOut).toHaveAttribute("aria-checked", "false");

    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-modal")).toHaveCount(0);

    const before = (await sessionExitRows(page)).length;
    await setVisibility(page, "hidden");
    await page.waitForTimeout(400);
    expect((await sessionExitRows(page)).length, "no exit receipt while opted out").toBe(before);

    await setVisibility(page, "visible");
    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

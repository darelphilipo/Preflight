import { expect, test, type Page } from "@playwright/test";
import {
  mockCatalog,
  packAndOpenMagazine,
  toggleSimulatedOffline,
  waitForBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  readTable,
  seedTable,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";

/**
 * T5 — the zero-chrome cabin reader.
 *
 * Every test runs on BOTH viewports (`mobile` 390x844 and `desktop` 1280x800).
 * The service worker is blocked so `page.route` can serve the mocked catalog,
 * while IndexedDB and Cache Storage stay real.
 *
 * The shared fixture packs `tech story 1`, `science story 1`, `tech story 2` in
 * that order, so the cover is `tech story 1` and the reader's Next story is
 * `science story 1`.
 */

test.use({ serviceWorkers: "block" });

type ArticleStateRow = { id: string; scrollProgress: number; isRead: boolean; isBookmarked: boolean };
type QueuedLinkRow = { url: string; title: string; fromArticleId?: string };

async function openPackedEdition(page: Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
}

async function openCoverStory(page: Page): Promise<void> {
  await page.getByTestId("open-cover-story").click();
  await expect(page.getByTestId("article-reader")).toBeVisible();
}

/** Scroll the reader's own column, not the window, and wait for the handler. */
async function scrollReader(page: Page, fraction: number): Promise<void> {
  await page.getByTestId("reader-scroll").evaluate((element, ratio) => {
    const max = element.scrollHeight - element.clientHeight;
    element.scrollTop = max * ratio;
  }, fraction);
}

test.describe("cabin reader", () => {
  test("reads a story edge-to-edge with progress, a hiding bar and Next story", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);
    await openCoverStory(page);

    await expect(page.getByTestId("reader-title")).toHaveText("tech story 1");
    await expect(page.getByTestId("reader-body")).toBeVisible();
    // The body really is the packed article, not a placeholder.
    await expect(page.getByTestId("reader-body")).toContainText("word word");

    const opened = await waitForAnalyticsEvent(page, "article_opened");
    expect(opened.props).toMatchObject({ topicId: "tech", resumed: false });
    // No title, URL or identifier may ride along with the event.
    expect(JSON.stringify(opened.props)).not.toContain("tech story 1");

    // Nothing has been read yet.
    await expect(page.getByTestId("reader-progress")).toHaveAttribute("data-progress", "0.000");

    // Reading down the page hides the bar…
    await scrollReader(page, 0.5);
    await expect(page.getByTestId("reader-bar")).toHaveAttribute("data-hidden", "true");
    await expect
      .poll(async () =>
        Number(await page.getByTestId("reader-progress").getAttribute("data-progress"))
      )
      .toBeGreaterThan(0.4);

    // …and scrolling back up brings it home.
    await page.getByTestId("reader-scroll").evaluate((element) => {
      element.scrollTop = Math.max(0, element.scrollTop - 220);
    });
    await expect(page.getByTestId("reader-bar")).toHaveAttribute("data-hidden", "false");

    // Reaching the end finishes the story and takes its minutes off the clock.
    await scrollReader(page, 1);
    await expect(page.getByTestId("reader-finished")).toBeVisible();
    await expect
      .poll(async () =>
        Number(await page.getByTestId("reader-progress").getAttribute("data-progress"))
      )
      .toBeGreaterThan(0.9);

    const completed = await waitForAnalyticsEvent(page, "article_completed");
    expect(completed.props).toMatchObject({ topicId: "tech", readMinutes: 14 });

    // A quiet Next story link moves straight into the following story.
    await page.getByTestId("reader-next").click();
    await expect(page.getByTestId("reader-title")).toHaveText("science story 1");

    // Back returns to the cover with the finished story's minutes already gone.
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(page.getByTestId("edition-time-left")).toContainText("42m");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("resumes the scroll position after a reload", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);
    await openCoverStory(page);

    await scrollReader(page, 0.6);

    // The debounced save must reach Dexie before the reload.
    await expect
      .poll(async () => {
        const rows = (await readTable<ArticleStateRow>(page, "articles")) ?? [];
        return rows.find((row) => row.id === "tech-1")?.scrollProgress ?? 0;
      })
      .toBeGreaterThan(0.5);

    await page.reload({ waitUntil: "domcontentloaded" });
    await primaryNav(page).getByRole("button", { name: "Read" }).click();
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await openCoverStory(page);

    // Restored before paint: the column is already 60% down, not at the top.
    await expect
      .poll(async () => page.getByTestId("reader-scroll").evaluate((element) => element.scrollTop))
      .toBeGreaterThan(100);

    await expect
      .poll(async () =>
        Number(await page.getByTestId("reader-progress").getAttribute("data-progress"))
      )
      .toBeGreaterThan(0.5);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("queues an external link for after landing when the radios are off", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // Pack on Wi-Fi, then fly.
    await page.getByRole("button", { name: "Download for flight" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline", {
      timeout: 20_000,
    });
    // T18b-c: the simulator now lives in the ⚙ sheet's Diagnostics section.
    await toggleSimulatedOffline(page);
    await expect(page.getByTestId("offline-banner")).toBeVisible();
    await page.getByTestId("open-edition").click();
    await expect(page.getByTestId("cover-story")).toBeVisible();

    await openCoverStory(page);

    const link = page.getByTestId("reader-body").getByRole("link", { name: "Read the full report" });
    await expect(link).toBeVisible();
    await link.click();

    // The tap is caught instead of dead-ending in a browser error page…
    await expect(page.getByTestId("reader-toast")).toHaveText("Saved for later");
    await expect(page.getByTestId("article-reader")).toBeVisible();
    expect(page.context().pages()).toHaveLength(1);

    // …and the URL is kept on the device for later.
    await expect
      .poll(async () => {
        const rows = (await readTable<QueuedLinkRow>(page, "queuedLinks")) ?? [];
        return rows.at(-1)?.url ?? "";
      })
      .toBe("https://example.com/report/tech/1");

    const rows = (await readTable<QueuedLinkRow>(page, "queuedLinks")) ?? [];
    expect(rows.at(-1)).toMatchObject({
      title: "Read the full report",
      fromArticleId: "tech-1",
    });

    const queued = await waitForAnalyticsEvent(page, "offline_link_queued");
    expect(queued.props).toMatchObject({ host: "example.com" });
    expect(JSON.stringify(queued.props)).not.toContain("/report/");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  /**
   * Issue #45 — the reader never trusts stored markup.
   *
   * Bodies are sanitized at build time, but IndexedDB is a mutable surface on the
   * device: a hand-edited row, a restored backup or a future packing bug must not
   * become executable markup. The client sanitizes again before rendering.
   */
  test("strips hostile markup from a stored story body before rendering", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    const rows =
      (await readTable<{ id: string; html: string }>(page, "articleContent")) ?? [];
    const target = rows.find((row) => row.id === "tech-1");
    expect(target, "the packed fixture should carry tech-1").toBeTruthy();

    await seedTable(page, "articleContent", [
      {
        ...target,
        html: [
          "<p>Safe copy stays.</p>",
          "<script>window.__preflightPwned = 'script';</script>",
          `<p onclick="window.__preflightPwned = 'handler'">Tap me.</p>`,
          `<a href="javascript:window.__preflightPwned = 'href'">bad link</a>`,
        ].join(""),
      },
    ]);

    await page.reload({ waitUntil: "domcontentloaded" });
    await primaryNav(page).getByRole("button", { name: "Read" }).click();
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await openCoverStory(page);

    // The real copy survives; every executable shell is gone.
    await expect(page.getByTestId("reader-body")).toContainText("Safe copy stays.");
    await expect(page.getByTestId("reader-body").locator("script")).toHaveCount(0);
    await expect(page.getByTestId("reader-body").locator("[onclick]")).toHaveCount(0);
    await expect(
      page.getByTestId("reader-body").locator('a[href^="javascript:"]')
    ).toHaveCount(0);

    // Tapping the stripped element runs nothing at all.
    await page.getByTestId("reader-body").getByText("Tap me.").click();
    expect(
      await page.evaluate(
        () => (window as unknown as { __preflightPwned?: string }).__preflightPwned
      )
    ).toBeUndefined();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

test.describe("live network confirmation", () => {
  test("a working catalog fetch overrides a stuck navigator.onLine flag", async ({ page }) => {
    const errors = watchForErrors(page);

    // A VPN/proxy can leave `navigator.onLine` at false while the network works.
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
    });

    await mockCatalog(page);
    await gotoApp(page);

    // The live 200 proves the radios work, so the banner clears and packing opens.
    await expect(page.getByTestId("offline-banner")).toHaveCount(0);
    await waitForBoardingCard(page);
    await expect(page.getByTestId("offline-pack-hint")).toHaveCount(0);

    const packButton = page.getByRole("button", { name: "Download for flight" });
    await expect(packButton).toBeEnabled();
    await packButton.click();
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline", {
      timeout: 20_000,
    });

    // Packing really happened online: the event is not marked offline.
    const packed = await waitForAnalyticsEvent(page, "pack_completed");
    expect(packed.isOffline).toBe(false);

    expectNoErrors(errors);
  });
});

import { expect, test, type Page } from "@playwright/test";
import {
  mockGalleryCatalog,
  packAndOpenMagazine,
  waitForBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  readCachePaths,
  readTable,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";

/**
 * T7 — the real airplane-mode gate.
 *
 * Every other packing spec blocks the service worker so `page.route` can mock
 * the catalog. This one is the opposite: it is the only place where the *real*
 * production service worker must boot the app after a reload with the radios
 * switched off, while IndexedDB and Cache Storage hold the packed edition.
 *
 * The catalog is still mocked (the networked fetch happens before the worker is
 * allowed to register), so nothing here depends on third-party RSS uptime.
 *
 * Runs on BOTH viewports: `mobile` (390x844) and `desktop` (1280x800).
 */

test.use({ serviceWorkers: "allow" });

type ArticleStateRow = { id: string; scrollProgress: number };
type EditionRow = { id: string; status: string; articleCount: number };
type QueuedLinkRow = { url: string; title: string; fromArticleId?: string };

/**
 * Hold the auto-registered service worker back until the pack is on the device.
 *
 * The generated `registerSW.js` registers on `window.load`, and once Workbox
 * claims the page its NetworkFirst rule serves the catalog itself — which would
 * bypass Playwright's route mocks and hand the app the empty seeded catalog.
 * Deferring the registration keeps the network mocked during packing; the test
 * then starts the very same worker to serve the offline reload.
 */
async function holdServiceWorker(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const container = navigator.serviceWorker;
    if (!container) return;

    const originalRegister = container.register.bind(container);
    const start = () => new URL("sw.js", document.baseURI).toString();
    const scope = () => new URL("./", document.baseURI).pathname;

    // The injected register script awaits this promise and never errors.
    container.register = () => new Promise(() => {});

    (
      window as unknown as { __preflightStartServiceWorker?: () => Promise<unknown> }
    ).__preflightStartServiceWorker = () => {
      container.register = originalRegister;
      return originalRegister(start(), { scope: scope() });
    };
  });
}

/** Let the deferred worker register, install its precache and claim this page. */
async function startServiceWorker(page: Page): Promise<void> {
  await page.evaluate(() => {
    const start = (
      window as unknown as { __preflightStartServiceWorker?: () => Promise<unknown> }
    ).__preflightStartServiceWorker;

    if (!start) throw new Error("the service-worker hold was never installed");
    return start();
  });

  await expect
    .poll(async () => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), {
      message: "the service worker should control the page before the radios go off",
      timeout: 20_000,
    })
    .toBe(true);
}

/** Scroll the reader's own column (not the window) and wait for React to read it. */
async function scrollReader(page: Page, fraction: number): Promise<void> {
  await page.getByTestId("reader-scroll").evaluate((element, ratio) => {
    const max = element.scrollHeight - element.clientHeight;
    element.scrollTop = max * ratio;
  }, fraction);
}

async function showReaderBar(page: Page): Promise<void> {
  await page.getByTestId("reader-scroll").evaluate((element) => {
    element.scrollTop = 0;
    element.dispatchEvent(new Event("scroll"));
  });
  await expect(page.getByTestId("reader-bar")).toHaveAttribute("data-hidden", "false");
}

test.describe("airplane mode", () => {
  test("boots, searches, resumes and queues links with the radios off", async ({ page }) => {
    const errors = watchForErrors(page);

    await holdServiceWorker(page);
    await mockGalleryCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    // The edition is genuinely on the device before the radios go off …
    const editions = (await readTable<EditionRow>(page, "editions")) ?? [];
    expect(editions).toHaveLength(1);
    expect(editions[0]).toMatchObject({ status: "ready", articleCount: 4 });

    const cachesBefore = await readCachePaths(page);
    // Four story heroes + the two Wikimedia Commons gallery photos.
    expect(cachesBefore.images).toHaveLength(6);
    expect(cachesBefore.catalog.length).toBeGreaterThanOrEqual(3);

    // … and the shell is in the worker's precache, so a reload can boot alone.
    await startServiceWorker(page);

    const context = page.context();
    await context.setOffline(true);
    await expect(page.getByTestId("offline-banner")).toBeVisible();

    // A real reload with no network at all: served entirely by the service worker.
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("cover-story")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("offline-banner")).toBeVisible();

    // The cover photo really decoded from Cache Storage, not a broken frame.
    const coverLoaded = await page.getByTestId("cover-image").evaluate((image) => {
      const photo = image as HTMLImageElement;
      return photo.complete && photo.naturalWidth > 0;
    });
    expect(coverLoaded).toBe(true);

    // T9b — the back-of-the-magazine photo spread is on the device too.
    await page.getByTestId("photo-gallery").scrollIntoViewIfNeeded();
    const galleryLoaded = await page
      .getByTestId("gallery-thumb-commons-sunset-over-the-baltic-sea")
      .evaluate((image) => {
        const photo = image as HTMLImageElement;
        return photo.complete && photo.naturalWidth > 0;
      });
    expect(galleryLoaded).toBe(true);

    await page.getByTestId("gallery-photo-commons-sunset-over-the-baltic-sea").click();
    await expect(page.getByTestId("gallery-viewer")).toBeVisible();
    await expect(page.getByTestId("gallery-viewer-title")).toHaveText(
      "Sunset over the Baltic Sea"
    );
    const viewerLoaded = await page.getByTestId("gallery-viewer-image").evaluate((image) => {
      const photo = image as HTMLImageElement;
      return photo.complete && photo.naturalWidth > 0;
    });
    expect(viewerLoaded).toBe(true);
    // In the air there is nowhere for the source page to go.
    await expect(page.getByTestId("gallery-source-link")).toHaveCount(0);
    await page.getByTestId("gallery-close").click();
    await expect(page.getByTestId("gallery-viewer")).toHaveCount(0);

    // Instant offline search still works with no network.
    await page.getByTestId("search-toggle").click();
    await page.getByTestId("search-input").fill("ocean");
    await expect(page.getByTestId("search-count")).toContainText("2 stories found");
    await expect(page.getByTestId("story-tech-2")).toBeVisible();

    const searched = await waitForAnalyticsEvent(page, "offline_search");
    expect(searched.isOffline).toBe(true);

    await page.getByRole("button", { name: "Close search" }).click();
    await expect(page.getByTestId("story-list").locator("li")).toHaveCount(3);

    // Read halfway through the cover story so there is a position to resume.
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await expect(page.getByTestId("reader-body")).toContainText("word word");
    await scrollReader(page, 0.6);

    await expect
      .poll(async () => {
        const rows = (await readTable<ArticleStateRow>(page, "articles")) ?? [];
        return rows.find((row) => row.id === "tech-1")?.scrollProgress ?? 0;
      })
      .toBeGreaterThan(0.5);

    // Second offline reload straight from the reader: the position is read back
    // from IndexedDB when the story is opened again.
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("cover-story")).toBeVisible({ timeout: 20_000 });
    // The probe's short grace period must settle before the app trusts "offline".
    await expect(page.getByTestId("offline-banner")).toBeVisible();
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();

    await expect
      .poll(async () => page.getByTestId("reader-scroll").evaluate((element) => element.scrollTop))
      .toBeGreaterThan(100);
    await expect
      .poll(async () =>
        Number(await page.getByTestId("reader-progress").getAttribute("data-progress"))
      )
      .toBeGreaterThan(0.5);

    // An external link tapped in the air is queued for after landing, not lost.
    await page
      .getByTestId("reader-body")
      .getByRole("link", { name: "Read the full report" })
      .click();
    await expect(page.getByTestId("reader-toast")).toHaveText("Saved to Read After Landing");
    await expect(page.getByTestId("article-reader")).toBeVisible();
    expect(page.context().pages()).toHaveLength(1);

    await expect
      .poll(async () => {
        const rows = (await readTable<QueuedLinkRow>(page, "queuedLinks")) ?? [];
        return rows.at(-1)?.url ?? "";
      })
      .toBe("https://example.com/report/tech/1");

    const queued = await waitForAnalyticsEvent(page, "offline_link_queued");
    expect(queued.props).toMatchObject({ host: "example.com" });
    expect(queued.isOffline).toBe(true);

    // The Saved tab reads the same offline device state.
    await showReaderBar(page);
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await expect(page.getByTestId("queued-links").locator("li")).toHaveCount(1);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

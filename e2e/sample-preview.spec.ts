import { expect, test, type Page } from "@playwright/test";
import {
  CATALOG_INDEX,
  CATALOG_TOPICS,
  closeSettingsSheet,
  downloadForFlight,
  mockCatalog,
  mockPreviewImageCatalog,
  mockRegionSampleCatalog,
  mockSampleThumbnailCatalog,
  openReadyPreflight,
  openSettingsSheet,
  pngBytes,
  toggleSimulatedOffline,
  waitForBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  seedPreference,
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
 * `Sample preview` pill and sticky **Download to read offline** bar. Back closes it.
 *
 * A failed catalog read is also retryable here: one tap on **Retry** (or the
 * device coming back online) re-runs the index read instead of dead-ending.
 *
 * Runs on BOTH viewports: mobile (390x844) and desktop (1280x800).
 */

test.use({ serviceWorkers: "block" });

const IOS_SAFARI_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

async function openBoardingCard(page: Page) {
  await gotoApp(page);
  await waitForBoardingCard(page);
  await expect(page.getByTestId("sample-preview")).toBeVisible();
}

/** Seed the stored region before the app boots (a returning traveller). */
async function seedRegion(page: Page, region: "IN" | "US" | "global" | "AU") {
  await page.addInitScript((value) => {
    window.localStorage.setItem("preflight:region", value);
  }, region);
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
    await expect(preview).toContainText(
      "Three real stories from your topics — no download yet."
    );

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

    // These teasers carry no `heroImage`, so a peek still downloads no photo.
    // (Illustrated cards are covered by the `sample thumbnails` block below.)
    expect(imageRequests()).toBe(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("renders the sample's pictures only after the tap", async ({ page }) => {
    const errors = watchForErrors(page);
    const { imageRequests } = await mockPreviewImageCatalog(page);

    await openBoardingCard(page);

    // Mounting the card still downloads no photo.
    expect(imageRequests()).toBe(0);

    await page.getByTestId("preview-card-tech-1").click();
    await expect(page.getByTestId("reader-title")).toHaveText("tech story 1");

    // The verified hero and the in-body figure both render, and both really
    // decoded (a 1×1 placeholder would fail the width check).
    const hero = page.getByTestId("reader-hero-image");
    await expect(hero).toBeVisible();
    expect(
      await hero.evaluate((image: HTMLImageElement) => image.naturalWidth)
    ).toBeGreaterThan(0);

    const inline = page.getByTestId("reader-body").locator("img");
    await expect(inline).toHaveCount(1);
    await expect(inline).toBeVisible();
    expect(
      await inline.evaluate((image: HTMLImageElement) => image.naturalWidth)
    ).toBeGreaterThan(0);

    // Both pictures were fetched by the browser, and only for this open sample.
    expect(imageRequests()).toBeGreaterThanOrEqual(2);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("Try one story changes on each visit and skips opened stories", async ({ page }) => {
    const errors = watchForErrors(page);
    await mockCatalog(page);
    await openBoardingCard(page);
    const teaser = page.getByTestId("try-one-story");
    const cards = page.getByTestId("sample-preview").locator('button[data-testid^="preview-card-"]');

    await expect(teaser).toHaveAttribute("data-sample-id", "science-2");
    await teaser.click();
    await expect(page.getByTestId("reader-title")).toHaveText("science story 2");
    // Closing the story leaves the card as it was, under the thumb.
    await page.goBack();
    await expect(page.getByTestId("reader-title")).toHaveCount(0);
    await expect(teaser).toHaveAttribute("data-sample-id", "science-2");

    const seen: (string | null)[] = [];
    for (let visit = 0; visit < 4; visit += 1) {
      await page.reload();
      await waitForBoardingCard(page);
      await expect(teaser).toBeVisible();
      const id = await teaser.getAttribute("data-sample-id");
      seen.push(id);
      // The peek stays full and never repeats the card's story.
      await expect(cards).toHaveCount(3);
      await expect(page.getByTestId(`preview-card-${id}`)).toHaveCount(0);
      await page.waitForFunction(
        (key) => (localStorage.getItem("preflight:tryStory") ?? "").includes(key!),
        id
      );
    }
    expect(new Set(seen.slice(0, 3)).size).toBe(3);
    expect(seen).not.toContain("science-2");
    expect(seen[3]).toBe(seen[0]);

    // A tab left alone for a while counts as a new visit; a quick look away does not.
    const lookAway = (minutes: number) =>
      page.evaluate((away) => {
        const now = Date.now;
        const show = (state: string) => {
          Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
          document.dispatchEvent(new Event("visibilitychange"));
        };
        show("hidden");
        Date.now = () => now() + away * 60_000;
        show("visible");
        Date.now = now;
      }, minutes);
    await lookAway(5);
    await expect(teaser).toHaveAttribute("data-sample-id", seen[3]!);
    await lookAway(45);
    await expect(teaser).toHaveAttribute("data-sample-id", seen[1]!);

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
    // The lead Tech story moves up to the single compact teaser, so the full
    // peek holds just the other one and never repeats the same story id.
    await expect(page.getByTestId("try-one-story")).toHaveAttribute(
      "data-sample-id",
      "tech-1"
    );
    await expect(
      preview.locator('button[data-testid^="preview-card-"]')
    ).toHaveCount(1);
    await expect(preview.getByTestId("preview-card-tech-1")).toHaveCount(0);
    await expect(preview.getByTestId("preview-card-tech-2")).toBeVisible();

    // Add it back: the three-story mix returns, with the extra teaser up top.
    await page.getByTestId("topic-pill-science").click();
    await expect(page.getByTestId("try-one-story")).toHaveAttribute(
      "data-sample-id",
      "science-2"
    );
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
    await expect(download).toContainText("Download to read offline");
    const downloadLayout = await download.evaluate((element) => {
      const style = window.getComputedStyle(element);
      const icon = element.querySelector("svg");
      const range = document.createRange();
      range.selectNodeContents(element.querySelector(":scope > span") ?? element);
      // One line of text, however many inline pieces the label is made of.
      const lines = new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top)));
      const buttonRect = element.getBoundingClientRect();
      return {
        whiteSpace: style.whiteSpace,
        iconShrink: icon ? window.getComputedStyle(icon).flexShrink : null,
        textLines: lines.size,
        overflow: element.scrollWidth - element.clientWidth,
        left: buttonRect.left,
        right: buttonRect.right,
        viewportWidth: window.innerWidth,
      };
    });
    expect(downloadLayout.whiteSpace).toBe("nowrap");
    expect(downloadLayout.iconShrink).toBe("0");
    expect(downloadLayout.textLines).toBe(1);
    expect(downloadLayout.overflow).toBeLessThanOrEqual(1);
    expect(downloadLayout.left).toBeGreaterThanOrEqual(0);
    expect(downloadLayout.right).toBeLessThanOrEqual(downloadLayout.viewportWidth);
    await expect(page.getByTestId("reader-bar")).toHaveAttribute(
      "data-hidden",
      "false"
    );

    // Issue — the end-of-sample CTA names the real destination, not "last sample".
    await expect(page.getByTestId("reader-finish-edition")).toContainText(
      "Back to boarding pass"
    );

    // Issue — the sticky preview bar is an opaque surface with breathing room
    // above the caption line, so scrolling text never crowds it.
    const bar = page.getByTestId("reader-bar");
    await expect(bar).toHaveCSS("background-color", "rgb(255, 255, 255)");
    const caption = bar.getByText("Like how this reads?");
    await expect(caption).toBeVisible();

    // Browser/Android Back closes the sample, not the app.
    await page.goBack();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect(page.getByTestId("sample-preview")).toBeVisible();
    await expect(page.getByTestId("boarding-card")).toBeVisible();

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

    // The sample closes, the chosen flight downloads, and the app lands on
    // Read with the ready handoff retained on Preflight.
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect(page.getByTestId("cover-story")).toBeVisible({ timeout: 20_000 });
    await openReadyPreflight(page);
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline");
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

/**
 * Issue — preview failures, offline guard & cache hygiene.
 *
 * A preview tap used to fail silently (spinner reset, nothing opened) when a
 * chapter payload was down or a 2-hour deploy had rotated `index.json`. These
 * cases prove the peek now reports the failure in place, refuses live reads in
 * Simulated airplane mode, and can recover once from a stale cached payload.
 */
/**
 * Issue fix — the sample reader bled 10px of boarding card below its own footer.
 *
 * `<ArticleReader>` sat inside the boarding card's `space-y-2.5` section, so
 * Tailwind gave the `fixed inset-0` overlay a bottom margin and the `PREFLIGHT`
 * nav pill showed beneath `← Back`. The reader now lives outside that section
 * (and carries `m-0`), so it always covers the whole viewport — including while
 * the iOS install tip is rendered below the card.
 */
test.describe("preview reader geometry", () => {
  test.use({ userAgent: IOS_SAFARI_UA, serviceWorkers: "block" });

  test("covers the full viewport height with the install tip on the card", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await openBoardingCard(page);

    // Pack from the sample footer: the boarding card now renders <IosInstallTip>
    // as the sibling that used to sit *after* the fixed reader.
    await page.getByTestId("preview-card-tech-1").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await page.getByTestId("preview-download").click();
    await expect(page.getByTestId("cover-story")).toBeVisible({ timeout: 20_000 });
    await openReadyPreflight(page);
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline");
    await expect(page.getByTestId("ios-install-tip-preflight")).toBeVisible();

    // A packed edition folds the peek, so open it again before reopening a sample.
    const preview = page.getByTestId("sample-preview");
    const toggle = preview.getByTestId("preview-toggle");
    if (await toggle.isVisible()) await toggle.click();

    // Reopen a sample with that sibling present.
    await preview.getByTestId("preview-card-tech-1").click();
    const reader = page.getByTestId("article-reader");
    await expect(reader).toBeVisible();

    const geometry = await reader.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      const style = window.getComputedStyle(node);
      return {
        top: rect.top,
        bottom: rect.bottom,
        marginTop: style.marginTop,
        marginBottom: style.marginBottom,
        viewportHeight: window.innerHeight,
      };
    });

    expect(geometry.top).toBe(0);
    expect(Math.abs(geometry.bottom - geometry.viewportHeight)).toBeLessThan(1);
    expect(geometry.marginTop).toBe("0px");
    expect(geometry.marginBottom).toBe("0px");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

test.describe("preview resilience", () => {
  test("shows a quiet inline error when the chapter read fails", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    // Registered after the shared route: this chapter is down when tapped.
    await page.route("**/data/topics/tech.json", (route) =>
      route.fulfill({ status: 503, body: "temporarily unavailable" })
    );
    await openBoardingCard(page);

    const preview = page.getByTestId("sample-preview");
    const card = preview.getByTestId("preview-card-tech-1");
    await card.click();

    const error = preview.getByTestId("preview-error");
    await expect(error).toBeVisible();
    await expect(error).toContainText("Couldn't open this preview");

    // No reader, no stuck spinner: the card is tappable for a retry.
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect(card).toBeEnabled();

    await expectNoHorizontalOverflow(page);
    // The 503 is injected on purpose; the app itself must stay quiet.
    expectNoErrors(errors, { allowConsole: [/503/] });
  });

  test("evicts a stale cached chapter and retries once from the network", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    let techCalls = 0;

    await mockCatalog(page);
    // The first read is a stale build that no longer carries `tech-2`; the
    // second read is the fresh payload the retry must ask for.
    await page.route("**/data/topics/tech.json", (route) => {
      techCalls += 1;
      const articles =
        techCalls === 1
          ? CATALOG_TOPICS.tech.articles.slice(0, 1)
          : CATALOG_TOPICS.tech.articles;
      return route.fulfill({ json: { ...CATALOG_TOPICS.tech, articles } });
    });

    await openBoardingCard(page);
    const preview = page.getByTestId("sample-preview");

    // Opening `tech-1` caches the stale chapter payload (only `tech-1`).
    await preview.getByTestId("preview-card-tech-1").click();
    await expect(page.getByTestId("reader-title")).toHaveText("tech story 1");
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    // `tech-2` is missing from that cached payload: one live retry recovers it.
    await preview.getByTestId("preview-card-tech-2").click();
    await expect(page.getByTestId("reader-title")).toHaveText("tech story 2");
    expect(techCalls).toBe(2);

    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect(preview.getByTestId("preview-error")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("Simulated airplane mode reads no chapter and no thumbnail", async ({ page }) => {
    const errors = watchForErrors(page);
    const topicRequests: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (path.includes("/data/topics/")) topicRequests.push(path);
    });

    const { imageRequests } = await mockSampleThumbnailCatalog(page);
    await openBoardingCard(page);

    const preview = page.getByTestId("sample-preview");
    // The illustrated cards really did paint their index-listed thumbnails.
    await expect(preview.getByTestId("preview-thumb-tech-1")).toBeVisible();

    await toggleSimulatedOffline(page);

    // Airplane mode retires the thumbnails entirely rather than leaving a
    // broken/live network image behind.
    await expect(preview.locator("img")).toHaveCount(0);
    const imagesBeforeTap = imageRequests();

    await preview.getByTestId("preview-card-tech-1").click();

    await expect(preview.getByTestId("preview-error")).toBeVisible();
    await expect(preview.getByTestId("preview-error")).toContainText(
      "Reconnect to preview stories."
    );
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    // No live read was attempted while the simulator was on.
    expect(topicRequests).toEqual([]);
    expect(imageRequests()).toBe(imagesBeforeTap);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

/**
 * Issue — region-aware peek cards.
 *
 * The teaser index now carries each story's coarse feed region, so the boarding
 * card's three samples obey the same matcher as the packer: a Global/US/UK
 * visitor can never be offered an India-only story, an India visitor still sees
 * The Hindu beside global news, and changing the region in Settings repaints the
 * cards immediately (no reload).
 */
test.describe("region-aware samples", () => {
  test("a Global visitor never sees India-only teasers", async ({ page }) => {
    const errors = watchForErrors(page);
    await seedRegion(page, "global");
    await mockRegionSampleCatalog(page);

    await openBoardingCard(page);

    const preview = page.getByTestId("sample-preview");
    await expect(page.getByTestId("try-one-story")).toHaveAttribute(
      "data-sample-id",
      "tech-1"
    );
    await expect(preview.getByTestId("preview-card-science-1")).toBeVisible();
    await expect(preview.getByTestId("preview-card-tech-1")).toHaveCount(0);
    await expect(preview.getByTestId("preview-card-tech-2")).toHaveCount(0);
    await expect(preview.getByTestId("preview-card-science-2")).toHaveCount(0);
    await expect(
      preview.locator('button[data-testid^="preview-card-"]')
    ).toHaveCount(1);
    await expect(page.getByTestId("sample-preview")).not.toContainText("The Hindu");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("a US visitor also never sees India-only teasers", async ({ page }) => {
    const errors = watchForErrors(page);
    await seedRegion(page, "US");
    await mockRegionSampleCatalog(page);

    await openBoardingCard(page);

    const preview = page.getByTestId("sample-preview");
    await expect(page.getByTestId("try-one-story")).toHaveAttribute(
      "data-sample-id",
      "tech-1"
    );
    await expect(preview.getByTestId("preview-card-science-1")).toBeVisible();
    await expect(preview.getByTestId("preview-card-tech-1")).toHaveCount(0);
    await expect(preview.getByTestId("preview-card-tech-2")).toHaveCount(0);
    await expect(preview).not.toContainText("The Hindu");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("an India visitor sees The Hindu beside the global stories", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await seedRegion(page, "IN");
    await mockRegionSampleCatalog(page);

    await openBoardingCard(page);

    const preview = page.getByTestId("sample-preview");
    await expect(page.getByTestId("try-one-story")).toHaveAttribute(
      "data-sample-id",
      "tech-1"
    );
    await expect(preview.getByTestId("preview-card-science-1")).toBeVisible();
    await expect(preview.getByTestId("preview-card-tech-1")).toHaveCount(0);

    const india = preview.getByTestId("preview-card-tech-2");
    await expect(india).toBeVisible();
    await expect(india).toContainText("The Hindu");
    await expect(india).toContainText("India tech story");
    // Australia-only teasers stay out of an India flight.
    await expect(preview.getByTestId("preview-card-science-2")).toHaveCount(0);
    await expect(
      preview.locator('button[data-testid^="preview-card-"]')
    ).toHaveCount(2);

    // The matching teaser still opens the real story in the reader.
    await india.click();
    await expect(page.getByTestId("reader-title")).toHaveText("India tech story");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("changing region in Settings repaints the cards without a reload", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await seedRegion(page, "global");
    await mockRegionSampleCatalog(page);

    await openBoardingCard(page);

    const preview = page.getByTestId("sample-preview");
    await expect(preview.getByTestId("preview-card-tech-2")).toHaveCount(0);
    await expect(
      preview.locator('button[data-testid^="preview-card-"]')
    ).toHaveCount(1);

    await openSettingsSheet(page);
    await page.getByTestId("region-select").selectOption("IN");
    await closeSettingsSheet(page);

    // Same page, same mounted card: the India teaser appears in place.
    await expect(preview.getByTestId("preview-card-tech-2")).toBeVisible();
    await expect(preview.getByTestId("preview-card-tech-2")).toContainText(
      "The Hindu"
    );
    await expect(
      preview.locator('button[data-testid^="preview-card-"]')
    ).toHaveCount(2);

    // Flipping back to Global hides it again, also with no reload.
    await openSettingsSheet(page);
    await page.getByTestId("region-select").selectOption("global");
    await closeSettingsSheet(page);

    await expect(preview.getByTestId("preview-card-tech-2")).toHaveCount(0);
    await expect(
      preview.locator('button[data-testid^="preview-card-"]')
    ).toHaveCount(1);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("changing region after packing asks for a fresh download", async ({ page }) => {
    const errors = watchForErrors(page);
    await seedRegion(page, "global");
    await mockRegionSampleCatalog(page);

    await gotoApp(page);
    await waitForBoardingCard(page);

    // Pack a 1-hour flight, then return to the card that offers the handoff.
    await downloadForFlight(page);
    await openReadyPreflight(page);
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline");
    await expect(page.getByTestId("open-edition")).toBeVisible();

    // A different region changes which stories that flight should carry, so the
    // packed edition is stale even though the topic pills did not move.
    await openSettingsSheet(page);
    await page.getByTestId("region-select").selectOption("IN");
    await closeSettingsSheet(page);

    await expect(page.getByTestId("open-edition")).toHaveCount(0);
    await expect(page.getByTestId("replace-reassurance")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Download a fresh copy" })
    ).toBeVisible();

    // A reload is a returning traveller, not a choice change: the handoff is
    // back and the peek is folded (no dirty flag on hydration).
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForBoardingCard(page);
    await expect(page.getByTestId("open-edition")).toBeVisible();
    await expect(page.getByTestId("replace-reassurance")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

/**
 * Issue — thumbnails on the peek cards.
 *
 * The teaser ships an optional `heroImage` inside `index.json`, so the boarding
 * card paints the magazine's illustrated quality before anything is downloaded.
 * The pictures obey the same rules as the rest of the app: Text only never
 * renders an `<img>`, a folded peek fetches nothing, and a failed photo quietly
 * collapses to the text card.
 */
test.describe("sample thumbnails", () => {
  test("paints a real thumbnail on a teaser that carries a hero", async ({ page }) => {
    const errors = watchForErrors(page);

    const { imageRequests } = await mockSampleThumbnailCatalog(page);
    await openBoardingCard(page);

    const preview = page.getByTestId("sample-preview");
    // Round-robin order is untouched — the illustrated teasers are the leads.
    await expect(preview.getByTestId("preview-card-tech-1")).toBeVisible();
    await expect(preview.getByTestId("preview-card-science-1")).toBeVisible();
    await expect(preview.getByTestId("preview-card-tech-2")).toBeVisible();

    const thumb = preview.getByTestId("preview-thumb-tech-1");
    await expect(thumb).toBeVisible();
    // A decoded picture, not a broken frame.
    expect(
      await thumb.evaluate((image: HTMLImageElement) => image.naturalWidth)
    ).toBeGreaterThan(0);
    await expect(thumb).toHaveAttribute("loading", "lazy");
    await expect(thumb).toHaveAttribute("decoding", "async");
    // Same 72px rounded crop the Read cards use.
    await expect(thumb).toHaveCSS("width", "72px");
    await expect(thumb).toHaveCSS("height", "72px");
    await expect(thumb).toHaveCSS("object-fit", "cover");

    await expect(preview.getByTestId("preview-thumb-science-1")).toBeVisible();

    // A teaser with no hero keeps the clean full-width text card: no img at all.
    await expect(
      preview.getByTestId("preview-card-tech-2").locator("img")
    ).toHaveCount(0);

    // Every visible word on the card stays at or above the 12px floor.
    const smallest = await preview
      .getByTestId("preview-card-tech-1")
      .evaluate((card) =>
        Math.min(
          ...[...card.querySelectorAll("span")]
            .filter((node) => node.textContent?.trim())
            .map((node) => Number.parseFloat(getComputedStyle(node).fontSize))
        )
      );
    expect(smallest).toBeGreaterThanOrEqual(12);

    // The picture rode in the index; no chapter file was read to paint it.
    expect(imageRequests()).toBeGreaterThanOrEqual(2);

    // A 375px phone still gets a single, overflow-free column.
    await page.setViewportSize({ width: 375, height: 667 });
    await expect(thumb).toBeVisible();
    await expectNoHorizontalOverflow(page);

    expectNoErrors(errors);
  });

  test("draws an illustrated story ahead of a text-only lead", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    // The newest tech teaser is text-only; the older one has a photo. The peek
    // must lead the chapter with the picture instead.
    const index = {
      ...CATALOG_INDEX,
      samples: (CATALOG_INDEX.samples ?? []).map((sample) =>
        sample.id === "tech-2"
          ? { ...sample, heroImage: "./data/images/thumb-tech-2.webp" }
          : sample
      ),
    };
    await page.route("**/data/index.json", (route) => route.fulfill({ json: index }));
    await page.route("**/data/images/thumb-tech-2.webp", (route) =>
      route.fulfill({ status: 200, contentType: "image/png", body: pngBytes(144, 144) })
    );

    await openBoardingCard(page);

    const preview = page.getByTestId("sample-preview");
    const order = await preview
      .locator('button[data-testid^="preview-card-"]')
      .evaluateAll((cards) => cards.map((card) => card.getAttribute("data-testid")));
    expect(order).toEqual([
      "preview-card-tech-2",
      "preview-card-science-1",
      "preview-card-tech-1",
    ]);
    await expect(preview.getByTestId("preview-thumb-tech-2")).toBeVisible();

    // The text-only lead is still there, just drawn second in its chapter.
    await expect(preview.getByTestId("preview-card-tech-1")).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("Image-lite renders and fetches no sample photo", async ({ page }) => {
    const errors = watchForErrors(page);
    const { imageRequests } = await mockSampleThumbnailCatalog(page);

    await gotoApp(page);
    await waitForBoardingCard(page);

    // Text only, persisted exactly as the ⚙/More options switch writes it.
    await seedPreference(page, "imageMode", "lite");
    // Leave the first page, so its own late thumbnails are not counted below.
    await page.goto("about:blank");
    const before = imageRequests();

    await gotoApp(page);
    await waitForBoardingCard(page);

    const preview = page.getByTestId("sample-preview");
    await expect(
      preview.locator('button[data-testid^="preview-card-"]')
    ).toHaveCount(3);
    // The cards are present, the pictures are not: zero <img> means zero fetch.
    await expect(preview.locator("img")).toHaveCount(0);
    await expect(preview.getByTestId("preview-thumb-tech-1")).toHaveCount(0);
    expect(imageRequests()).toBe(before);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("a folded peek fetches no thumbnail until expanded", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockSampleThumbnailCatalog(page);
    await openBoardingCard(page);

    await downloadForFlight(page);
    await openReadyPreflight(page);

    // A returning traveller opens the card with the peek already folded.
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForBoardingCard(page);

    const preview = page.getByTestId("sample-preview");
    await expect(preview).toHaveAttribute("data-collapsed", "true");
    await expect(preview).toContainText("Three real stories from your topics.");
    await expect(preview).not.toContainText("no download yet");
    await expect(
      preview.locator('button[data-testid^="preview-card-"]')
    ).toHaveCount(0);
    await expect(preview.locator("img")).toHaveCount(0);

    // Opening the peek paints the cards and their pictures.
    await preview.getByTestId("preview-toggle").click();
    await expect(preview.getByTestId("preview-thumb-tech-1")).toBeVisible();
    await expect(preview.getByTestId("preview-thumb-science-1")).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the live teaser respects Text only and offline state", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    const index = {
      ...CATALOG_INDEX,
      samples: (CATALOG_INDEX.samples ?? []).map((sample) =>
        sample.topicId === "science"
          ? { ...sample, heroImage: "./data/images/try-thumb.webp", cover: true }
          : sample
      ),
    };
    await page.route("**/data/index.json", (route) => route.fulfill({ json: index }));
    await page.route("**/data/images/try-thumb.webp", (route) =>
      route.fulfill({ status: 200, contentType: "image/png", body: pngBytes(144, 144) })
    );

    await gotoApp(page);
    await waitForBoardingCard(page);

    const teaser = page.getByTestId("try-one-story");
    await expect(teaser).toHaveAttribute("data-sample-id", "science-2");
    const photo = page.getByTestId("home-cover-photo");
    await expect(photo).toHaveAttribute("src", /try-thumb\.webp$/);
    await expect(photo).toBeVisible();

    // Airplane mode removes the cover photo and refuses the chapter read.
    await toggleSimulatedOffline(page);
    await expect(photo).toHaveCount(0);
    await teaser.click();
    await expect(page.getByTestId("preview-error")).toBeVisible();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    // Text only asks for no photo on a fresh load either.
    await seedPreference(page, "imageMode", "lite");
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForBoardingCard(page);
    await expect(teaser).toBeVisible();
    await expect(photo).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("a failed thumbnail collapses to the clean text card", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockSampleThumbnailCatalog(page, { brokenIds: ["tech-1"] });
    await openBoardingCard(page);

    const preview = page.getByTestId("sample-preview");
    const card = preview.getByTestId("preview-card-tech-1");
    await expect(card).toBeVisible();

    // The failed <img> is removed: no broken icon, no empty grey box.
    await expect(card.locator("img")).toHaveCount(0);
    await expect(card).toContainText("Ars Technica · 14 min read");
    await expect(card).toContainText("tech story 1");
    await expect(card).toContainText("Preview");

    // A neighbouring illustrated card is unaffected by the failure.
    await expect(preview.getByTestId("preview-thumb-science-1")).toBeVisible();

    await expectNoHorizontalOverflow(page);
    // The 404 is injected on purpose; the app itself must still be quiet.
    expectNoErrors(errors, { allowConsole: [/404/] });
  });
});

test.describe("boarding card cache", () => {
  test("returning from Read never flashes the catalog loader", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await openBoardingCard(page);

    // Pack and land in the edition, which unmounts the boarding card.
    await downloadForFlight(page);
    await expect(page.getByTestId("cover-story")).toBeVisible();

    // Watch every DOM mutation from here: the remount must never paint the
    // loader ("Reading the catalog…" / "Loading topics…") it painted cold.
    await page.evaluate(() => {
      const scope = window as unknown as { __catalogFlash?: string[] };
      scope.__catalogFlash = [];
      const record = () => {
        if (document.querySelector('[data-testid="catalog-summary"]')) {
          scope.__catalogFlash!.push("catalog-summary");
        }
        if (document.body.textContent?.includes("Loading topics…")) {
          scope.__catalogFlash!.push("loading-topics");
        }
      };
      new MutationObserver(record).observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    });

    await primaryNav(page).getByRole("button", { name: "Preflight" }).click();
    await expect(page.getByTestId("boarding-card")).toBeVisible();
    // The card repaints from its session snapshot: ready, packed and filled in.
    await expect(page.getByTestId("topic-pill-tech")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect(page.getByTestId("packed-summary")).toContainText("Ready offline");
    await expect(page.getByTestId("catalog-summary")).toHaveCount(0);

    const flashes = await page.evaluate(
      () => (window as unknown as { __catalogFlash?: string[] }).__catalogFlash ?? []
    );
    expect(flashes).toEqual([]);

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

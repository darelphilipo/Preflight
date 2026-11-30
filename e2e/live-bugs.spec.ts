import { expect, test } from "@playwright/test";
import {
  CATALOG_INDEX,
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
import { cleanArticleHtml, stripBoilerplateText, stripTags } from "../scripts/feed-cleanup.mjs";

/**
 * P0 — live UI bug regression pack.
 *
 * Five defects were observed in the deployed app:
 *  1. a false "Airplane mode" flash before the first catalog response, which
 *     also disabled Pack and bumped the Saved tab's OFFLINE counter;
 *  2. a second (light grey) page scrollbar behind the open reader;
 *  3. the "No story…" empty state flashing beside "Searching this device…";
 *  4. scraper boilerplate ("Skip to main content"), duplicated lead paragraphs
 *     and frozen interactive embeds leaking into cards and stories;
 *  5. stale chapter pill counts under Hide read and "1 STORIES" in Saved.
 *
 * The service worker is blocked so `page.route` can serve the catalog itself.
 */

test.use({ serviceWorkers: "block" });

test.describe("live UI bug fixes", () => {
  test("does not flash airplane mode before the first catalog response", async ({ page }) => {
    const errors = watchForErrors(page);

    // Reproduce the live condition: the browser reports offline until the first
    // request completes (VPN / proxy / mobile WebView).
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
    });

    await mockCatalog(page);

    // Hold the catalog response open so the pre-load window is observable.
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/data/index.json", async (route) => {
      await gate;
      await route.fulfill({ json: CATALOG_INDEX });
    });

    await gotoApp(page);
    await expect(page.getByTestId("catalog-summary")).toContainText("Reading the catalog");

    // While the probe is pending there must be no banner and no offline hint.
    // (Pack is legitimately disabled until the topic list arrives.)
    await expect(page.getByTestId("offline-banner")).toHaveCount(0);
    await expect(page.getByTestId("offline-pack-hint")).toHaveCount(0);

    release();
    await waitForBoardingCard(page);

    // A live catalog response settles the probe: still no banner, and Pack opens.
    await expect(page.getByTestId("offline-banner")).toHaveCount(0);
    await expect(page.getByTestId("offline-pack-hint")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Pack for flight" })).toBeEnabled();

    // The launch event was never stamped offline, so Saved's counter stays at 0.
    const opened = await waitForAnalyticsEvent(page, "app_opened");
    expect(opened.isOffline).toBe(false);

    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await expect(page.getByTestId("stats-offline")).toHaveText("0");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("locks the page scroll behind the reader so only one scrollbar shows", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();

    // The document behind the overlay must not scroll while the reader is open.
    await expect
      .poll(async () => page.evaluate(() => getComputedStyle(document.body).overflow))
      .toBe("hidden");

    // The reader's own column still scrolls normally.
    const readerScrolled = await page.getByTestId("reader-scroll").evaluate((element) => {
      element.scrollTop = 240;
      return element.scrollTop;
    });
    expect(readerScrolled).toBeGreaterThan(0);

    // Reset to the top so the auto-hiding bar stays on screen.
    await page.getByTestId("reader-scroll").evaluate((element) => {
      element.scrollTop = 0;
      element.dispatchEvent(new Event("scroll"));
    });
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    // Closing restores the page exactly as it was.
    await expect
      .poll(async () => page.evaluate(() => getComputedStyle(document.body).overflow))
      .not.toBe("hidden");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("never shows the empty-search line while a search is in flight", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    await page.getByTestId("search-toggle").click();

    // Watch every DOM mutation: the regression was a same-commit flash of
    // "No story…" beside "Searching this device…", too fast to poll for.
    await page.evaluate(() => {
      const state = { violations: 0 };
      const check = () => {
        const empty = document.querySelector('[data-testid="story-list-empty"]');
        const count = document.querySelector('[data-testid="search-count"]');
        if (empty && count && (count.textContent ?? "").includes("Searching this device")) {
          state.violations += 1;
        }
      };

      const observer = new MutationObserver(check);
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });

      const seam = window as unknown as {
        __preflightSearchObserver?: MutationObserver;
        __preflightSearchState?: { violations: number };
      };
      seam.__preflightSearchObserver = observer;
      seam.__preflightSearchState = state;
    });

    await page.getByTestId("search-input").fill("chemistry from the tech desk");
    await expect(page.getByTestId("search-count")).toContainText("1 story found");
    await expect(page.getByTestId("story-list-empty")).toHaveCount(0);

    const violations = await page.evaluate(() => {
      const seam = window as unknown as {
        __preflightSearchObserver?: MutationObserver;
        __preflightSearchState?: { violations: number };
      };
      seam.__preflightSearchObserver?.disconnect();
      return seam.__preflightSearchState?.violations ?? -1;
    });
    expect(violations).toBe(0);

    // A query with no hits still shows the empty state once the search settles.
    await page.getByTestId("search-input").fill("zeppelin");
    await expect(page.getByTestId("story-list-empty")).toContainText("zeppelin");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("chapter counts follow Hide read and Saved pluralizes a single story", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    // One reading moment, so Saved has exactly one story to pluralize.
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("reader-title")).toHaveText("tech story 1");
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    // Before hiding anything the pills describe the whole edition.
    await expect(page.getByTestId("chapter-tech").locator("span")).toHaveText("2");
    await expect(page.getByTestId("chapter-science").locator("span")).toHaveText("1");

    // Finish the only Science story, then hide read stories.
    await page.getByTestId("mark-read-science-1").click();
    await page.getByTestId("hide-read").click();

    await expect(page.getByTestId("chapter-science").locator("span")).toHaveText("0");
    await expect(page.getByTestId("chapter-tech").locator("span")).toHaveText("2");
    await expect(page.getByTestId("chapter-all").locator("span")).toHaveText("2");

    // Saved must say "1 STORY", not "1 STORIES".
    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await expect(page.getByTestId("stats-stories")).toHaveText("1");
    const storyTile = page.getByTestId("stats-stories").locator("..");
    await expect(storyTile.getByText("Story", { exact: true })).toBeVisible();
    await expect(storyTile.getByText("Stories", { exact: true })).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

test.describe("feed scraper clean-up", () => {
  test("strips boilerplate, duplicated leads and frozen interactive widgets", () => {
    const dek = "A new era for orbital testing.";
    const html = [
      `<a href="#main">Skip to main content</a>`,
      `<p>${dek}</p>`,
      `<div class="orbit-widget">ORBITS TESTED 0 · HITS 0</div>`,
      `<p>The first real paragraph, long enough to be the story's opening line.</p>`,
      `<p>A closing paragraph.</p>`,
    ].join("");

    const cleaned = cleanArticleHtml(html, "https://example.com/story", dek);
    const text = stripBoilerplateText(stripTags(cleaned));

    expect(text).not.toContain("Skip to main");
    expect(text).not.toContain("ORBITS TESTED");
    expect(text).not.toContain(dek);
    expect(text).toContain("The first real paragraph");
    expect(text).toContain("A closing paragraph.");

    // Boilerplate is stripped even when it leads a plain-text preview.
    expect(stripBoilerplateText("Skip to main content… Real reporting starts here.")).toBe(
      "Real reporting starts here."
    );
  });
});

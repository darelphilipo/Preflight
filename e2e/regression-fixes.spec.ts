import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { stripExcerptChrome } from "../scripts/feed-cleanup.mjs";
import { ENABLE_PUZZLES } from "../src/lib/features";
import {
  expandMoreOptions,
  mockCatalog,
  mockDuplicateCatalog,
  packAndOpenMagazine,
  waitForBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  readTable,
  watchForErrors,
} from "./support/harness";

/**
 * Issue #19 — the live UI/UX regression pass.
 *
 * Seven defects were observed on the deployed app; this spec proves each fix on
 * both the `mobile` (390x844) and `desktop` (1280x800) projects:
 *
 *  1. a search result's **Mark read** only underlined the title instead of
 *     flipping to **Read** like the edition card;
 *  2. a shared `#article/<id>` link bounced to Pre-Flight instead of opening the
 *     cached story;
 *  3. **Open Edition →** reopened the magazine at the last scroll offset;
 *  4. the packed summary promised one more story than the edition could show
 *     (a wire story published by two chapters);
 *  5. raw Markdown / WordPress / split drop-cap chrome reached card excerpts;
 *  6. the Queens board painted regions but no cell gridlines, and its hint
 *     always claimed "6 x 6";
 *  7. **Clear cached edition** sat too close to the fixed bottom navigation.
 *
 * The service worker is blocked so `page.route` can serve the catalog itself.
 */

test.use({ serviceWorkers: "block" });

const ROOT = path.resolve(process.cwd());

/** Scroll the whole page and read the resulting offset. */
async function scrollToBottom(page: Page): Promise<number> {
  return page.evaluate(() => {
    window.scrollTo(0, document.body.scrollHeight);
    return window.scrollY;
  });
}

async function readScrollY(page: Page): Promise<number> {
  return page.evaluate(() => window.scrollY);
}

/** A cold navigation to a shared story link, as if the address were pasted. */
async function bootOnArticleHash(page: Page, articleId: string): Promise<void> {
  await page.evaluate((id) => {
    window.location.hash = `#article/${id}`;
  }, articleId);
  await page.reload({ waitUntil: "domcontentloaded" });
}

test.describe("live regression fixes", () => {
  test("keeps a search result's Mark read in sync with the edition", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    // Search matches the tech-1 excerpt ("battery chemistry").
    await page.getByTestId("search-toggle").click();
    await page.getByTestId("search-input").fill("battery");

    const resultToggle = page.getByTestId("story-tech-1").getByTestId("mark-read-tech-1");
    await expect(resultToggle).toHaveText("Mark read");

    await resultToggle.click();
    // The fix: the search snapshot is patched too, so the pill flips in place.
    await expect(resultToggle).toHaveText("Read");
    await expect(resultToggle).toHaveAttribute("aria-pressed", "true");

    // …and the edition card agrees once search closes.
    await page.getByRole("button", { name: "Close search" }).click();
    await expect(page.getByTestId("mark-read-tech-1")).toHaveText("Read");

    expectNoErrors(errors);
  });

  test("opens a shared #article/<id> link after IndexedDB hydration", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    await bootOnArticleHash(page, "science-1");

    await expect(page.getByTestId("reader-title")).toHaveText("science story 1", {
      timeout: 20_000,
    });
    await expect(page.getByTestId("article-reader")).toHaveAttribute(
      "aria-label",
      "Reading science story 1"
    );
    await expect(page.getByTestId("reader-body")).toContainText("word word");
    expect(page.url()).toContain("#article/science-1");

    expectNoErrors(errors);
  });

  test("leaves the cover in place when a deep link points at no cached story", async ({
    page,
  }) => {
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    await bootOnArticleHash(page, "not-on-this-device");

    // The edition is the honest answer: no error page, no empty dialog.
    await expect(page.getByTestId("edition-summary")).toContainText("3 stories");
    await expect(page.getByTestId("reader-title")).toHaveCount(0);
    expect(page.url()).toContain("#edition");
  });

  test("starts the edition at the cover after Open Edition", async ({ page }) => {
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    await page.getByRole("button", { name: "Pack for flight" }).click();
    await expect(page.getByTestId("open-edition")).toBeVisible({ timeout: 20_000 });
    await page.getByTestId("open-edition").click();
    await expect(page.getByTestId("edition-summary")).toBeVisible();

    // Read down the magazine, then leave it for the boarding card.
    expect(await scrollToBottom(page)).toBeGreaterThan(0);
    await primaryNav(page).getByRole("button", { name: "Pre-Flight" }).click();
    await expect(page.getByTestId("open-edition")).toBeVisible();

    await page.getByTestId("open-edition").click();
    await expect(page.getByTestId("edition-summary")).toBeVisible();
    await expect.poll(() => readScrollY(page)).toBe(0);
  });

  test("counts a story published by two chapters exactly once", async ({ page }) => {
    await mockDuplicateCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    await page.getByRole("button", { name: "Pack for flight" }).click();

    const ready = page.getByTestId("flight-ready");
    await expect(ready).toContainText("Flight ready", { timeout: 20_000 });
    // tech-1 appears in both `tech` and `science`; it must not be counted twice.
    await expect(ready).toContainText("3 stories");

    await page.getByTestId("open-edition").click();
    await expect(page.getByTestId("edition-summary")).toContainText("3 stories");

    const rows = (await readTable<{ id: string }>(page, "articles")) ?? [];
    const ids = rows.map((row) => row.id);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("cleans publisher chrome out of excerpts", async () => {
    // Raw Markdown is chrome, not story copy.
    expect(stripExcerptChrome("**Big** news and a [full report](https://example.com/x)")).toBe(
      "Big news and a full report"
    );
    // WordPress footers never become a standfirst.
    expect(
      stripExcerptChrome("A quiet read about tides. The post A quiet read appeared first on Aeon.")
    ).toBe("A quiet read about tides");
    // "Continue reading" / "Read more" suffixes.
    expect(stripExcerptChrome("A study of deep ocean mapping … Continue reading")).toBe(
      "A study of deep ocean mapping"
    );
    // A drop cap split into its own token is re-joined.
    expect(stripExcerptChrome("A s a student she mapped the coast.")).toBe(
      "As a student she mapped the coast."
    );
    // An ordinary sentence that starts with two letters is left alone.
    expect(stripExcerptChrome("I am not a drop cap.")).toBe("I am not a drop cap.");

    // The builder really routes the feed subtitle through the helper.
    const builder = readFileSync(path.join(ROOT, "scripts/build-feeds.mjs"), "utf8");
    expect(builder).toContain("stripExcerptChrome(");
    expect(builder).toMatch(/stripExcerptChrome\(\s*stripBoilerplateText\(\s*decodeEntities/);
  });

  test("draws inner Queens gridlines on both board sizes", async ({ page }) => {
    test.skip(!ENABLE_PUZZLES, "Puzzles are feature-flagged off (T14-0).");
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    await expect(page.getByTestId("puzzle-section")).toBeVisible();
    await page.getByTestId("open-queens").click();
    await expect(page.getByTestId("queens-board")).toBeVisible();
    await expect(page.getByTestId("queens-size-hint")).toContainText("6 × 6");

    const cells = page.locator('[data-testid^="queens-cell-"]');
    await expect(cells).toHaveCount(36);
    await expect(page.locator('[data-testid^="queens-cell-"][data-gridline="true"]')).toHaveCount(
      36
    );

    // Every cell carries a visible inset line, not a fully transparent shadow.
    const shadows = await cells.evaluateAll((nodes) =>
      nodes.map((node) => getComputedStyle(node).boxShadow)
    );
    for (const shadow of shadows) {
      expect(shadow).toContain("inset");
      expect(shadow).not.toContain("rgba(0, 0, 0, 0)");
    }

    await page.getByTestId("queens-size-7").click();
    await expect(page.getByTestId("queens-board")).toHaveAttribute("data-size", "7");
    await expect(cells).toHaveCount(49);
    await expect(page.locator('[data-testid^="queens-cell-"][data-gridline="true"]')).toHaveCount(
      49
    );
    await expect(page.getByTestId("queens-size-hint")).toContainText("7 × 7");
    await expect(page.getByTestId("queens-size-hint")).not.toContainText("calm one");

    await expectNoHorizontalOverflow(page);
  });

  test("keeps Clear cached edition clear of the bottom navigation", async ({ page }) => {
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    await page.getByRole("button", { name: "Pack for flight" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("Flight ready", {
      timeout: 20_000,
    });

    // The progress card has collapsed by now; the clearance is structural.
    // T15a-b: the meter and its clear control live behind the disclosure, so
    // open it and prove the whole expanded region clears the fixed bottom nav.
    await expandMoreOptions(page);
    await scrollToBottom(page);

    const gap = await page.evaluate(() => {
      const region = document.querySelector('[data-testid="more-options-region"]');
      const nav = document.querySelector('nav[aria-label="Primary"]');
      if (!region || !nav) return null;
      return {
        clearance: nav.getBoundingClientRect().top - region.getBoundingClientRect().bottom,
        height: region.getBoundingClientRect().height,
      };
    });

    expect(gap).not.toBeNull();
    expect(gap!.height).toBeGreaterThan(0);
    expect(gap!.clearance).toBeGreaterThanOrEqual(16);
  });
});

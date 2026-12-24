import { expect, test } from "@playwright/test";
import {
  downloadForFlight,
  mockCatalog,
  mockInterludeCatalog,
  openReadyPreflight,
  packAndOpenMagazine,
  waitForBoardingCard,
  waitForInterludeBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  watchForErrors,
} from "./support/harness";
import { cleanArticleHtml, stripTags } from "../scripts/feed-cleanup.mjs";

/**
 * Issue fix — the four visual/UX bugs from the five-device screenshot review.
 *
 *  1. The feed cleaner drops a leading headline that repeats the story title,
 *     plus BBC's `Image source, …` / `Image caption,` chrome.
 *  2. The `LENGTH` strip and `Hide read` toggle step aside on the Photos chapter.
 *  3. Leaving Photos (Browser Back or the All stories pill) restores the exact
 *     `All stories` scroll offset, so the traveller lands on the interlude again.
 *  4. A packed `#preflight` shows one `Ready offline` summary, not three.
 *
 * Both `mobile` (390x844) and `desktop` (1280x800) run every case.
 */

// `page.route` cannot intercept service-worker requests, so packing specs run
// with the worker blocked; Cache Storage still works from the page context.
test.use({ serviceWorkers: "block" });

test.describe("reader & photos UX fixes", () => {
  test("drops a repeated leading headline and BBC image chrome", () => {
    const title = "Alaska's coast is changing";
    const html = [
      `<h1>Alaska&#039;s coast is changing</h1>`,
      `<p>First real paragraph, long enough to be the opening line.</p>`,
      `<figure><img src="x.jpg"><figcaption>Image caption, A glacier at dawn.</figcaption></figure>`,
      `<p>Image source, Getty Images</p>`,
      `<h2>Alaska's coast is changing</h2>`,
      `<p>Closing paragraph.</p>`,
    ].join("");

    const cleaned = cleanArticleHtml(html, "https://bbc.example/story", "", title);
    const text = stripTags(cleaned);

    // The leading duplicate is gone; a later, non-leading heading may stay.
    expect(cleaned).not.toMatch(/^<h1/i);
    expect(text.match(/Alaska's coast is changing/g) ?? []).toHaveLength(1);

    // The caption keeps its words but loses the BBC label; the credit line goes.
    expect(text).toContain("A glacier at dawn.");
    expect(text).not.toContain("Image caption");
    expect(text).not.toContain("Image source");
    expect(text).not.toContain("Getty Images");
  });

  test("hides length filters on Photos and restores them on All stories", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockInterludeCatalog(page);
    await gotoApp(page);
    await waitForInterludeBoardingCard(page);
    await packAndOpenMagazine(page);

    // The story page owns both controls.
    await expect(page.getByTestId("length-filter")).toBeVisible();
    await expect(page.getByTestId("hide-read")).toBeVisible();

    await page.getByTestId("chapter-photos").click();
    await expect(page.getByTestId("photos-chapter")).toBeVisible();

    // Pictures have no reading length and no read state.
    await expect(page.getByTestId("length-filter")).toHaveCount(0);
    await expect(page.getByTestId("hide-read")).toHaveCount(0);

    await page.getByTestId("chapter-all").click();
    await expect(page.getByTestId("story-list")).toBeVisible();
    await expect(page.getByTestId("length-filter")).toBeVisible();
    await expect(page.getByTestId("hide-read")).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("Back from Photos restores the All stories scroll position", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockInterludeCatalog(page);
    await gotoApp(page);
    await waitForInterludeBoardingCard(page);
    await packAndOpenMagazine(page);

    // Walk down to the first visual interlude and remember where it sits.
    const interlude = page.getByTestId("story-interlude").first();
    await interlude.scrollIntoViewIfNeeded();
    await expect(interlude).toBeInViewport();
    const before = await page.evaluate(() => window.scrollY);
    expect(before).toBeGreaterThan(0);

    await interlude.getByTestId("interlude-show-all").click();
    await expect(page.getByTestId("photos-chapter")).toBeVisible();
    await expect(page).toHaveURL(/#read\/photos$/);

    // Entering the wall starts at the top.
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);

    // Browser Back returns to All stories at the interlude, not the bottom.
    await page.goBack();
    await expect(page.getByTestId("photos-chapter")).toHaveCount(0);
    await expect(page.getByTestId("story-list")).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => window.scrollY))
      .toBeGreaterThan(before - 40);

    const after = await page.evaluate(() => window.scrollY);
    expect(Math.abs(after - before)).toBeLessThanOrEqual(40);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("shows one concise Ready offline summary after packing", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    await downloadForFlight(page);
    await openReadyPreflight(page);

    const summary = page.getByTestId("packed-summary");
    await expect(summary).toContainText("Ready offline");
    await expect(summary).toContainText("4 stories");
    await expect(summary).toContainText("offline");
    await expect(page.getByTestId("open-edition")).toBeVisible();

    // Exactly one status line: the old "Edition saved — N stories…" copy and
    // the redundant bordered box below the button are gone.
    await expect(page.getByTestId("pack-status")).toHaveCount(0);
    await expect(page.getByText(/Edition saved —/)).toHaveCount(0);
    await expect(page.locator('[data-testid="flight-ready"].rounded-2xl')).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

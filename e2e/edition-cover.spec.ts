import { expect, test } from "@playwright/test";
import {
  expandMoreOptions,
  mockCatalog,
  mockCoverPhotoCatalog,
  packAndOpenMagazine,
  toggleSimulatedOffline,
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

/**
 * T4 — Mode 2 magazine cover, chapters, read dimming and instant offline search.
 *
 * Every assertion here runs twice: on the `mobile` project (390x844) and on
 * `desktop` (1280x800). The service worker is blocked so `page.route` can serve
 * the catalog, while Cache Storage and IndexedDB still behave for real.
 *
 * T21b packs the fixture's whole four-story catalog (`tech story 1`,
 * `science story 1`, `tech story 2`, `science story 2`), so the cover is
 * `tech story 1` and the story list starts with three cards.
 *
 * Issue — the cover is the newest story that carries a packer-verified
 * `heroImage`, not simply the newest story, so a text-only headline never
 * leaves the front page as a flat block while a photo waits one card down.
 */

test.use({ serviceWorkers: "block" });

async function openPackedEdition(page: import("@playwright/test").Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
}

test.describe("edition cover", () => {
  test("renders the cover story, time left, chapters and story cards", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    // Masthead: remaining reading time comes from the unread story minutes.
    await expect(page.getByTestId("edition-time-left")).toContainText("56m");
    await expect(page.getByTestId("edition-summary")).toContainText("4 stories");
    await expect(page.getByTestId("edition-summary")).toContainText("2 topics");

    // The newest story is the front page, with its source and reading time.
    const cover = page.getByTestId("cover-story");
    await expect(cover.getByTestId("cover-title")).toHaveText("tech story 1");
    await expect(cover).toContainText("Ars Technica");
    await expect(cover).toContainText("14 min read");
    await expect(cover.getByTestId("cover-image")).toBeVisible();

    // Chapters expose the whole edition, newest story included.
    await expect(page.getByTestId("chapter-all")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("chapter-tech")).toContainText("2");
    await expect(page.getByTestId("chapter-science")).toContainText("2");

    // The cover story is not duplicated in the list.
    const list = page.getByTestId("story-list").locator("li");
    await expect(list).toHaveCount(3);
    await expect(page.getByTestId("story-science-1")).toBeVisible();
    await expect(page.getByTestId("story-tech-2")).toBeVisible();
    await expect(page.getByTestId("story-tech-1")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  /**
   * Issue fix — a bright hero photo used to wash out the COVER STORY pill and
   * headline at the top of the card. The scrim now runs 85% → 45% → 15% black,
   * so every line keeps its contrast on both viewports.
   */
  test("keeps a strong scrim over the cover photo", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    const scrim = page.getByTestId("cover-scrim");
    await expect(scrim).toHaveCount(1);

    const gradient = await scrim.evaluate((element) => getComputedStyle(element).backgroundImage);
    expect(gradient).toContain("linear-gradient");
    // Chromium serializes Tailwind's alpha stops as either rgba(0, 0, 0, 0.85)
    // or color-mix(... 85% ...), so both shapes are accepted.
    expect(gradient).toMatch(/0\.85\b|85%/);
    expect(gradient).toMatch(/0\.45\b|45%/);
    expect(gradient).toMatch(/0\.15\b|15%/);
    // The old 10% top stop is what let a bright sky win.
    expect(gradient).not.toMatch(/0\.1\b|10%/);

    // The cover title and pill really sit inside the scrimmed area.
    const cover = page.getByTestId("cover-story");
    await expect(cover.getByTestId("cover-title")).toBeVisible();
    await expect(cover).toContainText("Cover story");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("leads with the newest story that really has a photo", async ({ page }) => {
    const errors = watchForErrors(page);

    // `tech-1` is still the newest story, but this pack has no picture for it.
    await mockCoverPhotoCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    // `science-1` (3h older) is the newest story with a verified heroImage.
    const cover = page.getByTestId("cover-story");
    await expect(cover.getByTestId("cover-title")).toHaveText("science story 1");
    await expect(cover).toContainText("Quanta");
    await expect(cover.getByTestId("cover-image")).toBeVisible();
    await expect(cover.getByTestId("cover-image")).toHaveAttribute(
      "src",
      /\/data\/images\/science-1\.webp$/
    );

    // The displaced headline is now the first card, and the cover never repeats.
    const list = page.getByTestId("story-list").locator("li");
    await expect(list).toHaveCount(3);
    await expect(page.getByTestId("story-tech-1")).toBeVisible();
    await expect(page.getByTestId("story-science-1")).toHaveCount(0);

    // Every story appears exactly once across the cover and the list.
    const titles = await page
      .locator('[data-testid="cover-story"], [data-testid="story-list"]')
      .locator("h2, h3")
      .allInnerTexts();
    expect(new Set(titles).size).toBe(titles.length);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("a text-only pack still falls back to the newest story as the cover", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // T15a-b: Image-lite lives behind the technical disclosure.
    await expandMoreOptions(page);
    await page.getByRole("switch", { name: "Text only" }).click();
    await packAndOpenMagazine(page);

    // No story has a verified photo, so being newest wins again…
    const cover = page.getByTestId("cover-story");
    await expect(cover.getByTestId("cover-title")).toHaveText("tech story 1");
    await expect(cover).toContainText("Ars Technica");

    // …and the typographic cover claims no picture it never packed.
    await expect(cover.getByTestId("cover-image")).toHaveCount(0);
    await expect(page.getByTestId("story-list").locator("li")).toHaveCount(3);
    await expect(page.getByTestId("story-tech-1")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("filters by chapter, dims finished stories and shrinks with Hide read", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    // Chapter filtering narrows the list to one topic.
    await page.getByTestId("chapter-science").click();
    await expect(page.getByTestId("chapter-science")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("story-list").locator("li")).toHaveCount(2);
    await expect(page.getByTestId("story-science-1")).toBeVisible();
    await expect(page.getByTestId("story-tech-2")).toHaveCount(0);

    const selected = await waitForAnalyticsEvent(page, "chapter_selected");
    expect(selected.props).toMatchObject({ topicId: "science" });

    await page.getByTestId("chapter-all").click();
    await expect(page.getByTestId("story-list").locator("li")).toHaveCount(3);

    // Finishing a story dims it and takes its minutes off the clock.
    await page.getByTestId("mark-read-science-1").click();
    await expect(page.getByTestId("story-science-1")).toHaveAttribute("data-read", "true");
    await expect(page.getByTestId("mark-read-science-1")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("edition-time-left")).toContainText("42m");
    await expect(page.getByTestId("edition-summary")).toContainText("1 read");

    const marked = await waitForAnalyticsEvent(page, "story_marked_read");
    expect(marked.props).toMatchObject({
      read: true,
      topicId: "science",
      sourceId: "quanta",
    });

    // Hide read actually removes it from the edition.
    await page.getByTestId("hide-read").click();
    await expect(page.getByTestId("hide-read")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("story-science-1")).toHaveCount(0);
    await expect(page.getByTestId("story-list").locator("li")).toHaveCount(2);

    const hidden = await waitForAnalyticsEvent(page, "hide_read_toggled");
    expect(hidden.props).toMatchObject({ hidden: true });

    // The choice is a preference, not ephemeral React state.
    await page.reload({ waitUntil: "domcontentloaded" });
    await primaryNav(page).getByRole("button", { name: "Edition" }).click();
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(page.getByTestId("hide-read")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("story-science-1")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("searches the packed edition instantly with the radios off", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // Pack on Wi-Fi first: packing is deliberately blocked while offline.
    await page.getByRole("button", { name: "Pack for flight" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline", {
      timeout: 20_000,
    });

    // Simulated airplane mode: no network is touched, but the app is offline.
    // T18b-c: the simulator now lives in the ⚙ sheet's Diagnostics section.
    await toggleSimulatedOffline(page);
    await expect(page.getByTestId("offline-banner")).toBeVisible();

    await page.getByTestId("open-edition").click();
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(page.getByTestId("offline-banner")).toBeVisible();

    await page.getByTestId("search-toggle").click();
    await expect(page.getByTestId("search-input")).toBeFocused();

    // A word that appears in both long-read excerpts (tech-2, science-2).
    await page.getByTestId("search-input").fill("ocean");
    await expect(page.getByTestId("search-count")).toContainText("2 stories found");
    await expect(page.getByTestId("story-list").locator("li")).toHaveCount(2);
    await expect(page.getByTestId("story-tech-2")).toBeVisible();
    await expect(page.getByTestId("story-science-1")).toHaveCount(0);

    const searched = await waitForAnalyticsEvent(page, "offline_search");
    expect(searched.props).toEqual({ queryLength: 5, results: 2 });
    expect(searched.isOffline).toBe(true);
    // The query itself must never be reported.
    expect(JSON.stringify(searched.props)).not.toContain("ocean");

    // Sources are searchable too.
    await page.getByTestId("search-input").fill("quanta");
    await expect(page.getByTestId("search-count")).toContainText("2 stories found");
    await expect(page.getByTestId("story-science-1")).toBeVisible();

    // A miss is honest rather than an empty list with no explanation.
    await page.getByTestId("search-input").fill("zeppelin");
    await expect(page.getByTestId("story-list-empty")).toContainText("zeppelin");

    // Closing search restores the full edition.
    await page.getByRole("button", { name: "Close search" }).click();
    await expect(page.getByTestId("story-list").locator("li")).toHaveCount(3);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("keeps the edition scroll position across a tab switch", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    const saved = await page.evaluate(() => {
      window.scrollTo(0, document.body.scrollHeight);
      return window.scrollY;
    });
    expect(saved).toBeGreaterThan(0);

    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    await primaryNav(page).getByRole("button", { name: "Edition" }).click();
    await expect(page.getByTestId("cover-story")).toBeVisible();

    await expect
      .poll(async () => page.evaluate(() => window.scrollY))
      .toBeGreaterThanOrEqual(saved - 1);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

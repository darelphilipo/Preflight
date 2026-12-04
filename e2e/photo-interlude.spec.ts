import { expect, test } from "@playwright/test";
import {
  INTERLUDE_GALLERY_ENTRIES,
  mockInterludeCatalog,
  mockLongInterludeCatalog,
  packAndOpenMagazine,
  waitForInterludeBoardingCard,
  waitForLongInterludeBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  readTable,
  waitForAnalyticsEvent,
  watchForErrors,
  type AnalyticsEventRow,
} from "./support/harness";

/**
 * T19-p2 — visual interludes inside the story list.
 *
 * A long edition should not read as an unbroken column of headlines, so every
 * sixth card on the calm, unfiltered **All stories** page gives way to a pair of
 * packed photographs. This spec proves:
 *
 *  - two interludes appear in a 14-story edition (after cards 6 and 12), each
 *    carrying a different pair from the same gallery,
 *  - tapping a picture opens the *real* full-screen viewer at that photo's exact
 *    index, and the arrows keep walking the whole gallery,
 *  - `All N photos →` hands the traveller to the `Photos` chapter,
 *  - topic, length and search filters make every interlude disappear, and
 *  - the receipt is counts-only (no title, artist or Commons URL).
 *
 * Runs on BOTH viewports: `mobile` (390x844) and `desktop` (1280x800).
 */

// `page.route` cannot intercept service-worker requests, so packing specs run
// with the worker blocked; Cache Storage still works from the page context.
test.use({ serviceWorkers: "block" });

const PHOTOS = INTERLUDE_GALLERY_ENTRIES;

test.describe("Visual interludes", () => {
  test("pairs photos after every sixth story and opens the real viewer", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockInterludeCatalog(page);
    await gotoApp(page);
    await waitForInterludeBoardingCard(page);
    await packAndOpenMagazine(page);

    // 14 stories = cover + 13 cards → interludes after card 6 and card 12.
    const items = page.locator('ol[data-testid="story-list"] > li');
    await expect(items).toHaveCount(15);
    await expect(page.locator('article[data-testid^="story-"]')).toHaveCount(13);
    await expect(page.getByTestId("story-interlude")).toHaveCount(2);

    // Interludes really sit *between* cards, not at the end of the list.
    await expect(items.nth(5).locator("article")).toHaveCount(1);
    await expect(items.nth(6)).toHaveAttribute("data-testid", "story-interlude");
    await expect(items.nth(7).locator("article")).toHaveCount(1);
    await expect(items.nth(13)).toHaveAttribute("data-testid", "story-interlude");

    const interludes = page.getByTestId("photo-interlude");
    await expect(interludes).toHaveCount(2);
    await expect(interludes.nth(0)).toHaveAttribute("data-interlude-start", "0");
    await expect(interludes.nth(1)).toHaveAttribute("data-interlude-start", "2");

    // Each interlude is a calm pair with a 2-line title + source, never a wall.
    for (const index of [0, 1]) {
      const interlude = interludes.nth(index);
      await expect(interlude.locator("button[data-testid^='interlude-photo-']")).toHaveCount(2);
      await expect(interlude.getByTestId("interlude-show-all")).toContainText("All 4 photos");
    }

    // The pairs advance through the gallery instead of repeating themselves.
    await expect(interludes.nth(0).getByTestId(`interlude-photo-${PHOTOS[0].id}`)).toBeVisible();
    await expect(interludes.nth(0).getByTestId(`interlude-photo-${PHOTOS[1].id}`)).toBeVisible();
    await expect(interludes.nth(1).getByTestId(`interlude-photo-${PHOTOS[2].id}`)).toBeVisible();
    await expect(interludes.nth(1).getByTestId(`interlude-photo-${PHOTOS[3].id}`)).toBeVisible();

    // Issue fix — both tiles share one uniform 4:3 crop, so a portrait and a
    // landscape picture read as one deliberate pause instead of ragged columns.
    const geometry = await page.evaluate(() => {
      const thumb = document.querySelector(
        '[data-testid="interlude-thumb-interlude-lighthouse"]'
      ) as HTMLImageElement;
      const box = thumb.getBoundingClientRect();
      const pair = thumb.closest('[data-testid="interlude-pair"]') as HTMLElement;
      const tiles = Array.from(pair.querySelectorAll("button")).map((tile) => {
        const image = tile.querySelector("img") as HTMLImageElement;
        const rect = image.getBoundingClientRect();
        return {
          width: rect.width,
          height: rect.height,
          fit: getComputedStyle(image).objectFit,
        };
      });
      return {
        width: box.width,
        height: box.height,
        tiles,
        viewport: window.innerWidth,
      };
    });
    expect(geometry.width).toBeGreaterThan(80);
    expect(geometry.width).toBeLessThan(geometry.viewport / 2);
    // The declared portrait dimensions no longer decide the frame: the crop does.
    expect(geometry.height).toBeCloseTo((geometry.width * 3) / 4, 0);
    expect(geometry.tiles).toHaveLength(2);
    expect(geometry.tiles[0].fit).toBe("cover");
    expect(geometry.tiles[1].fit).toBe("cover");
    expect(Math.abs(geometry.tiles[0].height - geometry.tiles[1].height)).toBeLessThanOrEqual(1);

    // Issue fix — a portrait and a landscape tile start on the same line, so the
    // pair reads as one pause instead of two ragged columns.
    const pair = interludes.nth(0).getByTestId("interlude-pair");
    expect(
      ["start", "flex-start", "flow-start"].includes(
        await pair.evaluate((element) => getComputedStyle(element).alignItems)
      )
    ).toBe(true);
    const tops = await pair.evaluate((element) =>
      Array.from(element.querySelectorAll("button")).map(
        (tile) => Math.round(tile.getBoundingClientRect().top)
      )
    );
    expect(tops).toHaveLength(2);
    expect(Math.abs(tops[0] - tops[1])).toBeLessThanOrEqual(1);

    // Tapping the second interlude's first picture opens the shared viewer at
    // that photo's exact absolute index (3 of 4), not at 1.
    await interludes.nth(1).getByTestId(`interlude-photo-${PHOTOS[2].id}`).click();
    await expect(page.getByTestId("gallery-viewer")).toBeVisible();
    await expect(page.getByTestId("gallery-position")).toHaveText("3 of 4");
    await expect(page.getByTestId("gallery-viewer-title")).toHaveText(PHOTOS[2].title);

    // The arrows walk the whole gallery, exactly like the back-page spread.
    await page.getByTestId("gallery-next").click();
    await expect(page.getByTestId("gallery-position")).toHaveText("4 of 4");
    await expect(page.getByTestId("gallery-viewer-title")).toHaveText(PHOTOS[3].title);

    // Escape closes it and focus comes home to the tile that opened it.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("gallery-viewer")).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(() => document.activeElement?.getAttribute("data-testid") ?? "")
      )
      .toBe(`interlude-photo-${PHOTOS[2].id}`);

    // Counts and a position only: no title, artist or Commons URL leaves the device.
    const opened = await waitForAnalyticsEvent(page, "photo_interlude_opened");
    expect(opened.props).toMatchObject({ photos: 4, index: 3, total: 4 });
    const rows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
    for (const row of rows.filter((entry) => entry.name === "photo_interlude_opened")) {
      const serialized = JSON.stringify(row.props ?? {});
      expect(serialized).not.toContain("window");
      expect(serialized).not.toContain("Lighthouse");
      expect(serialized).not.toContain("commons.wikimedia");
    }

    // `All N photos →` opens the Photos chapter (the same wall, at the top).
    await interludes.nth(0).getByTestId("interlude-show-all").click();
    await expect(page.getByTestId("photos-chapter")).toBeVisible();
    await expect(page.getByTestId("chapter-photos")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("photo-gallery")).toHaveAttribute("data-variant", "chapter");
    await expect(page.getByTestId("gallery-count")).toHaveText("4 photos");
    // The story list — and with it every interlude — is gone.
    await expect(page.getByTestId("story-interlude")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("stops inserting pauses once every unique picture has been shown", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockLongInterludeCatalog(page);
    await gotoApp(page);
    await waitForLongInterludeBoardingCard(page);
    await packAndOpenMagazine(page);

    // 30 stories = cover + 29 cards → four interlude slots (after cards 6, 12,
    // 18 and 24), but the gallery only holds four pictures = two unique pairs.
    await expect(page.locator('article[data-testid^="story-"]')).toHaveCount(29);
    await expect(page.getByTestId("story-interlude")).toHaveCount(2);
    await expect(page.locator('ol[data-testid="story-list"] > li')).toHaveCount(31);

    const items = page.locator('ol[data-testid="story-list"] > li');
    await expect(items.nth(6)).toHaveAttribute("data-testid", "story-interlude");
    await expect(items.nth(13)).toHaveAttribute("data-testid", "story-interlude");
    // The third possible slot (after card 18) is a plain story again: no loop.
    await expect(items.nth(20).locator("article")).toHaveCount(1);
    await expect(items.nth(27).locator("article")).toHaveCount(1);

    const interludes = page.getByTestId("photo-interlude");
    await expect(interludes.nth(0)).toHaveAttribute("data-interlude-start", "0");
    await expect(interludes.nth(1)).toHaveAttribute("data-interlude-start", "2");

    // Every packed picture is shown exactly once, in gallery order.
    const shown = await page
      .locator('[data-testid^="interlude-photo-"]')
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-testid")));
    expect(shown).toEqual(PHOTOS.map((photo) => `interlude-photo-${photo.id}`));
    expect(new Set(shown).size).toBe(shown.length);

    // The exhausted pool leaves no dangling "All N photos" hand-off: each pause
    // still points at the real four-photo chapter.
    for (const interlude of [interludes.nth(0), interludes.nth(1)]) {
      await expect(interlude.getByTestId("interlude-show-all")).toContainText("All 4 photos");
    }

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("disappears under a topic, a length bucket and a search", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockInterludeCatalog(page);
    await gotoApp(page);
    await waitForInterludeBoardingCard(page);
    await packAndOpenMagazine(page);

    await expect(page.getByTestId("story-interlude")).toHaveCount(2);

    // A topic chapter is a deliberate narrow view: no interludes.
    await page.getByTestId("chapter-tech").click();
    await expect(page.getByTestId("story-interlude")).toHaveCount(0);
    await expect(page.locator('article[data-testid^="story-"]')).toHaveCount(6);

    // Back on All stories they return, in the same places.
    await page.getByTestId("chapter-all").click();
    await expect(page.getByTestId("story-interlude")).toHaveCount(2);

    // A length bucket narrows the pool too — Deep 10m+ has no story at all.
    await page.getByTestId("length-deep").click();
    await expect(page.getByTestId("story-interlude")).toHaveCount(0);
    await expect(page.getByTestId("story-list-empty")).toBeVisible();

    await page.getByTestId("length-all").click();
    await expect(page.getByTestId("story-interlude")).toHaveCount(2);

    // Search is its own list: photography would only push results down.
    await page.getByTestId("search-toggle").click();
    await page.getByTestId("search-input").fill("ocean");
    await expect(page.getByTestId("search-count")).toContainText("stories found");
    await expect(page.getByTestId("story-interlude")).toHaveCount(0);
    await expect(page.getByTestId("story-list")).toBeVisible();

    await page.getByTestId("search-input").fill("");
    await page.getByLabel("Close search").click();
    await expect(page.getByTestId("story-interlude")).toHaveCount(2);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

import { expect, test, type Page } from "@playwright/test";
import {
  mockCatalog,
  mockCuriosityCatalog,
  mockVibeCatalog,
  packAndOpenMagazine,
  waitForBoardingCard,
  waitForCuriosityBoardingCard,
  waitForSixTopicBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  watchForErrors,
} from "./support/harness";
import {
  RAIL_SCROLL_TOLERANCE_PX,
  hasHiddenTrailingContent,
} from "../src/lib/scrollAffordance";

/**
 * T5d-b — discoverability affordances.
 *
 * Two quiet signals that say "this is tappable / there is more this way":
 *  1. the chapter rail fades its trailing edge only while chapters are hidden
 *     past it, and steps aside once the row is scrolled to the end;
 *  2. a saved story row carries a muted chevron so it reads as a door into the
 *     reader.
 *
 * Every test runs on BOTH viewports (`mobile` 390x844 and `desktop` 1280x800).
 * The service worker is blocked so `page.route` can serve the mocked catalogs,
 * while IndexedDB and Cache Storage stay real.
 */

test.use({ serviceWorkers: "block" });

type RailMetrics = { scrollLeft: number; scrollWidth: number; clientWidth: number };

async function railMetrics(page: Page): Promise<RailMetrics> {
  return page.getByTestId("chapter-rail").evaluate((el) => ({
    scrollLeft: el.scrollLeft,
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
  }));
}

async function scrollRailTo(page: Page, where: "start" | "end"): Promise<void> {
  await page.getByTestId("chapter-rail").evaluate((el, edge) => {
    el.scrollLeft = edge === "end" ? el.scrollWidth : 0;
    el.dispatchEvent(new Event("scroll"));
  }, where);
}

test.describe("trailing scroll hint", () => {
  test("the pure rule only asks for a fade when content is really hidden", () => {
    // A rail that fits entirely never asks for help.
    expect(
      hasHiddenTrailingContent({ scrollLeft: 0, scrollWidth: 320, clientWidth: 320 })
    ).toBe(false);

    // A real overflow at the start: the trailing edge hides chapters.
    expect(
      hasHiddenTrailingContent({ scrollLeft: 0, scrollWidth: 900, clientWidth: 350 })
    ).toBe(true);

    // Halfway through there is still something to the right.
    expect(
      hasHiddenTrailingContent({ scrollLeft: 300, scrollWidth: 900, clientWidth: 350 })
    ).toBe(true);

    // Scrolled to the very end (within sub-pixel slack): nothing left to promise.
    expect(
      hasHiddenTrailingContent({ scrollLeft: 550, scrollWidth: 900, clientWidth: 350 })
    ).toBe(false);
    expect(
      hasHiddenTrailingContent({
        scrollLeft: 550 - RAIL_SCROLL_TOLERANCE_PX,
        scrollWidth: 900,
        clientWidth: 350,
      })
    ).toBe(false);

    // A hand-edited / unmounted element reads as "nothing hidden", never a crash.
    expect(
      hasHiddenTrailingContent({ scrollLeft: 0, scrollWidth: 0, clientWidth: 0 })
    ).toBe(false);
  });

  test("an overflowing chapter rail fades until the reader reaches the end", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    // The wide desktop column fits all six topics, so a laptop run narrows its window.
    if (test.info().project.name === "desktop") {
      await page.setViewportSize({ width: 800, height: 800 });
    }

    await mockVibeCatalog(page);
    await gotoApp(page);
    await waitForSixTopicBoardingCard(page);
    await packAndOpenMagazine(page);

    // The six-topic fixture really does overflow the reading column.
    await expect
      .poll(async () => {
        const { scrollWidth, clientWidth } = await railMetrics(page);
        return scrollWidth - clientWidth;
      })
      .toBeGreaterThan(RAIL_SCROLL_TOLERANCE_PX);

    const fade = page.getByTestId("chapter-fade");
    await expect(fade).toBeVisible();
    await expect(fade).toHaveAttribute("aria-hidden", "true");
    await expect(fade).toHaveCSS("pointer-events", "none");

    // Reaching the end retires the hint — no promise of chapters already on screen.
    await scrollRailTo(page, "end");
    await expect(fade).toHaveCount(0);

    // Scrolling back into the row brings it back.
    await scrollRailTo(page, "start");
    await expect(fade).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("a rail that fits shows no fade at all", async ({ page }) => {
    const errors = watchForErrors(page);

    // One chapter + "All stories" fits the phone column, so the hint must stay away.
    await mockCuriosityCatalog(page);
    await gotoApp(page);
    await waitForCuriosityBoardingCard(page);
    await packAndOpenMagazine(page);

    // One chapter + "All stories" + Photos fits the phone column: the last pill
    // is fully visible, so there is no clipped chapter to promise. (The rail's
    // decorative trailing gutter can extend the scroll box by a few px even
    // when every pill is on screen — that is precisely what the fade must
    // ignore.)
    const lastPillFits = await page.getByTestId("chapter-rail").evaluate((rail) => {
      const last = rail.lastElementChild;
      if (!(last instanceof HTMLElement)) return true;
      return last.getBoundingClientRect().right <= rail.getBoundingClientRect().right;
    });
    expect(lastPillFits).toBe(true);
    await expect(page.getByTestId("chapter-fade")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

test.describe("saved row affordance", () => {
  test("a saved story row carries a chevron and still opens the reader", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    // Bookmark the cover story, then step over to the Saved tab.
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await page.getByTestId("reader-bookmark").click();
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await expect(page.getByTestId("saved-story-tech-1")).toBeVisible();

    const chevron = page.getByTestId("saved-chevron-tech-1");
    await expect(chevron).toBeVisible();
    await expect(chevron).toHaveAttribute("aria-hidden", "true");

    // The affordance is inside the row button, and the unbookmark control keeps
    // its full 44 × 44 thumb box (the chevron must not squeeze it).
    const row = page.getByTestId("open-saved-tech-1");
    await expect(row.getByTestId("saved-chevron-tech-1")).toBeVisible();

    const unbookmark = page.getByTestId("unbookmark-tech-1");
    if (test.info().project.name === "mobile") {
      const box = await unbookmark.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.width).toBeGreaterThanOrEqual(44);
      expect(box!.height).toBeGreaterThanOrEqual(44);
    }

    // The row still opens the story, chevron and all.
    await row.click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await expect(page.getByTestId("reader-title")).toHaveText("tech story 1");
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

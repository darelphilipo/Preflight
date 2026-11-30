import { expect, test } from "@playwright/test";
import {
  mockLengthCatalog,
  waitForLengthBoardingCard,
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
 * T8b-a — the reading-time filter on the flight edition.
 *
 * The `mockLengthCatalog()` fixture packs six stories that split cleanly into
 * two buckets: every **tech** story is Deep (12 / 14 / 11 min) and every
 * **science** story is Quick (4 / 3 / 5 min). That makes the cover roll-forward,
 * the chapter pill recount and the honest empty state all deterministic.
 *
 * Runs on both the `mobile` (390x844) and `desktop` (1280x800) projects.
 */

test.use({ serviceWorkers: "block" });

async function openLengthEdition(page: import("@playwright/test").Page): Promise<void> {
  await mockLengthCatalog(page);
  await gotoApp(page);
  await waitForLengthBoardingCard(page);

  await page.getByRole("button", { name: "Pack for flight" }).click();
  await expect(page.getByTestId("flight-ready")).toContainText("Flight ready", {
    timeout: 20_000,
  });

  await page.getByTestId("open-edition").click();
  await expect(page.getByTestId("cover-story")).toBeVisible();
  await expect(page.getByTestId("edition-summary")).toContainText("6 stories");
}

test.describe("reading-time filter", () => {
  test("narrows the edition to quick reads and back to all lengths", async ({ page }) => {
    const errors = watchForErrors(page);

    await openLengthEdition(page);

    // Unfiltered: the newest story is the front page and the list holds the rest.
    await expect(page.getByTestId("length-all")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("cover-title")).toHaveText("tech story 1");
    await expect(page.getByTestId("story-list").locator("li")).toHaveCount(5);

    // Quick: only the three science stories survive, and the cover rolls forward
    // to the newest one instead of advertising a 12-minute read.
    await page.getByTestId("length-quick").click();
    await expect(page.getByTestId("length-quick")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("length-all")).toHaveAttribute("aria-pressed", "false");

    const changed = await waitForAnalyticsEvent(page, "length_filter_changed");
    expect(changed.props).toEqual({ filter: "quick" });

    await expect(page.getByTestId("cover-title")).toHaveText("science story 1");
    await expect(page.getByTestId("story-list").locator("li")).toHaveCount(2);
    await expect(page.getByTestId("story-science-2")).toBeVisible();
    await expect(page.getByTestId("story-science-3")).toBeVisible();
    await expect(page.getByTestId("story-tech-2")).toHaveCount(0);
    await expect(page.getByTestId("story-tech-3")).toHaveCount(0);

    // Chapter pills recount the filtered pool, not the whole edition.
    await expect(page.getByTestId("chapter-all")).toContainText("3");
    await expect(page.getByTestId("chapter-tech")).toContainText("0");
    await expect(page.getByTestId("chapter-science")).toContainText("3");

    // Deep: the opposite three, with the original cover back.
    await page.getByTestId("length-deep").click();
    await expect(page.getByTestId("length-deep")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("cover-title")).toHaveText("tech story 1");
    await expect(page.getByTestId("story-list").locator("li")).toHaveCount(2);
    await expect(page.getByTestId("story-tech-2")).toBeVisible();
    await expect(page.getByTestId("story-tech-3")).toBeVisible();
    await expect(page.getByTestId("story-science-2")).toHaveCount(0);
    await expect(page.getByTestId("chapter-science")).toContainText("0");

    // All lengths restores the full edition.
    await page.getByTestId("length-all").click();
    await expect(page.getByTestId("story-list").locator("li")).toHaveCount(5);
    await expect(page.getByTestId("chapter-tech")).toContainText("3");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("combines with a chapter and explains an empty result honestly", async ({ page }) => {
    const errors = watchForErrors(page);

    await openLengthEdition(page);

    // Deep + Science: science has no deep reads at all, so the list is honestly
    // empty (the cover is the edition's newest deep story, from tech).
    await page.getByTestId("length-deep").click();
    await page.getByTestId("chapter-science").click();
    await expect(page.getByTestId("chapter-science")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("chapter-science")).toContainText("0");
    await expect(page.getByTestId("story-list")).toHaveCount(0);
    await expect(page.getByTestId("story-list-empty")).toContainText("No story of that length");

    // Quick + Science: two readable science stories, newest one on the cover.
    await page.getByTestId("chapter-all").click();
    await page.getByTestId("length-quick").click();
    await page.getByTestId("chapter-science").click();
    await expect(page.getByTestId("cover-title")).toHaveText("science story 1");
    await expect(page.getByTestId("story-list").locator("li")).toHaveCount(2);
    await expect(page.getByTestId("story-science-2")).toBeVisible();
    await expect(page.getByTestId("story-science-3")).toBeVisible();

    // A chapter that survives "All" but not "Quick" is also honest about it.
    await page.getByTestId("chapter-tech").click();
    await expect(page.getByTestId("story-list")).toHaveCount(0);
    await expect(page.getByTestId("story-list-empty")).toContainText("No story of that length");

    // Reset both filters and the edition comes back whole.
    await page.getByTestId("chapter-all").click();
    await page.getByTestId("length-all").click();
    await expect(page.getByTestId("story-list").locator("li")).toHaveCount(5);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("stacks on Hide read and stays session-only across a reload", async ({ page }) => {
    const errors = watchForErrors(page);

    await openLengthEdition(page);

    // Finish one quick story, then hide everything read.
    await page.getByTestId("mark-read-science-1").click();
    await expect(page.getByTestId("edition-summary")).toContainText("1 read");

    await page.getByTestId("hide-read").click();
    await expect(page.getByTestId("hide-read")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("story-science-1")).toHaveCount(0);
    await expect(page.getByTestId("story-list").locator("li")).toHaveCount(4);

    // Quick + Hide read: the two remaining unread science stories, one on the
    // cover and one in the list, with the chapter pill agreeing.
    await page.getByTestId("length-quick").click();
    await expect(page.getByTestId("cover-title")).toHaveText("science story 2");
    await expect(page.getByTestId("story-list").locator("li")).toHaveCount(1);
    await expect(page.getByTestId("story-science-3")).toBeVisible();
    await expect(page.getByTestId("chapter-science")).toContainText("2");

    // Hide read is a persisted preference; the length filter deliberately is not
    // (a fresh launch starts at All so the edition is never silently narrowed).
    await page.reload({ waitUntil: "domcontentloaded" });
    await primaryNav(page).getByRole("button", { name: "Edition" }).click();
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(page.getByTestId("hide-read")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("length-all")).toHaveAttribute("aria-pressed", "true");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

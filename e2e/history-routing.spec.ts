import { expect, test, type Page } from "@playwright/test";
import { mockCatalog, packAndOpenMagazine, waitForBoardingCard } from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  TABS,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";

/**
 * Issue fix — browser / Android Back across the whole app.
 *
 * Only the cabin reader used to own a history entry, so Back exited the site
 * from every other screen. Tabs now live in the URL (`#preflight`, `#edition`,
 * `#saved`), the Edition search bar owns `#edition/search`, and the reader's
 * `#article/<id>` entry keeps the underlying tab in `history.state`.
 *
 * Every test runs on BOTH viewports (`mobile` 390x844 and `desktop` 1280x800).
 */

test.use({ serviceWorkers: "block" });

const nav = (page: Page) => primaryNav(page);
const tab = (page: Page, label: string) => nav(page).getByRole("button", { name: label });

async function openPackedEdition(page: Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
}

test.describe("history routing", () => {
  test("browser Back walks back through the tabs instead of exiting", async ({ page }) => {
    const errors = watchForErrors(page);

    await gotoApp(page);
    await expect(page).toHaveURL(/#preflight$/);

    await tab(page, "Edition").click();
    await expect(page).toHaveURL(/#edition$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(TABS[1].heading);

    await tab(page, "Saved").click();
    await expect(page).toHaveURL(/#saved$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(TABS[2].heading);

    const selected = await waitForAnalyticsEvent(page, "tab_selected");
    expect(selected.props).toEqual({ tab: "saved" });

    // Back returns to the previous tab — the app is still here.
    await page.goBack();
    await expect(page).toHaveURL(/#edition$/);
    await expect(tab(page, "Edition")).toHaveAttribute("aria-current", "page");
    await expect(nav(page).locator('[aria-current="page"]')).toHaveCount(1);

    await page.goBack();
    await expect(page).toHaveURL(/#preflight$/);
    await expect(tab(page, "Pre-Flight")).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(TABS[0].heading);
    await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("Open Magazine pushes a tab entry, so Back returns to the boarding card", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    await page.getByRole("button", { name: "Pack for flight" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("Flight ready", {
      timeout: 20_000,
    });

    await page.getByRole("button", { name: "Open Magazine" }).click();
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(page).toHaveURL(/#edition$/);

    await page.goBack();

    // Back lands on Pre-Flight instead of leaving the site.
    await expect(page).toHaveURL(/#preflight$/);
    await expect(page.getByTestId("catalog-summary")).toBeVisible();
    await expect(tab(page, "Pre-Flight")).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("Back dismisses the edition search before it leaves the Edition", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    await page.getByTestId("search-toggle").click();
    await expect(page.getByTestId("search-input")).toBeFocused();
    await expect(page).toHaveURL(/#edition\/search$/);

    // Back #1 closes the search bar and keeps the traveller on the Edition.
    await page.goBack();
    await expect(page.getByTestId("search-input")).toHaveCount(0);
    await expect(page.getByTestId("search-toggle")).toBeVisible();
    await expect(page).toHaveURL(/#edition$/);
    await expect(page.getByTestId("cover-story")).toBeVisible();

    // Reloading on a search entry restores the bar instead of lying about it.
    await page.getByTestId("search-toggle").click();
    await expect(page).toHaveURL(/#edition\/search$/);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("search-input")).toBeVisible();
    await expect(page).toHaveURL(/#edition\/search$/);

    // The X control consumes its own entry: one Back then leaves the Edition.
    await page.getByRole("button", { name: "Close search" }).click();
    await expect(page.getByTestId("search-toggle")).toBeVisible();
    await expect.poll(() => page.url()).toMatch(/#edition$/);

    await page.goBack();
    await expect(page).toHaveURL(/#preflight$/);
    await expect(page.getByTestId("catalog-summary")).toBeVisible();
    await expect(tab(page, "Pre-Flight")).toHaveAttribute("aria-current", "page");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("reader entries keep the underlying tab (Edition and Saved)", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    // Edition: Back closes the story and stays on #edition.
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await expect(page).toHaveURL(/#article\/tech-1$/);

    await page.goBack();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect(page).toHaveURL(/#edition$/);
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(tab(page, "Edition")).toHaveAttribute("aria-current", "page");

    // Keep the story so it can be reopened from the Saved tab.
    await page.getByTestId("open-cover-story").click();
    await page.getByTestId("reader-bookmark").click();
    await expect(page.getByTestId("reader-bookmark")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    await tab(page, "Saved").click();
    await expect(page).toHaveURL(/#saved$/);
    await page.getByTestId("open-saved-tech-1").click();
    await expect(page).toHaveURL(/#article\/tech-1$/);

    // Back #1 closes the story on the Saved tab; #saved is still underneath.
    await page.goBack();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect(page).toHaveURL(/#saved$/);
    await expect(page.getByTestId("saved-story-tech-1")).toBeVisible();
    await expect(tab(page, "Saved")).toHaveAttribute("aria-current", "page");

    // Back #2 finally leaves the Saved tab for the Edition.
    await page.goBack();
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(page).toHaveURL(/#edition$/);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("reloading on a tab hash restores that tab", async ({ page }) => {
    const errors = watchForErrors(page);

    await gotoApp(page);
    await tab(page, "Saved").click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(TABS[2].heading);

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(/#saved$/);
    await expect(tab(page, "Saved")).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(TABS[2].heading);

    // A shared link straight into a tab works on a cold load too.
    await page.goto("./#edition", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
    await expect(tab(page, "Edition")).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(TABS[1].heading);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

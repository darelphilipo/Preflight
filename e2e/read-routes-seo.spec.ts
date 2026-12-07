import { expect, test } from "@playwright/test";
import {
  mockCatalog,
  mockGalleryCatalog,
  packAndOpenMagazine,
  waitForBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  watchForErrors,
} from "./support/harness";
import {
  canonicalRouteHash,
  isRouteHash,
  tabFromHash,
} from "../src/lib/historyRouting";

/**
 * Canonical `#read` routes, legacy `#edition` aliases, the clickable masthead
 * brand, and the public discovery files (canonical/OG/Twitter/JSON-LD,
 * robots.txt, sitemap.xml, llms.txt).
 *
 * Every test runs on BOTH viewports (`mobile` 390x844 and `desktop` 1280x800).
 */

test.use({ serviceWorkers: "block" });

const readTab = (page: import("@playwright/test").Page) =>
  primaryNav(page).getByRole("button", { name: "Read" });

test.describe("read routes, home brand and discovery metadata", () => {
  test("the reading tab owns #read and legacy #edition resolves to it", async ({ page }) => {
    const errors = watchForErrors(page);

    // The pure route rules: `#edition*` is canonicalised, never dropped.
    expect(canonicalRouteHash("#edition")).toBe("#read");
    expect(canonicalRouteHash("#edition/search")).toBe("#read/search");
    expect(canonicalRouteHash("#edition/photos~preflightGallery")).toBe(
      "#read/photos~preflightGallery"
    );
    expect(canonicalRouteHash("#read")).toBe("#read");
    expect(tabFromHash("#read")).toBe("edition");
    expect(tabFromHash("#edition")).toBe("edition");
    expect(isRouteHash("#edition/photos~preflightGallery", "#read/photos")).toBe(true);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    // Opening the magazine uses the canonical route, not the retired one.
    await expect(page).toHaveURL(/#read$/);
    await expect(readTab(page)).toHaveAttribute("aria-current", "page");

    // A cold legacy bookmark still opens the reading list and is rewritten.
    await page.goto("./#edition", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
    await expect(page).toHaveURL(/#read$/);
    await expect(readTab(page)).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("cover-story")).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("legacy #edition/search and #edition/photos aliases restore their views", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await mockGalleryCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    // Search: peg the live entry to the old alias without losing its state, then
    // reload. Boot must normalise the URL and still reopen the search bar.
    await page.getByTestId("search-toggle").click();
    await expect(page).toHaveURL(/#read\/search$/);
    await page.evaluate(() => history.replaceState(history.state, "", "#edition/search"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("search-input")).toBeVisible();
    await expect(page).toHaveURL(/#read\/search$/);
    await page.getByRole("button", { name: "Close search" }).click();
    await expect(page).toHaveURL(/#read$/);

    // Photos: same contract for the wall.
    await page.getByTestId("chapter-photos").click();
    await expect(page).toHaveURL(/#read\/photos$/);
    await page.evaluate(() => history.replaceState(history.state, "", "#edition/photos"));
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("photos-chapter")).toBeVisible();
    await expect(page).toHaveURL(/#read\/photos$/);
    await expect(readTab(page)).toHaveAttribute("aria-current", "page");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the top-left Preflight brand returns home from every tab", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);
    await expect(page).toHaveURL(/#read$/);

    const brand = page.getByTestId("header-brand");
    await expect(brand).toHaveAttribute("aria-label", "Go to Pre-flight home");
    await expect(brand).toBeVisible();

    // 44px thumb target, like every other header control.
    const box = await brand.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(44);

    await brand.click();
    await expect(page).toHaveURL(/#preflight$/);
    await expect(page.getByTestId("boarding-pass-header")).toBeVisible();
    await expect(primaryNav(page).getByRole("button", { name: "Pre-Flight" })).toHaveAttribute(
      "aria-current",
      "page"
    );

    // The brand pushes a tab entry, so Back returns to the reading list.
    await page.goBack();
    await expect(page).toHaveURL(/#read$/);
    await expect(readTab(page)).toHaveAttribute("aria-current", "page");

    // And it works from Saved too.
    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await expect(page).toHaveURL(/#saved$/);
    await brand.click();
    await expect(page).toHaveURL(/#preflight$/);
    await expect(page.getByTestId("boarding-pass-header")).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("discovery metadata points at pre-flight.in and never the retired domain", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await gotoApp(page);

    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      "https://pre-flight.in/"
    );
    for (const selector of ['meta[property="og:url"]', 'meta[property="og:image"]']) {
      await expect(page.locator(selector)).toHaveAttribute(
        "content",
        selector.includes("image") ? "https://pre-flight.in/og-image.png" : "https://pre-flight.in/"
      );
    }
    await expect(page.locator('meta[name="twitter:image"]')).toHaveAttribute(
      "content",
      "https://pre-flight.in/og-image.png"
    );
    await expect(page.locator('meta[property="og:image:alt"]')).toHaveAttribute(
      "content",
      /Preflight/
    );

    const jsonLd = JSON.parse(
      await page.locator('script[type="application/ld+json"]').textContent() ?? "{}"
    ) as { url?: string; name?: string };
    expect(jsonLd.name).toBe("Preflight");
    expect(jsonLd.url).toBe("https://pre-flight.in/");

    const html = await page.content();
    expect(html).not.toContain("darelphilipo.github.io");

    const fetchText = async (file: string) => {
      const res = await page.request.get(new URL(file, page.url()).href);
      expect(res.ok(), `${file} should load`).toBe(true);
      return res.text();
    };

    const robots = await fetchText("robots.txt");
    expect(robots).toContain("https://pre-flight.in/sitemap.xml");
    expect(robots).not.toContain("darelphilipo.github.io");

    const sitemap = await fetchText("sitemap.xml");
    expect(sitemap).toContain("https://pre-flight.in/");
    expect(sitemap).not.toContain("darelphilipo.github.io");

    const llms = await fetchText("llms.txt");
    expect(llms).toContain("https://pre-flight.in/");
    expect(llms).toContain("#read");
    expect(llms).toContain("Deep Sleep");
    expect(llms).not.toContain("Ocean Waves");
    expect(llms).not.toContain("darelphilipo.github.io");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

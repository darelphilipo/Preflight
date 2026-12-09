import { expect, test, type Page } from "@playwright/test";
import {
  GALLERY_ENTRIES,
  mockCatalog,
  mockGalleryCatalog,
  mockInterludeCatalog,
  packAndOpenMagazine,
  waitForBoardingCard,
  waitForInterludeBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  TABS,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";
import {
  articleIdFromHash,
  baseHash,
  overlayHashFor,
  overlayKeysFromHash,
  resolveTabFromRoute,
} from "../src/lib/historyRouting";

/**
 * Issue fix — browser / Android Back across the whole app.
 *
 * Only the cabin reader used to own a history entry, so Back exited the site
 * from every other screen. Tabs now live in the URL (`#preflight`, `#read`,
 * `#saved`), the Edition search bar owns `#read/search`, and the reader's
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

/** Select `characters` chars of the first body paragraph and return the text. */
async function selectPassage(page: Page, characters: number): Promise<string> {
  return page.getByTestId("reader-body").evaluate((body, length) => {
    const paragraph = body.querySelector("p");
    const node = paragraph?.firstChild;
    if (!paragraph || !node) throw new Error("the fixture body has no first paragraph");

    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, Math.min(length as number, node.textContent?.length ?? 0));

    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);

    body.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    return selection?.toString() ?? "";
  }, characters);
}

test.describe("history routing", () => {
  test("browser Back walks back through the tabs instead of exiting", async ({ page }) => {
    const errors = watchForErrors(page);

    await gotoApp(page);
    await expect(page).toHaveURL(/#preflight$/);

    await tab(page, "Read").click();
    await expect(page).toHaveURL(/#read$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(TABS[1].heading);

    await tab(page, "Saved").click();
    await expect(page).toHaveURL(/#saved$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(TABS[2].heading);

    const selected = await waitForAnalyticsEvent(page, "tab_selected");
    expect(selected.props).toEqual({ tab: "saved" });

    // Back returns to the previous tab — the app is still here.
    await page.goBack();
    await expect(page).toHaveURL(/#read$/);
    await expect(tab(page, "Read")).toHaveAttribute("aria-current", "page");
    await expect(nav(page).locator('[aria-current="page"]')).toHaveCount(1);

    await page.goBack();
    await expect(page).toHaveURL(/#preflight$/);
    await expect(tab(page, "Preflight")).toHaveAttribute("aria-current", "page");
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

    await page.getByRole("button", { name: "Download for flight" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline", {
      timeout: 20_000,
    });

    await page.getByTestId("open-edition").click();
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(page).toHaveURL(/#read$/);

    await page.goBack();

    // Back lands on Preflight instead of leaving the site.
    await expect(page).toHaveURL(/#preflight$/);
    await expect(page.getByTestId("boarding-pass-header")).toBeVisible();
    await expect(tab(page, "Preflight")).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("Back dismisses the edition search before it leaves the Edition", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    await page.getByTestId("search-toggle").click();
    await expect(page.getByTestId("search-input")).toBeFocused();
    await expect(page).toHaveURL(/#read\/search$/);

    // Back #1 closes the search bar and keeps the traveller on the Edition.
    await page.goBack();
    await expect(page.getByTestId("search-input")).toHaveCount(0);
    await expect(page.getByTestId("search-toggle")).toBeVisible();
    await expect(page).toHaveURL(/#read$/);
    await expect(page.getByTestId("cover-story")).toBeVisible();

    // Reloading on a search entry restores the bar instead of lying about it.
    await page.getByTestId("search-toggle").click();
    await expect(page).toHaveURL(/#read\/search$/);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("search-input")).toBeVisible();
    await expect(page).toHaveURL(/#read\/search$/);

    // The X control consumes its own entry: one Back then leaves the Edition.
    await page.getByRole("button", { name: "Close search" }).click();
    await expect(page.getByTestId("search-toggle")).toBeVisible();
    await expect.poll(() => page.url()).toMatch(/#read$/);

    await page.goBack();
    await expect(page).toHaveURL(/#preflight$/);
    await expect(page.getByTestId("boarding-pass-header")).toBeVisible();
    await expect(tab(page, "Preflight")).toHaveAttribute("aria-current", "page");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("reader entries keep the underlying tab (Edition and Saved)", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    // Edition: Back closes the story and stays on #read.
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await expect(page).toHaveURL(/#article\/tech-1$/);

    await page.goBack();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect(page).toHaveURL(/#read$/);
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(tab(page, "Read")).toHaveAttribute("aria-current", "page");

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
    await expect(page).toHaveURL(/#read$/);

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
    await page.goto("./#read", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
    await expect(tab(page, "Read")).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(TABS[1].heading);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the active tab is derived from the route, not a stale history state", async () => {
    // Pure: a hash that names a tab always wins, so a Back press can never leave
    // the previous tab highlighted (Issue: `SAVED` stayed lit after Back).
    expect(resolveTabFromRoute("#read", { preflightTab: "saved" })).toBe("edition");
    // The retired `#edition` hash still resolves to the same Read tab.
    expect(resolveTabFromRoute("#edition", { preflightTab: "saved" })).toBe("edition");
    expect(resolveTabFromRoute("#saved/search", { preflightTab: "preflight" })).toBe("saved");
    expect(resolveTabFromRoute("#preflight", null)).toBe("preflight");

    // `#article/<id>` names no tab, so the reader entry's state is the truth —
    // this is what keeps a story opened from Saved on the Saved tab.
    expect(resolveTabFromRoute("#article/tech-1", { preflightTab: "saved" })).toBe("saved");
    expect(resolveTabFromRoute("", null)).toBe("preflight");
  });

  test("overlay suffixes never masquerade as the route", () => {
    // Issue fix — every overlay appends `~key` to the live hash. The tab, the
    // Photos sub-view and the reader id must all still resolve underneath it.
    expect(baseHash("#read/photos~preflightGallery")).toBe("#read/photos");
    expect(baseHash("#read")).toBe("#read");
    expect(overlayKeysFromHash("#read/photos~preflightGallery~preflightSettings")).toEqual([
      "preflightGallery",
      "preflightSettings",
    ]);
    expect(overlayKeysFromHash("#read")).toEqual([]);

    expect(resolveTabFromRoute("#read~preflightSettings", null)).toBe("edition");
    expect(resolveTabFromRoute("#read/photos~preflightGallery", null)).toBe("edition");
    expect(articleIdFromHash("#article/tech-1~preflightImageViewer")).toBe("tech-1");

    // Stacking keeps the lower overlay's claim in the URL.
    expect(overlayHashFor("preflightGallery", "#read/photos")).toBe(
      "#read/photos~preflightGallery"
    );
    expect(overlayHashFor("preflightSettings", "#read/photos~preflightGallery")).toBe(
      "#read/photos~preflightGallery~preflightSettings"
    );
  });

  test("Next story pushes an entry, so Back walks B → A → #read", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("reader-title")).toHaveText("tech story 1");
    await expect.poll(() => page.url()).toContain("#article/tech-1");

    await page.getByTestId("reader-next").click();
    await expect(page.getByTestId("reader-title")).toHaveText("science story 1");
    await expect.poll(() => page.url()).toContain("#article/science-1");

    // Back #1 steps between stories instead of skipping the first one.
    await page.goBack();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await expect(page.getByTestId("reader-title")).toHaveText("tech story 1");
    await expect.poll(() => page.url()).toContain("#article/tech-1");

    // Back #2 closes the reader and lands on the Edition it came from.
    await page.goBack();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect(page).toHaveURL(/#read$/);
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(tab(page, "Read")).toHaveAttribute("aria-current", "page");

    // The in-app `< BACK` control still returns to the origin in one tap, even
    // from the second story: it consumes every reader entry it pushed. Which
    // story opens as the cover depends on the read state left by the first
    // block (finishing A rotates the front page to B), so capture whatever the
    // cover is instead of pinning the fixture's first story.
    await page.getByTestId("open-cover-story").click();
    const originTitle = await page.getByTestId("reader-title").textContent();
    expect(originTitle).toBeTruthy();
    await page.getByTestId("reader-next").click();
    await expect
      .poll(() => page.getByTestId("reader-title").textContent())
      .not.toBe(originTitle);
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect(page).toHaveURL(/#read$/);
    await expect(page.getByTestId("cover-story")).toBeVisible();

    // Nothing was left behind: one Back leaves the Edition for Preflight.
    await page.goBack();
    await expect(page).toHaveURL(/#preflight$/);
    await expect(page.getByTestId("boarding-pass-header")).toBeVisible();
    await expect(tab(page, "Preflight")).toHaveAttribute("aria-current", "page");
    await expect(nav(page).locator('[aria-current="page"]')).toHaveCount(1);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("Back closes the photo lightbox and keeps the Edition highlighted", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockGalleryCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    const firstPhoto = page.getByTestId(`gallery-photo-${GALLERY_ENTRIES[0].id}`);
    await firstPhoto.scrollIntoViewIfNeeded();
    await firstPhoto.click();
    await expect(page.getByTestId("gallery-viewer")).toBeVisible();
    await expect(page.getByTestId("gallery-position")).toHaveText("1 of 2");
    // Issue fix — the overlay owns a real URL: the route plus its `~key` suffix.
    await expect(page).toHaveURL(/#read~preflightGallery$/);

    // Back closes the viewer and stays on the Edition (and on its tab).
    await page.goBack();
    await expect(page.getByTestId("gallery-viewer")).toHaveCount(0);
    await expect(page).toHaveURL(/#read$/);
    await expect(page.getByTestId("photo-gallery")).toBeVisible();
    await expect(tab(page, "Read")).toHaveAttribute("aria-current", "page");
    await expect(nav(page).locator('[aria-current="page"]')).toHaveCount(1);

    // The viewer's entry was really consumed: Back now leaves the Edition.
    await page.goBack();
    await expect(page).toHaveURL(/#preflight$/);
    await expect(tab(page, "Preflight")).toHaveAttribute("aria-current", "page");

    // Back in the Edition, closing with the X keeps history just as clean.
    await tab(page, "Read").click();
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await firstPhoto.scrollIntoViewIfNeeded();
    await firstPhoto.click();
    await expect(page.getByTestId("gallery-viewer")).toBeVisible();

    await page.getByTestId("gallery-close").click();
    await expect(page.getByTestId("gallery-viewer")).toHaveCount(0);
    await expect(page).toHaveURL(/#read$/);

    await page.goBack();
    await expect(page).toHaveURL(/#preflight$/);
    await expect(page.getByTestId("boarding-pass-header")).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("Back returns from the Photos chapter to All stories", async ({ page }) => {
    const errors = watchForErrors(page);

    // A long edition really carries a visual interlude, so its `All N photos →`
    // hand-off is the entry point the issue names.
    await mockInterludeCatalog(page);
    await gotoApp(page);
    await waitForInterludeBoardingCard(page);
    await packAndOpenMagazine(page);
    await expect(page).toHaveURL(/#read$/);

    const showAll = page
      .getByTestId("story-interlude")
      .first()
      .getByTestId("interlude-show-all");
    await showAll.scrollIntoViewIfNeeded();
    await showAll.click();

    // Entering Photos is a real history entry, not just React state.
    await expect(page.getByTestId("photos-chapter")).toBeVisible();
    await expect(page).toHaveURL(/#read\/photos$/);
    await expect(page.getByTestId("chapter-photos")).toHaveAttribute("aria-pressed", "true");

    // Back returns to All stories — the Edition tab is still the active tab.
    await page.goBack();
    await expect(page).toHaveURL(/#read$/);
    await expect(page.getByTestId("photos-chapter")).toHaveCount(0);
    await expect(page.getByTestId("story-list")).toBeVisible();
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(page.getByTestId("chapter-all")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("chapter-photos")).toHaveAttribute("aria-pressed", "false");
    // Issue fix — the lit pill is the one that paints ink, not just the one with
    // the right ARIA state: after Back the Photos pill must be the quiet surface
    // again and All stories must carry the filled selection. The expected value
    // is read from `--pf-ink`, so a palette change cannot break the contract.
    await expect(page.getByTestId("chapter-all")).toHaveAttribute("data-active", "true");
    await expect(page.getByTestId("chapter-photos")).toHaveAttribute("data-active", "false");
    const inkRgb = await page.evaluate(() => {
      const probe = document.createElement("span");
      probe.style.backgroundColor = "var(--pf-ink)";
      document.body.appendChild(probe);
      const rgb = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return rgb;
    });
    expect(
      await page.getByTestId("chapter-photos").evaluate((el) => getComputedStyle(el).backgroundColor)
    ).not.toBe(inkRgb);
    expect(
      await page.getByTestId("chapter-all").evaluate((el) => getComputedStyle(el).backgroundColor)
    ).toBe(inkRgb);
    await expect(tab(page, "Read")).toHaveAttribute("aria-current", "page");
    await expect(nav(page).locator('[aria-current="page"]')).toHaveCount(1);

    // A reload on the Photos entry restores the view (mirroring search).
    await page.getByTestId("chapter-photos").click();
    await expect(page).toHaveURL(/#read\/photos$/);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("photos-chapter")).toBeVisible();
    await expect(page.getByTestId("chapter-rail")).toBeVisible();
    await expect(page).toHaveURL(/#read\/photos$/);

    await page.goBack();
    await expect(page.getByTestId("story-list")).toBeVisible();
    await expect(page).toHaveURL(/#read$/);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("Photos → lightbox → Back walks back to Photos, then All stories", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockGalleryCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    // Pill → Photos chapter (one entry on top of #read).
    await page.getByTestId("chapter-photos").click();
    await expect(page.getByTestId("photos-chapter")).toBeVisible();
    await expect(page).toHaveURL(/#read\/photos$/);

    // Photo → lightbox (a second entry on top of the Photos one).
    await page
      .getByTestId(`gallery-photo-${GALLERY_ENTRIES[0].id}`)
      .scrollIntoViewIfNeeded();
    await page.getByTestId(`gallery-photo-${GALLERY_ENTRIES[0].id}`).click();
    await expect(page.getByTestId("gallery-viewer")).toBeVisible();
    await expect(page.getByTestId("gallery-position")).toHaveText("1 of 2");
    // The viewer stacks on the Photos route, not on the Edition root.
    await expect(page).toHaveURL(/#read\/photos~preflightGallery$/);

    // Back #1 closes only the lightbox: the Photos chapter is still underneath.
    await page.goBack();
    await expect(page.getByTestId("gallery-viewer")).toHaveCount(0);
    await expect(page.getByTestId("photos-chapter")).toBeVisible();
    await expect(page).toHaveURL(/#read\/photos$/);
    await expect(tab(page, "Read")).toHaveAttribute("aria-current", "page");

    // Back #2 closes the Photos chapter and returns to All stories.
    await page.goBack();
    await expect(page.getByTestId("photos-chapter")).toHaveCount(0);
    await expect(page.getByTestId("story-list")).toBeVisible();
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(page.getByTestId("chapter-all")).toHaveAttribute("aria-pressed", "true");
    await expect(page).toHaveURL(/#read$/);
    await expect(tab(page, "Read")).toHaveAttribute("aria-current", "page");

    // Tapping `All stories` in-app consumes the Photos entry instead of leaving
    // a double-Back loop behind.
    await page.getByTestId("chapter-photos").click();
    await expect(page).toHaveURL(/#read\/photos$/);
    await page.getByTestId("chapter-all").click();
    await expect(page.getByTestId("photos-chapter")).toHaveCount(0);
    await expect(page.getByTestId("story-list")).toBeVisible();
    await expect.poll(() => page.url()).toMatch(/#read$/);

    await page.goBack();
    await expect(page).toHaveURL(/#preflight$/);
    await expect(page.getByTestId("boarding-pass-header")).toBeVisible();
    await expect(tab(page, "Preflight")).toHaveAttribute("aria-current", "page");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("Back dismisses the highlight sheet without leaving the story", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("reader-body")).toBeVisible();

    const selected = await selectPassage(page, 48);
    expect(selected.trim().length).toBeGreaterThan(20);
    await page.getByTestId("highlight-pill").click();
    await expect(page.getByTestId("highlight-composer")).toBeVisible();
    await expect(page).toHaveURL(/#article\/tech-1~preflightHighlight$/);

    // Back dismisses only the sheet: the story is still open underneath.
    await page.goBack();
    await expect(page.getByTestId("highlight-composer")).toHaveCount(0);
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await expect(page.getByTestId("reader-title")).toHaveText("tech story 1");
    await expect(page).toHaveURL(/#article\/tech-1$/);
    await expect(page.getByTestId("highlight-pill")).toBeVisible();

    // The sheet's entry is gone, so the next Back closes the story.
    await page.goBack();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect(page).toHaveURL(/#read$/);
    await expect(page.getByTestId("cover-story")).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("Back closes Wind Down, silences it and keeps the Edition", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);
    await page.getByTestId("open-winddown").click();
    await expect(page.getByTestId("winddown-overlay")).toBeVisible();
    await expect(page).toHaveURL(/#read~preflightWindDown$/);

    await page.getByTestId("winddown-play").click();
    await expect(page.getByTestId("winddown-play")).toHaveAttribute("data-playing", "true");
    const audio = await page.getByTestId("winddown-audio").elementHandle();
    expect(audio).not.toBeNull();

    await page.goBack();

    // The overlay is gone, the Edition is intact, and no sound plays on.
    await expect(page.getByTestId("winddown-overlay")).toHaveCount(0);
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(page).toHaveURL(/#read$/);
    await expect(tab(page, "Read")).toHaveAttribute("aria-current", "page");
    await expect
      .poll(() => audio!.evaluate((element) => (element as HTMLAudioElement).paused))
      .toBe(true);

    // Back again leaves the Edition: the overlay left no stray entry behind.
    await page.goBack();
    await expect(page).toHaveURL(/#preflight$/);
    await expect(page.getByTestId("boarding-pass-header")).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

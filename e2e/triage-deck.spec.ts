import { expect, test, type Page } from "@playwright/test";
import {
  CATALOG_TOPICS,
  mockCatalog,
  mockCoverPhotoCatalog,
  packAndOpenMagazine,
  waitForBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  readTable,
  waitForAnalyticsEvent,
  watchForErrors,
  type AnalyticsEventRow,
} from "./support/harness";

/**
 * v2.1b — Swipe-to-triage deck + Edition entry point.
 *
 * The sorting pass runs entirely over the already-packed edition: swipe right
 * to keep a story for later, swipe left to skip it, or use the thumb-sized
 * Skip / Later / Undo buttons. Skipped stories disappear from the reading list
 * and cover until they are restored, and the deck's stacked reader owns its
 * own history entry so Back returns to the exact card.
 *
 * Runs on BOTH viewports: `mobile` (390x844) and `desktop` (1280x800).
 */

test.use({ serviceWorkers: "block" });

const TRIAGE_STORAGE_KEY = "preflight:triage";

async function openPackedEdition(page: Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
}

async function readStoredStatuses(page: Page): Promise<Record<string, string>> {
  return page.evaluate((key) => {
    const raw = localStorage.getItem(key);
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw) as {
        statuses?: Record<string, string>;
      };
      return parsed.statuses ?? {};
    } catch {
      return {};
    }
  }, TRIAGE_STORAGE_KEY);
}

async function dragCard(page: Page, dx: number): Promise<void> {
  const box = await page.getByTestId("triage-card").boundingBox();
  if (!box) throw new Error("The triage card has no bounding box.");

  const startX = box.x + box.width / 2;
  const y = box.y + Math.min(box.height / 2, 180);
  await page.mouse.move(startX, y);
  await page.mouse.down();
  await page.mouse.move(startX + dx, y, { steps: 10 });
  await page.mouse.up();
}

async function waitForTriageEvent(
  page: Page,
  props: Record<string, string | number>
): Promise<AnalyticsEventRow> {
  let match: AnalyticsEventRow | undefined;

  await expect
    .poll(
      async () => {
        const rows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
        match = rows.find(
          (row) =>
            row.name === "triage_story_triaged" &&
            Object.entries(props).every(([key, value]) => row.props[key] === value)
        );
        return Boolean(match);
      },
      { message: `triage_story_triaged ${JSON.stringify(props)} should be queued` }
    )
    .toBe(true);

  return match as AnalyticsEventRow;
}

test.describe("triage deck", () => {
  test("shows the compact pill, card details and accessible controls, then swipes and undoes", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    const pill = page.getByTestId("open-triage");
    await expect(pill).toBeVisible();
    await expect(pill).toContainText("Triage");
    await expect(pill).toHaveAttribute("data-count", "4");

    // The pill sits outside the chapter rail, so a rail that fits does not grow
    // a trailing fade on a phone. (The dedicated discoverability spec pins the
    // no-fade geometry on the one-topic fixture.)
    const rail = page.getByTestId("chapter-rail");
    await expect(rail.getByTestId("open-triage")).toHaveCount(0);

    await pill.click();
    await expect(page.getByTestId("triage-deck")).toBeVisible();
    await expect(page.getByTestId("triage-count")).toHaveAttribute("data-count", "4");
    await expect(page.getByTestId("triage-count")).toContainText("4 stories left to sort");

    const opened = await waitForAnalyticsEvent(page, "triage_opened");
    expect(opened.props).toEqual({ remaining: 4 });

    // Card content: cached hero, headline, a line-clamped excerpt, source and read time.
    const card = page.getByTestId("triage-card");
    const initialId = await card.getAttribute("data-story-id");
    expect(initialId).toBeTruthy();
    await expect(page.getByTestId("triage-hero")).toBeVisible();
    await expect(page.getByTestId("triage-headline")).not.toBeEmpty();
    await expect(page.getByTestId("triage-excerpt")).toBeVisible();
    await expect(page.getByTestId("triage-excerpt")).toHaveClass(/line-clamp-3/);
    await expect(page.getByTestId("triage-headline")).toHaveClass(/line-clamp-3/);
    await expect(page.getByTestId("triage-meta")).toContainText(/Ars Technica|Quanta/);
    await expect(page.getByTestId("triage-meta")).toContainText("14 min read");

    // Every action is at least 44px tall (and the icon-only close is 44x44).
    for (const testId of ["triage-close", "triage-skip", "triage-later", "triage-undo"]) {
      const box = await page.getByTestId(testId).boundingBox();
      expect(box, `${testId} should have a box`).not.toBeNull();
      expect(box!.height, `${testId} height`).toBeGreaterThanOrEqual(44);
      expect(box!.width, `${testId} width`).toBeGreaterThanOrEqual(44);
    }

    // A short drag stays under the commit threshold and springs back to rest.
    await dragCard(page, 30);
    await expect(page.getByTestId("triage-count")).toHaveAttribute("data-count", "4");
    await expect(card).toHaveAttribute("data-story-id", initialId!);
    await expect
      .poll(async () =>
        card.evaluate((element) => getComputedStyle(element).transform)
      )
      .toMatch(/^(none|matrix\(1, 0, 0, 1, 0, 0\))$/);
    expect(await readStoredStatuses(page)).toEqual({});

    // The swipe help is there until the first story is sorted.
    await expect(page.getByTestId("triage-hint")).toBeVisible();

    // Swipe right -> "later".
    await dragCard(page, 130);
    await expect(page.getByTestId("triage-count")).toHaveAttribute("data-count", "3");
    await expect
      .poll(async () => (await readStoredStatuses(page))[initialId!])
      .toBe("later");
    await expect(page.getByTestId("triage-toast")).toHaveText("Saved to Later");
    await waitForTriageEvent(page, { action: "later", via: "swipe", remaining: 3 });

    // The toast sits in its own slot above the card stack, never covering the
    // next card's source/read-time metadata line on a phone.
    const toastBox = await page.getByTestId("triage-toast").boundingBox();
    const currentCardBox = await card.boundingBox();
    const metaBox = await page.getByTestId("triage-meta").boundingBox();
    expect(toastBox).not.toBeNull();
    expect(currentCardBox).not.toBeNull();
    expect(metaBox).not.toBeNull();
    expect(toastBox!.y + toastBox!.height).toBeLessThanOrEqual(currentCardBox!.y + 0.5);
    expect(metaBox!.y).toBeGreaterThanOrEqual(currentCardBox!.y);

    // The next card is now front and centre.
    const secondId = await card.getAttribute("data-story-id");
    expect(secondId).toBeTruthy();
    expect(secondId).not.toBe(initialId);

    // Skip button -> "skipped".
    await page.getByTestId("triage-skip").click();
    await expect(page.getByTestId("triage-count")).toHaveAttribute("data-count", "2");
    await expect
      .poll(async () => (await readStoredStatuses(page))[secondId!])
      .toBe("skipped");
    await expect(page.getByTestId("triage-toast")).toHaveText("Skipped");
    await waitForTriageEvent(page, { action: "skipped", via: "button", remaining: 2 });

    // Undo brings the skipped card straight back.
    await page.getByTestId("triage-undo").click();
    await expect(page.getByTestId("triage-count")).toHaveAttribute("data-count", "3");
    await expect(card).toHaveAttribute("data-story-id", secondId!);
    expect((await readStoredStatuses(page))[secondId!]).toBeUndefined();
    await waitForAnalyticsEvent(page, "triage_undo");

    // Later button -> "later" without a gesture.
    await page.getByTestId("triage-later").click();
    await expect(page.getByTestId("triage-count")).toHaveAttribute("data-count", "2");
    await expect
      .poll(async () => (await readStoredStatuses(page))[secondId!])
      .toBe("later");
    await waitForTriageEvent(page, { action: "later", via: "button", remaining: 2 });

    // Undo the button triage too.
    await page.getByTestId("triage-undo").click();
    await expect(page.getByTestId("triage-count")).toHaveAttribute("data-count", "3");
    await expect(card).toHaveAttribute("data-story-id", secondId!);

    // Coming back to the deck, the swipe help stays away.
    await page.goBack();
    await expect(page.getByTestId("triage-deck")).toHaveCount(0);
    await page.getByTestId("open-triage").click();
    await expect(page.getByTestId("triage-card")).toBeVisible();
    await expect(page.getByTestId("triage-hint")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("a tap opens the reader and closing or Back returns to the same card", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);
    await page.getByTestId("open-triage").click();
    await expect(page.getByTestId("triage-deck")).toBeVisible();

    const card = page.getByTestId("triage-card");
    const storyId = await card.getAttribute("data-story-id");
    const headline = await page.getByTestId("triage-headline").innerText();
    expect(storyId).toBeTruthy();

    // Tapping the card opens the real cabin reader without triaging the story.
    await card.click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await expect(page.getByTestId("reader-title")).toHaveText(headline);
    await expect.poll(() => page.url()).toContain("~preflightTriage~preflightTriageReader");
    expect(await readStoredStatuses(page)).toEqual({});

    // The deck is inert while the reader is stacked above it.
    await expect(page.getByTestId("triage-deck")).toHaveAttribute("inert", "");

    // The reader's in-app close returns to the same card, with the deck's entry intact.
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect(page.getByTestId("triage-deck")).toBeVisible();
    await expect(page.getByTestId("triage-deck")).not.toHaveAttribute("inert", "");
    await expect(card).toHaveAttribute("data-story-id", storyId!);
    await expect(page.getByTestId("triage-headline")).toHaveText(headline);
    await expect.poll(() => page.url()).toContain("~preflightTriage");
    await expect.poll(() => page.url()).not.toContain("preflightTriageReader");

    // Reopen, then use Browser/Android Back: reader closes, deck and card stay.
    await card.click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect(page.getByTestId("triage-deck")).toBeVisible();
    await expect(card).toHaveAttribute("data-story-id", storyId!);
    await expect(page.getByTestId("triage-headline")).toHaveText(headline);

    // One more Back leaves the deck and keeps the Read tab active.
    await page.goBack();
    await expect(page.getByTestId("triage-deck")).toHaveCount(0);
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect.poll(() => page.url()).toMatch(/#read$/);
    await expect(
      primaryNav(page).getByRole("button", { name: "Read" })
    ).toHaveAttribute("aria-current", "page");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("hides skipped stories, shows the all-skipped recovery, and restores them", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    // The newest story is the cover before any skipping.
    await expect(page.getByTestId("cover-title")).toHaveText("tech story 1");
    await expect(page.getByTestId("edition-summary")).toContainText("4 stories");

    // Skip the first card (the cover story) and return to the edition.
    await page.getByTestId("open-triage").click();
    await expect(page.getByTestId("triage-card")).toHaveAttribute("data-story-id", "tech-1");
    await page.getByTestId("triage-skip").click();
    await expect(page.getByTestId("triage-count")).toHaveAttribute("data-count", "3");
    await page.getByTestId("triage-close").click();
    await expect(page.getByTestId("triage-deck")).toHaveCount(0);

    // It disappears from the cover, the list, the counts and the search pool.
    await expect(page.getByTestId("edition-summary")).toContainText("3 stories");
    await expect(page.getByTestId("cover-title")).not.toHaveText("tech story 1");
    await expect(page.getByTestId("cover-title")).toHaveText("science story 1");
    await expect(page.getByTestId("story-tech-1")).toHaveCount(0);
    await expect(page.getByTestId("story-list").locator("li")).toHaveCount(2);
    await expect(page.getByTestId("chapter-tech")).toContainText("1");
    await expect(page.getByTestId("chapter-science")).toContainText("2");
    await expect(page.getByTestId("open-triage")).toHaveAttribute("data-count", "3");

    // Skip the rest through the deck until nothing is left to sort.
    await page.getByTestId("open-triage").click();
    for (const remaining of [2, 1, 0]) {
      await page.getByTestId("triage-skip").click();
      await expect(page.getByTestId("triage-count")).toHaveAttribute(
        "data-count",
        String(remaining)
      );
    }

    await expect(page.getByTestId("triage-empty")).toBeVisible();
    await expect(page.getByTestId("triage-empty")).toContainText("You skipped every story.");

    // Closing the deck lands on the dedicated recovery state, never End of Edition.
    await page.getByTestId("triage-empty-close").click();
    await expect(page.getByTestId("triage-deck")).toHaveCount(0);
    await expect(page.getByTestId("triage-all-skipped")).toBeVisible();
    await expect(page.getByTestId("edition-all-read")).toHaveCount(0);
    await expect(page.getByTestId("cover-story")).toHaveCount(0);

    // Restore every skipped story in one tap.
    await page.getByTestId("restore-skipped-stories").click();
    await expect(page.getByTestId("triage-all-skipped")).toHaveCount(0);
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(page.getByTestId("cover-title")).toHaveText("tech story 1");
    await expect(page.getByTestId("edition-summary")).toContainText("4 stories");
    await expect(page.getByTestId("open-triage")).toHaveAttribute("data-count", "4");

    const cleared = await waitForAnalyticsEvent(page, "triage_skipped_cleared");
    expect(cleared.props).toEqual({ cleared: 4 });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("uses a slim accent strip and tight spacing for text-only cards", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await mockCoverPhotoCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    await page.getByTestId("open-triage").click();
    await expect(page.getByTestId("triage-deck")).toBeVisible();
    await expect(page.getByTestId("triage-card")).toHaveAttribute("data-story-id", "tech-1");

    // The newest story really has no verified hero photo: no image frame, no
    // tall blurry skeleton, just a compact accent strip.
    await expect(page.getByTestId("triage-hero")).toHaveCount(0);
    const fallback = page.getByTestId("triage-hero-fallback");
    await expect(fallback).toBeVisible();
    const fallbackBox = await fallback.boundingBox();
    expect(fallbackBox).not.toBeNull();
    expect(fallbackBox!.height).toBeLessThanOrEqual(16);

    // Metadata sits right under the excerpt instead of at the bottom of a huge
    // empty gap, while the fixed-height card frame still stays intact.
    const excerptBox = await page.getByTestId("triage-excerpt").boundingBox();
    const metaBox = await page.getByTestId("triage-meta").boundingBox();
    expect(excerptBox).not.toBeNull();
    expect(metaBox).not.toBeNull();
    expect(metaBox!.y - (excerptBox!.y + excerptBox!.height)).toBeLessThanOrEqual(32);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("pins the action bar for short and tall cards and stacks the real next story", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    // Override the topics after the shared fixture: tech-1 stays tiny while
    // every other story gets a long headline and excerpt.
    await page.route("**/data/topics/*.json", (route) => {
      const id = route.request().url().endsWith("/science.json") ? "science" : "tech";
      const base = CATALOG_TOPICS[id];
      return route.fulfill({
        json: {
          ...base,
          articles: base.articles.map((article) =>
            article.id === "tech-1"
              ? { ...article, title: "Short", excerpt: "One line." }
              : {
                  ...article,
                  title: "A very long headline that wraps across several card lines ".repeat(4).trim(),
                  excerpt: "A long standfirst that wraps through several lines ".repeat(8).trim(),
                }
          ),
        },
      });
    });

    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);
    await page.getByTestId("open-triage").click();
    await expect(page.getByTestId("triage-deck")).toBeVisible();
    await expect(page.getByTestId("triage-card")).toHaveAttribute("data-story-id", "tech-1");

    const card = page.getByTestId("triage-card");
    const nextCard = page.getByTestId("triage-next-card");
    await expect(nextCard).toBeVisible();
    const shortBox = await card.boundingBox();
    const shortNextBox = await nextCard.boundingBox();
    const shortLaterY = (await page.getByTestId("triage-later").boundingBox())!.y;
    expect(shortBox).not.toBeNull();
    expect(shortNextBox).not.toBeNull();
    expect(
      shortNextBox!.y + shortNextBox!.height,
      "the next-story stack must never extend below the active card"
    ).toBeLessThanOrEqual(shortBox!.y + shortBox!.height + 0.5);

    // Advance to a tall story; the pinned action bar must not move a pixel.
    await page.getByTestId("triage-skip").click();
    await expect(page.getByTestId("triage-count")).toHaveAttribute("data-count", "3");
    await expect(card).not.toHaveAttribute("data-story-id", "tech-1");
    await expect(page.getByTestId("triage-headline")).toContainText(
      "A very long headline"
    );
    const tallBox = await card.boundingBox();
    const tallNextBox = await page.getByTestId("triage-next-card").boundingBox();
    const tallLaterY = (await page.getByTestId("triage-later").boundingBox())!.y;
    expect(tallBox).not.toBeNull();
    expect(tallNextBox).not.toBeNull();
    expect(Math.abs(tallLaterY - shortLaterY)).toBeLessThan(1);
    expect(Math.abs(tallBox!.height - shortBox!.height)).toBeLessThan(1);
    expect(
      tallNextBox!.y + tallNextBox!.height,
      "the next-story stack must stay inside the card frame"
    ).toBeLessThanOrEqual(tallBox!.y + tallBox!.height + 0.5);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("keeps sorting, reading and history working with the network off", async ({
    page,
    context,
  }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    // Everything the deck needs is already on the device.
    const requests: string[] = [];
    page.on("request", (request) => requests.push(request.url()));
    await context.setOffline(true);

    await page.getByTestId("open-triage").click();
    await expect(page.getByTestId("triage-deck")).toBeVisible();
    await expect(page.getByTestId("triage-count")).toHaveAttribute("data-count", "4");

    const storyId = await page.getByTestId("triage-card").getAttribute("data-story-id");
    expect(storyId).toBeTruthy();
    await page.getByTestId("triage-skip").click();
    await expect(page.getByTestId("triage-count")).toHaveAttribute("data-count", "3");
    await expect
      .poll(async () => (await readStoredStatuses(page))[storyId!])
      .toBe("skipped");

    // The deck's reader still opens and Back returns to the card offline.
    const nextId = await page.getByTestId("triage-card").getAttribute("data-story-id");
    await page.getByTestId("triage-card").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect(page.getByTestId("triage-card")).toHaveAttribute("data-story-id", nextId!);

    await page.getByTestId("triage-close").click();
    await expect(page.getByTestId("triage-deck")).toHaveCount(0);
    await expect(page.getByTestId("cover-story")).toBeVisible();

    // No catalog/chapter request was made by the sorting pass or the stacked reader.
    expect(requests.filter((url) => /\/data\/(index|topics)/.test(url))).toEqual([]);

    await expectNoHorizontalOverflow(page);
    // Offline image requests may fail and collapse to the fallback frame.
    expectNoErrors(errors, {
      allowConsole: [/Failed to load resource/i, /ERR_INTERNET_DISCONNECTED/i],
    });
  });
});

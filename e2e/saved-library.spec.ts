import { expect, test, type Page } from "@playwright/test";
import {
  downloadForFlight,
  mockCatalog,
  packAndOpenMagazine,
  toggleSimulatedOffline,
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
 * T6a — the Saved library.
 *
 * Every test runs on BOTH viewports (`mobile` 390x844 and `desktop` 1280x800).
 * The service worker is blocked so `page.route` can serve the mocked catalog,
 * while IndexedDB and Cache Storage stay real.
 *
 * The shared fixture always packs `tech story 1`, `science story 1`, `tech
 * story 2`, so the cover story is `tech story 1` and its in-body link points at
 * `https://example.com/report/tech/1`.
 */

test.use({ serviceWorkers: "block" });

async function openPackedEdition(page: Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
}

async function openSavedTab(page: Page): Promise<void> {
  await primaryNav(page).getByRole("button", { name: "Saved" }).click();
  await expect(page.getByTestId("reading-stats")).toBeVisible();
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

/** T18b-b: privacy moved into the header's ⚙ sheet. */
async function openSettingsSheet(page: Page): Promise<void> {
  await page.getByTestId("open-settings").click();
  await expect(page.getByTestId("settings-modal")).toBeVisible();
}

/** Wait for the newest `saved_filter_changed` receipt to name this pill. */
async function waitForFilterEvent(page: Page, filter: string): Promise<void> {
  await expect
    .poll(async () => {
      const rows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
      return rows
        .filter((row) => row.name === "saved_filter_changed")
        .at(-1)?.props.filter;
    })
    .toBe(filter);
}

test.describe("saved library", () => {
  test("lists bookmarked stories, reopens one in the reader and forgets it", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    // Bookmark the cover story from the cabin reader.
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await page.getByTestId("reader-bookmark").click();
    await expect(page.getByTestId("reader-bookmark")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    await openSavedTab(page);

    const saved = page.getByTestId("saved-story-tech-1");
    await expect(saved).toBeVisible();
    await expect(saved).toContainText("tech story 1");
    await expect(saved).toContainText("Ars Technica");
    await expect(saved).toContainText("14 min read");

    const opened = await waitForAnalyticsEvent(page, "saved_opened");
    expect(opened.props).toMatchObject({ bookmarks: 1, links: 0 });

    // The chevron is vertically centered with the row's trash control.
    const chevronBox = await page.getByTestId("saved-chevron-tech-1").boundingBox();
    const removeBox = await page.getByTestId("unbookmark-tech-1").boundingBox();
    expect(chevronBox).not.toBeNull();
    expect(removeBox).not.toBeNull();
    expect(
      Math.abs(
        chevronBox!.y +
          chevronBox!.height / 2 -
          (removeBox!.y + removeBox!.height / 2)
      )
    ).toBeLessThanOrEqual(1);

    // A saved story reopens without going back through the cover.
    await page.getByTestId("open-saved-tech-1").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await expect(page.getByTestId("reader-title")).toHaveText("tech story 1");
    await expect(page.getByTestId("reader-bookmark")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("reader-back").click();

    // Forget it: the library empties and says so.
    await page.getByTestId("unbookmark-tech-1").click();
    await expect(page.getByTestId("saved-story-tech-1")).toHaveCount(0);
    await expect(page.getByTestId("saved-bookmarks-empty")).toContainText("Nothing saved yet");

    const removed = await waitForAnalyticsEvent(page, "saved_bookmark_removed");
    expect(removed.props).toMatchObject({ topicId: "tech" });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("collects Read After Landing links and lets the traveller clear them", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // Pack on Wi-Fi (auto-opening Read), then fly.
    await downloadForFlight(page);
    // T18b-c: the simulator now lives in the ⚙ sheet's Diagnostics section.
    await toggleSimulatedOffline(page);
    await expect(page.getByTestId("offline-banner")).toBeVisible();
    await expect(page.getByTestId("cover-story")).toBeVisible();

    // Two links from two stories, both caught while offline.
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await page.getByTestId("reader-body").getByRole("link", { name: "Read the full report" }).click();
    await expect(page.getByTestId("reader-toast")).toHaveText("Saved for later");

    await page.getByTestId("reader-next").click();
    await expect(page.getByTestId("reader-title")).toHaveText("science story 1");
    await page.getByTestId("reader-body").getByRole("link", { name: "Read the full report" }).click();
    await expect(page.getByTestId("reader-toast")).toHaveText("Saved for later");

    // Tapping a link scrolls the column down, which hides the bar: scroll back
    // up so it returns before closing (same behaviour the traveller sees).
    await page.getByTestId("reader-scroll").evaluate((element) => {
      element.scrollTop = 0;
      element.dispatchEvent(new Event("scroll"));
    });
    await expect(page.getByTestId("reader-back")).toBeInViewport();
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    await openSavedTab(page);

    await expect(page.getByTestId("queued-links").locator("li")).toHaveCount(2);
    await expect(page.getByTestId("queued-links")).toContainText("Read the full report");
    // The host is shown, never a full URL with a path or query.
    await expect(page.getByTestId("queued-links")).toContainText("example.com");
    await expect(page.getByTestId("queued-links")).not.toContainText("/report/");

    const [first] = await page
      .getByTestId("queued-links")
      .locator("li")
      .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-testid")));
    const firstId = String(first).replace("queued-link-", "");

    await page.getByTestId(`remove-link-${firstId}`).click();
    await expect(page.getByTestId("queued-links").locator("li")).toHaveCount(1);

    const dropped = await waitForAnalyticsEvent(page, "queued_link_removed");
    expect(dropped.props).toMatchObject({ host: "example.com" });
    expect(JSON.stringify(dropped.props)).not.toContain("/report/");

    // Clear all is destructive, so it asks once before wiping the queue.
    await page.getByTestId("clear-links").click();
    await expect(page.getByTestId("clear-links")).toHaveText("Confirm clear?");
    await expect(page.getByTestId("queued-links").locator("li")).toHaveCount(1);

    await page.getByTestId("clear-links").click();
    await expect(page.getByTestId("queued-links")).toHaveCount(0);
    await expect(page.getByTestId("queued-links-empty")).toBeVisible();

    const cleared = await waitForAnalyticsEvent(page, "queued_links_cleared");
    expect(cleared.props).toMatchObject({ count: 1 });

    // The queue really is gone from the device.
    await expect
      .poll(async () => ((await readTable(page, "queuedLinks")) ?? []).length)
      .toBe(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("opens a saved Read After Landing link only when the radios are on", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // Pack on Wi-Fi (auto-opening Read), then fly: the in-body link is caught
    // by the reader.
    await downloadForFlight(page);
    // T18b-c: the simulator now lives in the ⚙ sheet's Diagnostics section.
    await toggleSimulatedOffline(page);
    await expect(page.getByTestId("offline-banner")).toBeVisible();
    await expect(page.getByTestId("cover-story")).toBeVisible();

    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await page.getByTestId("reader-body").getByRole("link", { name: "Read the full report" }).click();
    await expect(page.getByTestId("reader-toast")).toHaveText("Saved for later");

    await page.getByTestId("reader-scroll").evaluate((element) => {
      element.scrollTop = 0;
      element.dispatchEvent(new Event("scroll"));
    });
    await expect(page.getByTestId("reader-back")).toBeInViewport();
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    await openSavedTab(page);

    const [first] = await page
      .getByTestId("queued-links")
      .locator("li")
      .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-testid")));
    const linkId = String(first).replace("queued-link-", "");
    const link = page.getByTestId(`open-link-${linkId}`);

    // A real anchor with a real http(s) URL — not a div with a click handler.
    await expect(link).toHaveAttribute("href", "https://example.com/report/tech/1");
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", /noopener/);
    await expect(link).toHaveAttribute("rel", /noreferrer/);

    // Tapped in the air it answers politely instead of navigating to an error page.
    const offlinePopup = page.waitForEvent("popup", { timeout: 1_500 }).catch(() => null);
    await link.click();
    expect(await offlinePopup, "an offline tap must not open a new tab").toBeNull();
    await expect(page.getByTestId("link-status")).toContainText("still in the air");
    await expect(page.getByTestId(`queued-link-${linkId}`)).toBeVisible();

    // Land: switch the simulation off, and the polite line goes away by itself.
    await primaryNav(page).getByRole("button", { name: "Preflight" }).click();
    // T18b-c: back on the boarding card, the ⚙ sheet still owns the simulator.
    await toggleSimulatedOffline(page);
    await expect(page.getByTestId("offline-banner")).toHaveCount(0);

    // The destination is stubbed: this proves navigation, not the network.
    await page.context().route("https://example.com/**", (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: "<h1>Landed</h1>" })
    );

    await openSavedTab(page);
    await expect(page.getByTestId("link-status")).toHaveCount(0);

    const [popup] = await Promise.all([page.waitForEvent("popup"), link.click()]);
    await popup.waitForLoadState("domcontentloaded");
    expect(popup.url()).toBe("https://example.com/report/tech/1");
    await popup.close();

    // Analytics keeps the host only — never the path or query.
    const opened = await waitForAnalyticsEvent(page, "saved_link_opened");
    expect(opened.props).toMatchObject({ host: "example.com" });
    expect(JSON.stringify(opened.props)).not.toContain("/report/");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("saves a link once, names its story, and keeps links and highlights under their own filters", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await openPackedEdition(page);

    // One highlight from before titles were stored, on a story that will leave,
    // and two old copies of one link.
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const open = indexedDB.open("preflight-db");
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const tx = open.result.transaction(["highlights", "queuedLinks"], "readwrite");
            tx.objectStore("highlights").add({
              articleId: "science-1",
              text: "An older passage.",
              createdAt: 1,
            });
            for (const savedAt of [1, 2]) {
              tx.objectStore("queuedLinks").add({
                url: "https://example.org/old",
                title: "old link",
                fromArticleId: "science-1",
                savedAt,
              });
            }
            tx.oncomplete = () => {
              open.result.close();
              resolve();
            };
          };
        })
    );

    await toggleSimulatedOffline(page);
    await page.getByTestId("open-cover-story").click();
    const link = page
      .getByTestId("reader-body")
      .getByRole("link", { name: "Read the full report" });
    await link.click();
    await expect(page.getByTestId("reader-toast")).toHaveText("Saved for later");
    await link.click();
    await expect(page.getByTestId("reader-toast")).toHaveText("Already saved for later");
    await page.goBack();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    await openSavedTab(page);
    const links = page.getByTestId("queued-links");
    await expect(links.locator("li")).toHaveCount(2);
    await expect(links).toContainText("From tech story 1");
    await expect(links).toContainText("From science story 1");
    await expect(page.getByTestId("saved-filter-all")).toHaveText("All Saved (3)");
    await expect(page.getByTestId("reading-stats")).toContainText("only as anonymous counts");

    await page.getByTestId("saved-filter-links").click();
    await expect(page.getByTestId("saved-filter-links")).toHaveText("Links (2)");
    await expect(links.locator("li")).toHaveCount(2);
    await expect(page.locator('[data-testid^="saved-highlight-"]')).toHaveCount(0);
    await waitForFilterEvent(page, "links");

    await page.getByTestId("saved-filter-highlights").click();
    await expect(page.getByTestId("saved-filter-highlights")).toHaveText("Highlights (1)");
    await expect(page.locator('[data-testid^="saved-highlight-"]')).toHaveCount(1);
    await expect(links).toHaveCount(0);
    await expectNoHorizontalOverflow(page);

    // Removing the downloaded stories must not take the names with them.
    await openSettingsSheet(page);
    await page.getByTestId("clear-edition").click();
    await page.getByTestId("clear-edition").click();
    await expect.poll(async () => (await readTable(page, "articleContent"))?.length).toBe(0);
    await page.goBack();
    await openSavedTab(page);
    await page.getByTestId("saved-filter-all").click();
    await expect(page.locator('[data-testid^="saved-highlight-"]')).toContainText(
      "From science story 1 · Quanta"
    );
    await expect(links).toContainText("From science story 1");

    // Removing the link takes both old copies.
    await links.locator("li").filter({ hasText: "old link" }).getByRole("button").click();
    await expect(links.locator("li")).toHaveCount(1);
    await expect.poll(async () => (await readTable(page, "queuedLinks"))?.length).toBe(1);
    expectNoErrors(errors);
  });

  test("filters saved stories with pills, restores a skipped story and works offline", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    // One bookmark, one finished story, one "Later" and one skipped story.
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await page.getByTestId("reader-bookmark").click();
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await page.getByTestId("mark-read-science-1").click();
    await expect(page.getByTestId("mark-read-science-1")).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    await page.evaluate(() => {
      localStorage.setItem(
        "preflight:triage",
        JSON.stringify({
          version: 1,
          statuses: { "tech-2": "later", "science-2": "skipped" },
          undo: [],
        })
      );
    });

    // Fly first: every pill must work with the radios off and no network.
    await toggleSimulatedOffline(page);
    await expect(page.getByTestId("offline-banner")).toBeVisible();

    const requests: string[] = [];
    page.on("request", (request) => requests.push(request.url()));

    await openSavedTab(page);

    // Default pill is All Saved with live counts and the Later section visible.
    await expect(page.getByTestId("saved-filter-all")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("saved-filter-all")).toHaveText("All Saved (2)");
    await expect(page.getByTestId("saved-filter-later")).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId("saved-filter-later")).toHaveText("Later (1)");
    await expect(page.getByTestId("saved-filter-bookmarks")).toHaveText("Bookmarks (1)");
    await expect(page.getByTestId("saved-filter-read")).toHaveText("Read (1)");
    await expect(page.getByTestId("saved-filter-skipped")).toHaveText("Skipped (1)");
    await expect(page.getByTestId("saved-bookmarks")).toContainText("tech story 1");

    // The mobile filter rail fades its clipped right edge and steps aside once
    // the last pill is scrolled into view.
    const savedRail = page.getByTestId("saved-filters");
    const savedRailClips = await savedRail.evaluate((rail) => {
      const last = rail.lastElementChild;
      return (
        last instanceof HTMLElement &&
        last.getBoundingClientRect().right > rail.getBoundingClientRect().right + 0.5
      );
    });
    if (savedRailClips) {
      await expect(page.getByTestId("saved-filters-fade")).toBeVisible();
      await savedRail.evaluate((rail) => {
        rail.scrollLeft = rail.scrollWidth;
        rail.dispatchEvent(new Event("scroll"));
      });
      await expect(page.getByTestId("saved-filters-fade")).toHaveCount(0);
    }
    await expect(page.getByTestId("saved-highlights-empty")).toBeVisible();
    await expect(page.getByTestId("queued-links-empty")).toBeVisible();
    await expect(page.getByTestId("saved-later")).toContainText("tech story 2");
    await expect(page.getByTestId("saved-read")).toHaveCount(0);
    await expect(page.getByTestId("saved-skipped")).toHaveCount(0);

    for (const pill of ["all", "later", "bookmarks", "highlights", "links", "read", "skipped"]) {
      const box = await page.getByTestId(`saved-filter-${pill}`).boundingBox();
      expect(box, `${pill} pill should have a box`).not.toBeNull();
      expect(box!.height, `${pill} pill height`).toBeGreaterThanOrEqual(44);
      expect(box!.width, `${pill} pill width`).toBeGreaterThanOrEqual(44);
    }

    // Later shows only the triaged "later" story.
    await page.getByTestId("saved-filter-later").click();
    await expect(page.getByTestId("saved-filter-later")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("saved-later-story-tech-2")).toContainText("tech story 2");
    await expect(page.getByTestId("saved-later-story-tech-2")).toContainText("Ars Technica");
    await expect(page.getByTestId("saved-bookmarks")).toHaveCount(0);
    await expect(page.getByTestId("saved-highlights-empty")).toHaveCount(0);
    await expect(page.getByTestId("queued-links-empty")).toHaveCount(0);
    await waitForFilterEvent(page, "later");

    // Bookmarks narrows to the pinned story.
    await page.getByTestId("saved-filter-bookmarks").click();
    await expect(page.getByTestId("saved-bookmarks")).toContainText("tech story 1");
    await expect(page.getByTestId("saved-later")).toHaveCount(0);
    await waitForFilterEvent(page, "bookmarks");

    // Read lists the finished story.
    await page.getByTestId("saved-filter-read").click();
    await expect(page.getByTestId("saved-read-story-science-1")).toContainText(
      "science story 1"
    );
    await expect(page.getByTestId("saved-read-story-science-1")).toContainText("Quanta");
    await expect(page.getByTestId("saved-bookmarks")).toHaveCount(0);
    await waitForFilterEvent(page, "read");

    // Skipped lists the skipped story and restores it in one tap.
    await page.getByTestId("saved-filter-skipped").click();
    await expect(page.getByTestId("saved-skipped-story-science-2")).toContainText(
      "science story 2"
    );
    const restore = page.getByTestId("restore-skipped-science-2");
    const restoreBox = await restore.boundingBox();
    expect(restoreBox, "Restore should have a box").not.toBeNull();
    expect(restoreBox!.height, "Restore height").toBeGreaterThanOrEqual(44);
    const skippedChevronBox = await page
      .getByTestId("saved-skipped-chevron-science-2")
      .boundingBox();
    expect(skippedChevronBox).not.toBeNull();
    expect(
      Math.abs(
        skippedChevronBox!.y +
          skippedChevronBox!.height / 2 -
          (restoreBox!.y + restoreBox!.height / 2)
      )
    ).toBeLessThanOrEqual(1);
    await restore.click();
    await expect(page.getByTestId("saved-skipped-story-science-2")).toHaveCount(0);
    await expect(page.getByTestId("saved-skipped-empty")).toBeVisible();
    const restored = await waitForAnalyticsEvent(page, "saved_skipped_restored");
    expect(restored.props).toMatchObject({ topicId: "science" });

    // The restored story left triage storage while the "later" one stayed.
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const raw = localStorage.getItem("preflight:triage");
          if (!raw) return {};
          try {
            return JSON.parse(raw).statuses ?? {};
          } catch {
            return {};
          }
        })
      )
      .toEqual({ "tech-2": "later" });

    await expectNoHorizontalOverflow(page);

    // Browser Back leaves the Saved tab cleanly and keeps the bottom nav in sync.
    await page.goBack();
    await expect(primaryNav(page).getByRole("button", { name: "Read" })).toHaveAttribute(
      "aria-current",
      "page"
    );

    expect(requests, "the Saved tab must make zero network requests").toEqual([]);
    expectNoErrors(errors);
  });

  test("shows a fade on a clipped length rail and fills the theme picker track evenly", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    const lengthRail = page.getByTestId("length-filter");
    await expect(lengthRail).toBeVisible();
    const lengthMetrics = await lengthRail.evaluate((rail) => {
      const last = rail.lastElementChild;
      return {
        lastRight: last instanceof HTMLElement ? last.getBoundingClientRect().right : null,
        railRight: rail.getBoundingClientRect().right,
      };
    });
    const clipped =
      lengthMetrics.lastRight !== null &&
      lengthMetrics.lastRight > lengthMetrics.railRight + 0.5;
    if (clipped) {
      await expect(page.getByTestId("length-filter-fade")).toBeVisible();
    } else {
      await expect(page.getByTestId("length-filter-fade")).toHaveCount(0);
    }
    // The word beside the choices stays whole while they scroll.
    const lengthLabel = page.getByTestId("length-label");
    await lengthLabel.scrollIntoViewIfNeeded();
    await lengthRail.evaluate((rail) => rail.scrollTo({ left: rail.scrollWidth }));
    await expect(lengthLabel).toBeInViewport({ ratio: 1 });

    await openSettingsSheet(page);
    const dialog = page.getByTestId("settings-modal");
    const group = dialog.getByRole("group", { name: "Reading theme" });
    const groupBox = await group.boundingBox();
    expect(groupBox).not.toBeNull();
    const boxes = await Promise.all(
      [0, 1, 2].map(async (index) => {
        const box = await group.getByRole("button").nth(index).boundingBox();
        expect(box).not.toBeNull();
        return box!;
      })
    );
    for (const box of boxes) {
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(44);
    }
    if (test.info().project.name === "mobile") {
      // On a 390px phone the segmented track stretches across the sheet and
      // all three buttons share its width evenly.
      const widths = boxes.map((box) => box.width);
      expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
      expect(groupBox!.width).toBeGreaterThanOrEqual(280);
    }

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("right-swiped Later stories show on EditionHome and in Saved", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);
    await page.getByTestId("open-triage").click();
    await expect(page.getByTestId("triage-deck")).toBeVisible();

    const card = page.getByTestId("triage-card");
    const firstId = await card.getAttribute("data-story-id");
    expect(firstId).toBeTruthy();
    await dragCard(page, 130);
    await expect(page.getByTestId("triage-count")).toHaveAttribute("data-count", "3");
    await expect(page.getByTestId("triage-toast")).toHaveText("Saved to Later");

    const secondId = await card.getAttribute("data-story-id");
    expect(secondId).toBeTruthy();
    expect(secondId).not.toBe(firstId);
    await dragCard(page, 130);
    await expect(page.getByTestId("triage-count")).toHaveAttribute("data-count", "2");

    await page.getByTestId("triage-close").click();
    await expect(page.getByTestId("triage-deck")).toHaveCount(0);

    // Both the cover and a list card carry a compact Later pill.
    await expect(page.getByTestId(`later-badge-${firstId!}`)).toBeVisible();
    await expect(page.getByTestId(`later-badge-${secondId!}`)).toBeVisible();
    await expect(page.getByTestId(`story-${secondId!}`)).toHaveAttribute("data-later", "true");

    await openSavedTab(page);
    await expect(page.getByTestId("saved-filter-all")).toContainText("All Saved (2)");
    await expect(page.getByTestId("saved-filter-later")).toContainText("Later (2)");
    await expect(page.getByTestId("saved-later").locator("li")).toHaveCount(2);
    await page.getByTestId("saved-filter-later").click();
    await expect(page.getByTestId("saved-filter-later")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("saved-later")).toContainText("tech story 1");
    await expect(page.getByTestId("saved-later")).toContainText(`story 1`);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("Clear skipped takes two taps and leaves later stories alone", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);
    await page.evaluate(() => {
      localStorage.setItem(
        "preflight:triage",
        JSON.stringify({
          version: 1,
          statuses: {
            "tech-2": "skipped",
            "science-2": "skipped",
            "science-1": "later",
          },
          undo: [],
        })
      );
    });

    await toggleSimulatedOffline(page);
    await expect(page.getByTestId("offline-banner")).toBeVisible();

    const requests: string[] = [];
    page.on("request", (request) => requests.push(request.url()));

    await openSavedTab(page);
    await page.getByTestId("saved-filter-skipped").click();
    await expect(page.getByTestId("saved-skipped").locator("li")).toHaveCount(2);
    await expect(page.getByTestId("clear-skipped")).toHaveText("Clear skipped");

    // First tap only arms the confirmation; nothing is deleted yet.
    await page.getByTestId("clear-skipped").click();
    await expect(page.getByTestId("clear-skipped")).toHaveText("Confirm clear?");
    await expect(page.getByTestId("clear-skipped-cancel")).toBeVisible();
    await expect(page.getByTestId("saved-skipped").locator("li")).toHaveCount(2);

    const clearedBefore = (
      (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? []
    ).filter((row) => row.name === "triage_skipped_cleared").length;

    // Cancel disarms it and leaves both rows in place.
    await page.getByTestId("clear-skipped-cancel").click();
    await expect(page.getByTestId("clear-skipped")).toHaveText("Clear skipped");
    await expect(page.getByTestId("saved-skipped").locator("li")).toHaveCount(2);

    // Two taps really clear skipped stories.
    await page.getByTestId("clear-skipped").click();
    await expect(page.getByTestId("clear-skipped")).toHaveText("Confirm clear?");
    await page.getByTestId("clear-skipped").click();
    await expect(page.getByTestId("saved-skipped")).toHaveCount(0);
    await expect(page.getByTestId("saved-skipped-empty")).toBeVisible();

    const cleared = await waitForAnalyticsEvent(page, "triage_skipped_cleared");
    expect(cleared.props).toMatchObject({ cleared: 2 });
    const clearedAfter = (
      (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? []
    ).filter((row) => row.name === "triage_skipped_cleared").length;
    expect(clearedAfter).toBe(clearedBefore + 1);

    // Only the skipped statuses were dropped; "later" stays.
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const raw = localStorage.getItem("preflight:triage");
          if (!raw) return {};
          try {
            return JSON.parse(raw).statuses ?? {};
          } catch {
            return {};
          }
        })
      )
      .toEqual({ "science-1": "later" });

    await page.getByTestId("saved-filter-later").click();
    await expect(page.getByTestId("saved-later-story-science-1")).toBeVisible();

    expect(requests, "Clear skipped must make zero network requests").toEqual([]);
    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("shows on-device reading stats and honours the analytics opt-out", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    // One real reading moment: open the cover story, then leave it.
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await page.getByTestId("reader-back").click();

    await openSavedTab(page);

    await expect(page.getByTestId("stats-stories")).toHaveText("1");
    await expect(page.getByTestId("stats-days")).toHaveText("1");

    // An opened-but-unfinished story teaches no pace, so the card says so
    // instead of inventing a number (T13b-a).
    await expect(page.getByTestId("stats-pace")).toHaveText("Measuring");
    await expect(page.getByTestId("stats-finished")).toHaveText("0");

    // T18b-b: the analytics switch and its explainer moved into the ⚙ sheet.
    await openSettingsSheet(page);
    const optOut = page.getByTestId("settings-modal").getByTestId("analytics-optout");
    await expect(optOut).toHaveAttribute("aria-checked", "true");

    // Turning tracking off is itself recorded, then nothing new is queued.
    await optOut.click();
    await expect(optOut).toHaveAttribute("aria-checked", "false");

    const changed = await waitForAnalyticsEvent(page, "analytics_optout_changed");
    expect(changed.props).toMatchObject({ optedOut: true });

    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-modal")).toHaveCount(0);

    const before = ((await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? []).length;
    await page.getByTestId("theme-cycle").click();
    await page.waitForTimeout(300);
    const after = ((await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? []).length;
    expect(after, "no events may be queued while opted out").toBe(before);

    // The choice survives a reload — opt-out must never be a session-only thing.
    await page.reload({ waitUntil: "domcontentloaded" });
    await openSavedTab(page);
    await openSettingsSheet(page);
    await expect(page.getByTestId("analytics-optout")).toHaveAttribute("aria-checked", "false");

    // And it can be turned back on.
    await page.getByTestId("analytics-optout").click();
    await expect(page.getByTestId("analytics-optout")).toHaveAttribute("aria-checked", "true");

    await expect
      .poll(async () => {
        const rows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
        return rows.filter((row) => row.name === "analytics_optout_changed").at(-1)?.props
          .optedOut;
      })
      .toBe(false);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

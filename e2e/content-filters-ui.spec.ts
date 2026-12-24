import { expect, test, type Page } from "@playwright/test";
import {
  mockCatalog,
  packAndOpenMagazine,
  waitForBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  readTable,
  watchForErrors,
  type AnalyticsEventRow,
} from "./support/harness";

/**
 * v2.2b — Content Filters UI.
 *
 * Settings owns the Blocked Words chip input and Muted Sources list, while the
 * Edition cover/list, search and Triage deck all obey the same local filters
 * instantly and offline. A subtle "X hidden by filters" notice links back to
 * Settings, and an all-hidden edition shows a recovery card instead of End of
 * Edition. Runs on BOTH viewports: mobile (390x844) and desktop (1280x800).
 */

test.use({ serviceWorkers: "block" });

const FILTERS_KEY = "preflight:contentFilters";

async function openPackedEdition(page: Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
}

async function openFilters(page: Page) {
  await page.getByTestId("open-settings").click();
  const dialog = page.getByTestId("settings-modal");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Content Filters" })).toBeVisible();
  return dialog;
}

async function filterEvents(page: Page): Promise<AnalyticsEventRow[]> {
  const rows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
  return rows.filter((row) => row.name === "content_filter_changed");
}

async function waitForFilterEvent(
  page: Page,
  expectedCount: number,
  props: Record<string, string | number>
): Promise<AnalyticsEventRow> {
  let match: AnalyticsEventRow | undefined;

  await expect
    .poll(
      async () => {
        const rows = await filterEvents(page);
        match = rows.at(-1);
        return rows.length === expectedCount && Boolean(match);
      },
      { message: `content_filter_changed #${expectedCount} should be queued` }
    )
    .toBe(true);

  expect(match!.props).toEqual(props);
  return match!;
}

test.describe("content filters UI", () => {
  test("Settings adds/removes blocked words and mutes/unmutes sources with count-only events", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await openPackedEdition(page);

    const dialog = await openFilters(page);
    await expect(dialog.getByTestId("settings-content-filters")).toBeVisible();
    await expect(dialog.getByTestId("filters-hidden-count")).toContainText(
      "No stories hidden by your filters"
    );
    await expect(dialog.getByTestId("blocked-words-empty")).toBeVisible();

    // Add a blocked word: chip appears, draft clears, hidden count updates.
    const input = dialog.getByTestId("blocked-word-input");
    await input.fill("battery");
    await dialog.getByTestId("blocked-word-add").click();
    await expect(input).toHaveValue("");
    const chip = dialog.getByTestId("blocked-word-chip");
    await expect(chip).toHaveCount(1);
    await expect(chip).toContainText("battery");
    await expect(dialog.getByTestId("filters-hidden-count")).toContainText(
      "2 stories hidden by your filters"
    );

    // The add button, chip and text floor remain thumb/eye friendly.
    const addBox = await dialog.getByTestId("blocked-word-add").boundingBox();
    expect(addBox!.height).toBeGreaterThanOrEqual(44);
    const chipBox = await chip.boundingBox();
    expect(chipBox!.height).toBeGreaterThanOrEqual(44);
    const countSize = await dialog
      .getByTestId("filters-hidden-count")
      .evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
    expect(countSize).toBeGreaterThanOrEqual(12);

    // Counts + fixed action only — never the blocked word itself.
    const added = await waitForFilterEvent(page, 1, {
      action: "word_added",
      blockedWords: 1,
      mutedSources: 0,
      hidden: 2,
    });
    expect(JSON.stringify(added.props)).not.toContain("battery");

    // One tap on the chip removes it and restores the stories.
    await chip.click();
    await expect(dialog.getByTestId("blocked-word-chip")).toHaveCount(0);
    await expect(dialog.getByTestId("filters-hidden-count")).toContainText(
      "No stories hidden by your filters"
    );
    await waitForFilterEvent(page, 2, {
      action: "word_removed",
      blockedWords: 0,
      mutedSources: 0,
      hidden: 0,
    });

    // Mute one of the edition's publishers from the source list.
    await expect(dialog.getByTestId("edition-sources-list")).toContainText("Ars Technica");
    await dialog.getByRole("button", { name: "Mute Ars Technica", exact: true }).click();
    const mutedRow = dialog.getByTestId("muted-source-row");
    await expect(mutedRow).toHaveCount(1);
    await expect(mutedRow).toContainText("Ars Technica");
    await expect(dialog.getByTestId("filters-hidden-count")).toContainText(
      "2 stories hidden by your filters"
    );
    const muted = await waitForFilterEvent(page, 3, {
      action: "source_muted",
      blockedWords: 0,
      mutedSources: 1,
      hidden: 2,
    });
    expect(JSON.stringify(muted.props)).not.toContain("ars");
    expect(JSON.stringify(muted.props)).not.toContain("technica");

    // Persisted locally under the namespaced key, and offline-safe.
    expect(await page.evaluate((key) => localStorage.getItem(key), FILTERS_KEY)).toBe(
      JSON.stringify({ blockedWords: [], mutedSources: ["ars technica"] })
    );

    // One tap on Unmute brings the publisher back.
    const unmute = dialog.getByTestId("unmute-source");
    const unmuteBox = await unmute.boundingBox();
    expect(unmuteBox!.height).toBeGreaterThanOrEqual(44);
    await unmute.click();
    await expect(dialog.getByTestId("muted-sources-empty")).toBeVisible();
    await expect(dialog.getByTestId("filters-hidden-count")).toContainText(
      "No stories hidden by your filters"
    );
    await waitForFilterEvent(page, 4, {
      action: "source_unmuted",
      blockedWords: 0,
      mutedSources: 0,
      hidden: 0,
    });

    // Browser/Android Back closes Settings and keeps the Read tab active.
    await page.goBack();
    await expect(page.getByTestId("settings-modal")).toHaveCount(0);
    await expect(page).toHaveURL(/#read$/);
    await expect(primaryNav(page).getByRole("button", { name: "Read" })).toHaveAttribute(
      "aria-current",
      "page"
    );

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("filters hide stories from cover, list and Triage deck, then recover when everything is hidden", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await openPackedEdition(page);

    // Hide the two stories whose excerpts mention "battery".
    let dialog = await openFilters(page);
    await expect(dialog.getByTestId("filters-hidden-count")).toContainText(
      "No stories hidden by your filters"
    );
    await dialog.getByTestId("blocked-word-input").fill("battery");
    await dialog.getByTestId("blocked-word-add").click();
    await expect(dialog.getByTestId("filters-hidden-count")).toContainText(
      "2 stories hidden by your filters"
    );

    await page.goBack();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(/#read$/);

    // The subtle notice links to Settings, and cover/list/counts obey filters.
    await expect(page.getByTestId("filters-hidden-notice")).toContainText(
      "2 hidden by filters"
    );
    await expect(page.getByTestId("edition-summary")).toContainText("2 stories");
    await expect(page.getByTestId("cover-title")).toHaveText("tech story 2");
    await expect(page.getByTestId("story-list")).toContainText("science story 2");
    await expect(page.getByTestId("story-list")).not.toContainText("story 1");

    // The Triage pill and deck queue skip the filtered stories too.
    const triagePill = page.getByTestId("open-triage");
    await expect(triagePill).toHaveAttribute("data-count", "2");
    await triagePill.click();
    await expect(page.getByTestId("triage-deck")).toBeVisible();
    await expect(page.getByTestId("triage-count")).toHaveAttribute("data-count", "2");
    await expect(page.getByTestId("triage-hidden-notice")).toContainText(
      "2 hidden by filters"
    );
    await expect(page.getByTestId("triage-headline")).not.toContainText("story 1");

    await page.goBack();
    await expect(page.getByTestId("triage-deck")).toHaveCount(0);
    await expect(page.getByTestId("cover-story")).toBeVisible();

    // The notice opens Settings over the edition.
    await page.getByTestId("open-content-filters").click();
    dialog = page.getByTestId("settings-modal");
    await expect(dialog).toBeVisible();
    await expect(page).toHaveURL(/#read~preflightSettings$/);

    // Add a word that matches all four headlines.
    await dialog.getByTestId("blocked-word-input").fill("story");
    await dialog.getByTestId("blocked-word-add").click();
    await expect(dialog.getByTestId("filters-hidden-count")).toContainText(
      "4 stories hidden by your filters"
    );

    // Back reveals the all-hidden recovery instead of End of Edition.
    await page.goBack();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("filters-all-hidden")).toBeVisible();
    await expect(page.getByTestId("edition-all-read")).toHaveCount(0);
    await expect(page.getByTestId("cover-story")).toHaveCount(0);
    await expect(page.getByTestId("story-list")).toHaveCount(0);

    // The recovery button links straight to Settings; removing "story" revives the edition.
    await page.getByTestId("filters-all-hidden-open-settings").click();
    dialog = page.getByTestId("settings-modal");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Remove story", exact: true }).click();
    await expect(dialog.getByTestId("filters-hidden-count")).toContainText(
      "2 stories hidden by your filters"
    );

    await page.goBack();
    await expect(page.getByTestId("filters-all-hidden")).toHaveCount(0);
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(page.getByTestId("edition-summary")).toContainText("2 stories");

    // Clear the last filter from the notice and confirm the full flight returns.
    await page.getByTestId("open-content-filters").click();
    dialog = page.getByTestId("settings-modal");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Remove battery", exact: true }).click();
    await expect(dialog.getByTestId("filters-hidden-count")).toContainText(
      "No stories hidden by your filters"
    );
    await page.goBack();
    await expect(page.getByTestId("filters-hidden-notice")).toHaveCount(0);
    await expect(page.getByTestId("edition-summary")).toContainText("4 stories");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("filters apply instantly in airplane mode and survive a reload", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await openPackedEdition(page);

    const dialog = await openFilters(page);
    await expect(dialog.getByTestId("filters-hidden-count")).toContainText(
      "No stories hidden by your filters"
    );
    await dialog.getByTestId("simulate-offline").click();
    await expect(page.getByTestId("offline-banner")).toBeVisible();

    // Filtering is pure local state: no network, still instant.
    await dialog.getByTestId("blocked-word-input").fill("ocean");
    await dialog.getByTestId("blocked-word-add").click();
    await expect(dialog.getByTestId("filters-hidden-count")).toContainText(
      "2 stories hidden by your filters"
    );

    const offlineEvent = await waitForFilterEvent(page, 1, {
      action: "word_added",
      blockedWords: 1,
      mutedSources: 0,
      hidden: 2,
    });
    expect(offlineEvent.isOffline).toBe(true);

    await page.goBack();
    await expect(page.getByTestId("settings-modal")).toHaveCount(0);
    await expect(page.getByTestId("filters-hidden-notice")).toContainText(
      "2 hidden by filters"
    );
    await expect(page.getByTestId("edition-summary")).toContainText("2 stories");
    await expect(page.getByTestId("story-list")).not.toContainText("tech story 2");

    // A reload keeps the saved filters and the packed edition.
    await page.reload();
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(page.getByTestId("filters-hidden-notice")).toContainText(
      "2 hidden by filters"
    );
    await expect(page.getByTestId("edition-summary")).toContainText("2 stories");
    await expect(page.getByTestId("cover-title")).toHaveText("tech story 1");
    await expect(page.getByTestId("story-list")).not.toContainText("tech story 2");
    await expect(page.getByTestId("story-list")).toContainText("science story 1");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

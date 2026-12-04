import { expect, test } from "@playwright/test";
import {
  mockFreshnessCatalog,
  packAndOpenMagazine,
  waitForBoardingCard,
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
 * T19b-b — honest freshness stamps on story cards.
 *
 * The edition is read days after it was packed, so a card must say how old its
 * story really is instead of looking freshly written. This spec proves:
 *
 *  - a minutes/hours-old story reads relatively (`30m ago`, `3h ago`),
 *  - an older story reads as a short calendar date (`24 NOV`) with the full
 *    instant in its `title`, so the label is never the only source of truth,
 *  - a story whose date cannot be read prints nothing rather than a guess,
 *  - the receipt carries counts only (no title, source or URL).
 *
 * Runs on BOTH viewports: `mobile` (390x844) and `desktop` (1280x800).
 */

// `page.route` cannot intercept service-worker requests, so packing specs run
// with the worker blocked; Cache Storage still works from the page context.
test.use({ serviceWorkers: "block" });

const MONTHS = [
  "JAN",
  "FEB",
  "MAR",
  "APR",
  "MAY",
  "JUN",
  "JUL",
  "AUG",
  "SEP",
  "OCT",
  "NOV",
  "DEC",
];

/** The same short calendar stamp the app prints, computed independently. */
function calendarStamp(iso: string): string {
  const date = new Date(iso);
  const label = `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
  return date.getUTCFullYear() === new Date().getUTCFullYear()
    ? label
    : `${label} ${date.getUTCFullYear()}`;
}

test.describe("story freshness stamps", () => {
  test("reads relatively when recent, as a date when old", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockFreshnessCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    // The cover prints its age right after the source, not in a badge elsewhere.
    await expect(page.getByTestId("cover-story")).toContainText("Ars Technica ·");
    const coverDate = page.getByTestId("story-date-tech-1");
    await expect(coverDate).toBeVisible();
    await expect(coverDate).toHaveText(/^\d{1,2}m ago$/);
    await expect(coverDate).toHaveAttribute("data-relative", "true");
    await expect(coverDate).toHaveAttribute("datetime", /^\d{4}-\d{2}-\d{2}T/);
    await expect(coverDate).toHaveAttribute(
      "title",
      /^\d{1,2} [A-Z]{3} \d{4} · \d{2}:\d{2} UTC$/
    );

    // A three-hour-old story still reads relatively on its card, on the same
    // line as the source label (text nodes are gap-separated, not space-joined).
    // The chapter now owns its own eyebrow line above this one.
    const meta = page.getByTestId("story-source-science-1");
    await expect(meta).toContainText("Quanta");
    await expect(meta.locator("time")).toHaveAttribute(
      "data-testid",
      "story-date-science-1"
    );
    const recent = page.getByTestId("story-date-science-1");
    await expect(recent).toHaveAttribute("data-relative", "true");
    await expect(recent).toHaveText(/^\d{1,2}h ago$/);

    // Nine days on, "9d ago" would be harder to place than the date itself.
    const old = page.getByTestId("story-date-tech-2");
    const iso = await old.getAttribute("datetime");
    expect(iso).not.toBeNull();
    await expect(old).toHaveAttribute("data-relative", "false");
    await expect(old).toHaveText(calendarStamp(iso ?? ""));
    // …and the exact instant is still available without guessing.
    await expect(old).toHaveAttribute("title", / · \d{2}:\d{2} UTC$/);

    // Counts only: how many labels are relative, dated, or impossible.
    const receipt = await waitForAnalyticsEvent(page, "story_dates_shown");
    expect(receipt.props).toMatchObject({ relative: 3, dated: 1, undated: 0 });

    const rows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
    for (const row of rows.filter((entry) => entry.name === "story_dates_shown")) {
      const serialized = JSON.stringify(row.props ?? {});
      expect(serialized).not.toContain("tech story");
      expect(serialized).not.toContain("example.com");
    }

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("prints nothing when the story's date cannot be read", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockFreshnessCatalog(page, { undated: true });
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    // The story is still in the edition…
    await expect(page.locator('[data-testid^="story-date-"]')).toHaveCount(3);
    await expect(page.getByTestId("story-date-tech-2")).toHaveCount(0);
    await expect(page.getByText("tech story 2", { exact: true })).toBeVisible();

    // …and the blank one is counted as undated, never approximated.
    const receipt = await waitForAnalyticsEvent(page, "story_dates_shown");
    expect(receipt.props).toMatchObject({ relative: 3, dated: 0, undated: 1 });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

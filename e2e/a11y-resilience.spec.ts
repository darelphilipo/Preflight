import { expect, test, type Page } from "@playwright/test";
import {
  mockCatalog,
  openSettingsSheet,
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
 * P0 UI/UX + WCAG fixes (issue: "back button and accessibility issues").
 *
 * Every test runs on BOTH viewports (`mobile` 390x844 and `desktop` 1280x800).
 * The service worker is blocked so `page.route` can serve the mocked catalog,
 * while IndexedDB and Cache Storage stay real.
 *
 * Covered here:
 *  1. "Hide read" can never trap the traveller on an empty edition, and the
 *     edition search input keeps a visible focus ring.
 *  2. The cabin reader is a real modal dialog: readable progressbar, initial
 *     focus, Escape to close, focus restored to the card that opened it.
 *  3. The auto-hidden reader bar is inert, so keyboard users cannot tab into
 *     off-screen buttons.
 *  4. Storage rejections surface a retryable error instead of an endless
 *     skeleton (and the Saved loading line is a polite live region).
 *  5. "Clear all" needs a second, explicit tap before wiping saved links.
 */

test.use({ serviceWorkers: "block" });

type TestWindow = Window & {
  __PREFLIGHT_FORCE_STORAGE_ERROR__?: boolean;
  __sawLoadingStatus?: boolean;
};

async function openPackedEdition(page: Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
}

/** Pack on Wi-Fi, then fly: link taps are queued instead of opened. */
async function openPackedEditionOffline(page: Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);

  await page.getByRole("button", { name: "Pack for flight" }).click();
  await expect(page.getByTestId("flight-ready")).toContainText("Flight ready", {
    timeout: 20_000,
  });
  await openSettingsSheet(page);
  await page.getByTestId("simulate-offline").click();
  await page.getByTestId("settings-close").click();
  await expect(page.getByTestId("offline-banner")).toBeVisible();
  await page.getByTestId("open-edition").click();
  await expect(page.getByTestId("cover-story")).toBeVisible();
}

/** Scroll the reader's own column, not the window, and wait for the handler. */
async function scrollReader(page: Page, fraction: number): Promise<void> {
  await page.getByTestId("reader-scroll").evaluate((element, ratio) => {
    const max = element.scrollHeight - element.clientHeight;
    element.scrollTop = max * ratio;
  }, fraction);
}

test.describe("edition accessibility", () => {
  test("never traps the traveller in the Hide read empty state", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    // Finish the whole edition: cover story first, then every list card.
    await page.getByTestId("mark-read-tech-1").click();
    await page.getByTestId("mark-read-science-1").click();
    await page.getByTestId("mark-read-tech-2").click();
    await page.getByTestId("mark-read-science-2").click();
    await expect(page.getByTestId("edition-time-left")).toContainText("0m");

    await page.getByTestId("hide-read").click();

    // Everything is read, so the edition empties — but the escape hatch stays.
    await expect(page.getByTestId("edition-all-read")).toBeVisible();
    await expect(page.getByTestId("hide-read")).toBeVisible();
    await expect(page.getByTestId("hide-read")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("show-read-stories")).toBeVisible();

    // One direct action brings the finished stories back.
    await page.getByTestId("show-read-stories").click();
    await expect(page.getByTestId("edition-all-read")).toHaveCount(0);
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(page.getByTestId("hide-read")).toHaveAttribute("aria-checked", "false");

    // The search field keeps a visible focus ring (no bare `outline-none`).
    await page.getByTestId("search-toggle").click();
    await expect(page.getByTestId("search-input")).toBeFocused();

    // Move focus away and back with the keyboard so `:focus-visible` applies.
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(page.getByTestId("search-input")).toBeFocused();

    const ring = await page.getByTestId("search-input").evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        focusVisible: element.matches(":focus-visible"),
        outlineStyle: style.outlineStyle,
        outlineWidth: Number.parseFloat(style.outlineWidth),
      };
    });

    expect(ring.focusVisible).toBe(true);
    expect(ring.outlineStyle).not.toBe("none");
    expect(ring.outlineWidth).toBeGreaterThanOrEqual(2);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

test.describe("reader dialog", () => {
  test("exposes progress to screen readers and closes like a modal", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    const trigger = page.getByTestId("open-cover-story");
    await trigger.click();

    const dialog = page.getByRole("dialog", { name: "Reading tech story 1" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute("aria-modal", "true");

    // Initial focus management: focus lands inside the dialog, not behind it.
    await expect(dialog).toBeFocused();

    // A `role="progressbar"` query only matches when it is NOT aria-hidden.
    const progressbar = page.getByRole("progressbar", { name: "Reading progress" });
    await expect(progressbar).toBeAttached();

    // Once reading starts the hairline is actually painted and stays exposed.
    await scrollReader(page, 0.4);
    await expect(progressbar).toBeVisible();
    await expect
      .poll(async () => Number(await progressbar.getAttribute("aria-valuenow")))
      .toBeGreaterThan(30);

    // Escape closes the modal…
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    // …and focus comes home to the card that opened it.
    await expect(trigger).toBeFocused();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("removes the off-screen toolbar from the tab order", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();

    // Reading down hides the bar.
    await scrollReader(page, 0.5);
    const bar = page.getByTestId("reader-bar");
    await expect(bar).toHaveAttribute("data-hidden", "true");
    await expect(bar).toHaveAttribute("inert", "");
    await expect(bar).toHaveAttribute("aria-hidden", "true");

    // `inert` makes its buttons unfocusable, so keyboard users can never land
    // on a control that is translated off-screen.
    const backFocusable = await page.evaluate(() => {
      const back = document.querySelector<HTMLElement>('[data-testid="reader-back"]');
      if (!back) return true;
      back.focus();
      return document.activeElement === back;
    });
    expect(backFocusable).toBe(false);

    // Tab from the last in-story control wraps past the hidden bar.
    await page.getByTestId("reader-next").focus();
    await page.keyboard.press("Tab");
    const focusInsideBar = await page.evaluate(() =>
      Boolean(document.activeElement?.closest('[data-testid="reader-bar"]'))
    );
    expect(focusInsideBar).toBe(false);

    // Scrolling back up brings the bar home — and back into the tab order.
    await page.getByTestId("reader-scroll").evaluate((element) => {
      element.scrollTop = 0;
      element.dispatchEvent(new Event("scroll"));
    });
    await expect(bar).toHaveAttribute("data-hidden", "false");
    await expect(bar).not.toHaveAttribute("inert");
    await expect(bar).not.toHaveAttribute("aria-hidden");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

test.describe("storage resilience", () => {
  test("shows a retryable error instead of an endless skeleton", async ({ page }) => {
    const errors = watchForErrors(page);

    // Force the initial Dexie/preference loads to reject (E2E seam).
    await page.addInitScript(() => {
      (window as TestWindow).__PREFLIGHT_FORCE_STORAGE_ERROR__ = true;
    });

    await gotoApp(page);

    // Edition: a clean error, announced politely, with a way out.
    await primaryNav(page).getByRole("button", { name: "Edition" }).click();
    await expect(page.getByTestId("edition-load-error")).toBeVisible();
    await expect(page.getByRole("status")).toContainText("refused to read its local storage");
    await expect(page.getByTestId("edition-retry")).toBeVisible();

    await page.evaluate(() => {
      delete (window as TestWindow).__PREFLIGHT_FORCE_STORAGE_ERROR__;
    });
    await page.getByTestId("edition-retry").click();
    await expect(
      page.getByRole("heading", { name: "Your magazine lands here." })
    ).toBeVisible();

    // Watch for the Saved loading line so its live region can be proven even
    // though it is only on screen for a moment.
    await page.evaluate(() => {
      (window as TestWindow).__sawLoadingStatus = false;
      const observer = new MutationObserver(() => {
        if (
          document.querySelector(
            '[data-testid="saved-loading"][role="status"][aria-live="polite"]'
          )
        ) {
          (window as TestWindow).__sawLoadingStatus = true;
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });

    await page.evaluate(() => {
      (window as TestWindow).__PREFLIGHT_FORCE_STORAGE_ERROR__ = true;
    });
    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await expect(page.getByTestId("saved-load-error")).toBeVisible();

    await page.evaluate(() => {
      delete (window as TestWindow).__PREFLIGHT_FORCE_STORAGE_ERROR__;
    });
    await page.getByTestId("saved-retry").click();
    await expect(page.getByTestId("reading-stats")).toBeVisible();

    expect(
      await page.evaluate(() => (window as TestWindow).__sawLoadingStatus),
      "the Saved loading line must be a polite live region"
    ).toBe(true);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

test.describe("destructive actions", () => {
  test("asks twice before clearing every saved link", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEditionOffline(page);

    // Queue one real link from the reader while offline.
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await page.getByTestId("reader-body").getByRole("link", { name: "Read the full report" }).click();
    await expect(page.getByTestId("reader-toast")).toHaveText("Saved to Read After Landing");

    // Tapping the link scrolls the column down (hiding the bar), so come back up.
    await page.getByTestId("reader-scroll").evaluate((element) => {
      element.scrollTop = 0;
      element.dispatchEvent(new Event("scroll"));
    });
    await expect(page.getByTestId("reader-back")).toBeInViewport();
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await expect(page.getByTestId("reading-stats")).toBeVisible();
    await expect(page.getByTestId("queued-links").locator("li")).toHaveCount(1);

    // First tap only arms the action — nothing is deleted or reported yet.
    await page.getByTestId("clear-links").click();
    await expect(page.getByTestId("clear-links")).toHaveText("Confirm clear?");
    await expect(page.getByTestId("queued-links").locator("li")).toHaveCount(1);

    const beforeConfirm =
      ((await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? []).filter(
        (row) => row.name === "queued_links_cleared"
      );
    expect(beforeConfirm).toHaveLength(0);

    // Cancel leaves the queue untouched and the button unarmed.
    await page.getByTestId("clear-links-cancel").click();
    await expect(page.getByTestId("clear-links")).toHaveText("Clear all");
    await expect(page.getByTestId("queued-links").locator("li")).toHaveCount(1);

    // Two taps do wipe it, and only then is the event recorded.
    await page.getByTestId("clear-links").click();
    await page.getByTestId("clear-links").click();
    await expect(page.getByTestId("queued-links-empty")).toBeVisible();
    await expect(page.getByTestId("queued-links")).toHaveCount(0);

    const cleared = await waitForAnalyticsEvent(page, "queued_links_cleared");
    expect(cleared.props).toMatchObject({ count: 1 });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

import { expect, test, type Page } from "@playwright/test";
import { mockCatalog, packAndOpenMagazine, toggleSimulatedOffline, waitForBoardingCard } from "./support/catalogFixture";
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
 * T8b-c — the End of Edition colophon.
 *
 * A finished flight must end like a magazine, not with a grey "nothing here"
 * box. Runs on BOTH viewports (`mobile` 390x844 and desktop 1280x800) against
 * the production build; the service worker is blocked so `page.route` can serve
 * the mocked catalog while IndexedDB and Cache Storage stay real.
 *
 * Covered:
 *  1. Reading the whole edition and turning on Hide read replaces the empty
 *     state with a receipt (stories, minutes, kept passages), emits exactly one
 *     `edition_completed` even after a tab round-trip, and brings the finished
 *     stories back in one tap.
 *  2. A kept passage is counted in the receipt and the **Saved highlights**
 *     action lands directly on the Saved tab's Kept passages section.
 */

test.use({ serviceWorkers: "block" });

async function openPackedEdition(page: Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
}

/** The mocked 1-hour pack is exactly four 14-minute stories (T21b buffer). */
async function finishEdition(page: Page): Promise<void> {
  await page.getByTestId("mark-read-tech-1").click();
  await page.getByTestId("mark-read-science-1").click();
  await page.getByTestId("mark-read-tech-2").click();
  await page.getByTestId("mark-read-science-2").click();
  await expect(page.getByTestId("edition-time-left")).toContainText("0m");
}

/** Select `characters` of the first body paragraph, like a lifted finger. */
async function selectPassage(page: Page, characters: number): Promise<void> {
  await page.getByTestId("reader-body").evaluate((body, length) => {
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
  }, characters);
}

test.describe("end of edition colophon", () => {
  test("gives a finished flight a receipt and a way back", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);
    await finishEdition(page);
    await page.getByTestId("hide-read").click();

    // The colophon replaces the generic all-read empty state.
    await expect(page.getByTestId("edition-all-read")).toBeVisible();
    await expect(page.getByTestId("edition-colophon")).toBeVisible();
    await expect(page.getByText("End of Edition")).toBeVisible();
    await expect(page.getByTestId("colophon-stories")).toHaveText("4");
    await expect(page.getByTestId("colophon-minutes")).toHaveText("56m");
    await expect(page.getByTestId("colophon-highlights")).toHaveText("0");

    // One anonymous receipt per edition: counts only.
    const completed = await waitForAnalyticsEvent(page, "edition_completed");
    expect(completed.props).toMatchObject({ stories: 4, minutes: 56, highlights: 0 });
    expect(JSON.stringify(completed.props)).not.toContain("tech story");

    // Leaving and returning must not re-send the finished-flight receipt, even
    // though the Edition view unmounts between tabs.
    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await expect(page).toHaveURL(/#saved$/);
    await primaryNav(page).getByRole("button", { name: "Read" }).click();
    await expect(page.getByTestId("edition-all-read")).toBeVisible();

    const receiptRows = ((await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? []).filter(
      (row) => row.name === "edition_completed"
    );
    expect(receiptRows).toHaveLength(1);

    // One tap brings the finished stories back, switch included.
    await page.getByTestId("show-read-stories").click();
    await expect(page.getByTestId("edition-all-read")).toHaveCount(0);
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(page.getByTestId("hide-read")).toHaveAttribute("aria-checked", "false");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("keeps the coffee link off the page without a URL, with Share still offered", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);
    await expect(page.getByTestId("edition-support-link")).toHaveCount(0);
    // Issue — Share Preflight renders even in the public build, where the
    // optional coffee link is deliberately absent.
    await expect(page.getByTestId("edition-share")).toBeVisible();

    expectNoErrors(errors);
  });

  test("queues the quiet back-page coffee link to Read After Landing when offline", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    const supportUrl = "https://example.com/preflight-support";

    // The public build bakes `VITE_SUPPORT_URL` at build time; this runtime
    // seam points a single page at a fixture instead.
    await page.addInitScript((url) => {
      (window as unknown as { __PREFLIGHT_SUPPORT_URL__?: string }).__PREFLIGHT_SUPPORT_URL__ = url;
    }, supportUrl);

    await openPackedEdition(page);

    const footer = page.getByTestId("edition-support");
    await footer.scrollIntoViewIfNeeded();
    const link = page.getByTestId("edition-support-link");
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", supportUrl);
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
    await expect(footer).toContainText("Enjoyed your flight?");
    await expect(link).toHaveText(/Buy me a coffee/);

    // Fly first: the ⚙ sheet owns the simulator, one tap away.
    await toggleSimulatedOffline(page);
    await expect(page.getByTestId("offline-banner")).toBeVisible();

    await link.click();

    // The tap answers instead of looking dead, and only the URL is queued.
    await expect(page.getByTestId("edition-support-status")).toContainText(
      "Saved for later"
    );
    await expect
      .poll(async () => ((await readTable<{ url: string }>(page, "queuedLinks")) ?? []).length)
      .toBe(1);
    const rows = (await readTable<{ url: string }>(page, "queuedLinks")) ?? [];
    expect(rows[0].url).toBe(supportUrl);

    // Counts only: a fixed surface label and the host, never page content.
    const tapped = await waitForAnalyticsEvent(page, "support_link_tapped");
    expect(tapped.props).toMatchObject({ online: false, surface: "colophon" });
    const queued = await waitForAnalyticsEvent(page, "offline_link_queued");
    expect(queued.props).toMatchObject({ host: "example.com" });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("counts kept passages and lands straight on Saved highlights", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    // Keep one real passage before finishing the flight.
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("reader-body")).toBeVisible();
    await selectPassage(page, 48);
    await page.getByTestId("highlight-pill").click();
    await page.getByTestId("confirm-highlight").click();
    await expect(page.getByTestId("reader-toast")).toHaveText("Highlight saved");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    await finishEdition(page);
    await page.getByTestId("hide-read").click();

    await expect(page.getByTestId("colophon-highlights")).toHaveText("1");
    const completed = await waitForAnalyticsEvent(page, "edition_completed");
    expect(completed.props).toMatchObject({ stories: 4, highlights: 1 });

    // The action opens the Saved tab and lands on the kept passages.
    await page.getByTestId("open-saved-highlights").click();
    await expect(page).toHaveURL(/#saved$/);
    await expect(page.getByTestId("saved-highlights")).toBeVisible();
    await expect(page.getByTestId("saved-highlights")).toContainText("word word");
    await expect(page.getByRole("heading", { name: "Highlights" })).toBeInViewport();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

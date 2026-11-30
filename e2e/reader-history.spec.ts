import { expect, test, type Page } from "@playwright/test";
import { mockCatalog, packAndOpenMagazine, waitForBoardingCard } from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";

/**
 * T5b — browser / Android Back inside the cabin reader.
 *
 * The reader is a full-screen overlay rather than a route, so without a history
 * entry the hardware Back button left the site and threw away the traveller's
 * place in the edition. These tests prove that Back closes the story, that the
 * in-app Back control does not leave a stray entry behind, and that a saved
 * story behaves the same way.
 *
 * Every test runs on BOTH viewports (`mobile` 390x844 and `desktop` 1280x800).
 */

test.use({ serviceWorkers: "block" });

async function openPackedEdition(page: Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
}

test.describe("reader history", () => {
  test("browser Back closes the story instead of leaving the app", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await expect(page.getByTestId("reader-title")).toHaveText("tech story 1");

    // The open story is addressable, so a reload/share link can point at it.
    await expect.poll(() => page.url()).toContain("#article/tech-1");

    // Android/browser Back…
    await page.goBack();

    // …dismisses the reader and lands back on the cover, still on the app.
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
    await expect.poll(() => page.url()).not.toContain("#article/");

    // Only the shape of the exit is reported — never a title or a URL.
    const closed = await waitForAnalyticsEvent(page, "reader_closed");
    expect(closed.props).toMatchObject({ via: "history" });
    expect(JSON.stringify(closed.props)).not.toContain("tech");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the in-app Back control consumes its own history entry", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await expect.poll(() => page.url()).toContain("#article/tech-1");

    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect.poll(() => page.url()).not.toContain("#article/");

    // The pushed entry was consumed — we are back on the cover's own entry, so
    // Back is not now a "press twice" trap. (`history.length` cannot prove this:
    // the browser keeps forward entries, it only rewinds the pointer.)
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window.history.state as { preflightReader?: string } | null)?.preflightReader ?? null
        )
      )
      .toBeNull();

    const closed = await waitForAnalyticsEvent(page, "reader_closed");
    expect(closed.props).toMatchObject({ via: "control" });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("Back closes a story reopened from the Saved library", async ({ page }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);

    // Keep the cover story, then reopen it from the Saved tab.
    await page.getByTestId("open-cover-story").click();
    await page.getByTestId("reader-bookmark").click();
    await expect(page.getByTestId("reader-bookmark")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await page.getByTestId("open-saved-tech-1").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await expect.poll(() => page.url()).toContain("#article/tech-1");

    await page.goBack();

    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect(page.getByTestId("saved-story-tech-1")).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

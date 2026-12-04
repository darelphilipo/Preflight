import { expect, test } from "@playwright/test";
import {
  DB_TABLES,
  THEMES,
  TABS,
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  readStoreNames,
  readTable,
  waitForAnalyticsEvent,
  watchForErrors,
  type AnalyticsEventRow,
} from "./support/harness";

/**
 * T2a — Baseline dual-viewport regression gate.
 *
 * This spec is the permanent safety net for every feature that follows. It runs
 * twice: once on the `mobile` project (390x844) and once on `desktop`
 * (1280x800). Keep it free of fixture data so it stays fast and never depends on
 * third-party RSS availability.
 */

test.describe("app shell", () => {
  test("renders the masthead, tabs and active view without errors", async ({ page }) => {
    const errors = watchForErrors(page);

    await gotoApp(page);

    // Masthead + brand.
    await expect(page.getByRole("banner")).toContainText("Preflight");
    await expect(page.getByRole("banner")).toContainText("Offline edition");

    // The primary navigation exposes exactly the three tabs.
    const nav = page.getByRole("navigation", { name: "Primary" });
    await expect(nav.getByRole("button")).toHaveCount(TABS.length);
    for (const { label } of TABS) {
      await expect(nav.getByRole("button", { name: label })).toBeVisible();
    }

    // The default view is the pre-flight boarding card.
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(TABS[0].heading);
    await expect(nav.getByRole("button", { name: "Pre-Flight" })).toHaveAttribute(
      "aria-current",
      "page"
    );

    // Theme control is reachable on every viewport — T18b replaced the
    // three-button strip with one cycler; the full selector lives in ⚙.
    const themeCycler = page.getByTestId("theme-cycle");
    await expect(themeCycler).toBeVisible();
    await expect(themeCycler).toHaveAttribute(
      "aria-label",
      "Reading theme: Light. Switch to Sepia"
    );

    expectNoErrors(errors);
  });

  test("fills the viewport it was given", async ({ page }, testInfo) => {
    await gotoApp(page);

    const expected =
      testInfo.project.name === "mobile"
        ? { width: 390, height: 844 }
        : { width: 1280, height: 800 };

    expect(page.viewportSize()).toEqual(expected);
    expect(await page.evaluate(() => window.innerWidth)).toBe(expected.width);
  });
});

test.describe("reading theme", () => {
  test("cycles Light -> Sepia -> Cabin dim from the header and persists across reload", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await gotoApp(page);

    const html = page.locator("html");
    const themeColor = page.locator('meta[name="theme-color"]');
    const cycler = page.getByTestId("theme-cycle");

    // Default: the cycler states the current theme and the next tap.
    await expect(html).toHaveAttribute("data-theme", "light");
    await expect(cycler).toHaveAttribute("data-theme-state", "light");
    await expect(cycler).toHaveAttribute(
      "aria-label",
      "Reading theme: Light. Switch to Sepia"
    );

    // One tap per theme: Light -> Sepia -> Cabin dim.
    for (const theme of THEMES.slice(1)) {
      await cycler.click();

      await expect(html).toHaveAttribute("data-theme", theme.id);
      await expect(cycler).toHaveAttribute("data-theme-state", theme.id);
      await expect(cycler).toHaveAttribute("aria-label", new RegExp(`Reading theme: ${theme.label}`));

      // The browser chrome colour tracks the reading surface.
      await expect(themeColor).not.toHaveAttribute("content", "");
    }

    // Cabin dim is the darkest surface — it must actually paint black.
    await expect(html).toHaveAttribute("data-theme", "oled");
    await expect(html).toHaveCSS("color-scheme", "dark");

    // The ⚙ sheet keeps the full three-way selector in step with the cycler.
    await page.getByTestId("open-settings").click();
    const dialog = page.getByTestId("settings-modal");
    await expect(dialog.getByRole("group", { name: "Reading theme" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Dark theme" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    // The cycle wraps back to Light, then continues to Cabin dim again.
    await cycler.click();
    await expect(html).toHaveAttribute("data-theme", "light");
    await cycler.click();
    await cycler.click();
    await expect(html).toHaveAttribute("data-theme", "oled");

    // Selection survives a full reload (localStorage, not just React state).
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(html).toHaveAttribute("data-theme", "oled");
    await expect(page.getByTestId("theme-cycle")).toHaveAttribute("data-theme-state", "oled");

    expectNoErrors(errors);
  });

  test("a first visit follows the device theme, and an explicit choice wins", async ({ page }) => {
    const errors = watchForErrors(page);

    // No stored theme + a dark device: the pre-paint script and the store both
    // default to Cabin Night, so there is no bright flash on a night flight.
    await page.emulateMedia({ colorScheme: "dark" });
    await gotoApp(page);

    const html = page.locator("html");
    const themeColor = page.locator('meta[name="theme-color"]');
    await expect(html).toHaveAttribute("data-theme", "oled");
    await expect(themeColor).toHaveAttribute("content", "#000000");
    await expect(page.getByTestId("theme-cycle")).toHaveAttribute("data-theme-state", "oled");

    // One tap pins an explicit choice (oled -> light) in localStorage.
    await page.getByTestId("theme-cycle").click();
    await expect(html).toHaveAttribute("data-theme", "light");

    // The device may still be dark, but the traveller's choice is now the truth.
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(html).toHaveAttribute("data-theme", "light");
    await expect(themeColor).toHaveAttribute("content", "#f7f8fa");
    await expect(page.getByTestId("theme-cycle")).toHaveAttribute("data-theme-state", "light");

    expectNoErrors(errors);
  });
});

test.describe("navigation", () => {
  test("moves between the three views and keeps aria-current in sync", async ({ page }) => {
    const errors = watchForErrors(page);
    await gotoApp(page);

    const nav = page.getByRole("navigation", { name: "Primary" });

    for (const { label, heading } of TABS) {
      await nav.getByRole("button", { name: label }).click();

      await expect(page.getByRole("heading", { level: 1 })).toHaveText(heading);
      await expect(nav.getByRole("button", { name: label })).toHaveAttribute(
        "aria-current",
        "page"
      );
      await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
    }

    // Returning to the first tab restores the boarding card.
    await nav.getByRole("button", { name: "Pre-Flight" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(TABS[0].heading);

    expectNoErrors(errors);
  });
});

test.describe("layout", () => {
  test("never requires horizontal panning on any view", async ({ page }) => {
    const errors = watchForErrors(page);
    await gotoApp(page);

    // Check the landing view before any interaction, so an overflow regression
    // reports crisply instead of surfacing as a click that misses its target.
    await expectNoHorizontalOverflow(page);

    const nav = page.getByRole("navigation", { name: "Primary" });

    for (const { label } of TABS) {
      await nav.getByRole("button", { name: label }).click();
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expectNoHorizontalOverflow(page);
    }

    // Also check the deepest scroll position, where sticky/fixed chrome can
    // introduce overflow that the top of the page hides.
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await expectNoHorizontalOverflow(page);

    expectNoErrors(errors);
  });
});

/**
 * T2b — Local persistence + anonymous analytics.
 *
 * Proves the durable contract the rest of the app builds on: the Dexie schema
 * exists, events queue on-device, they keep queueing with the radios off, and
 * they survive a reload (i.e. they are really in IndexedDB, not React state).
 */
test.describe("offline persistence", () => {
  test("creates the full Dexie schema and queues app_opened on first launch", async ({
    page,
  }, testInfo) => {
    const errors = watchForErrors(page);
    await gotoApp(page);

    const opened = await waitForAnalyticsEvent(page, "app_opened");

    // The event is anonymous, tagged with a coarse viewport bucket, and waiting
    // to be flushed rather than already sent.
    expect(opened.synced).toBe(0);
    expect(opened.isOffline).toBe(false);
    expect(opened.viewport).toBe(testInfo.project.name);
    expect(opened.props).toEqual({ theme: "light", standalone: false });
    expect(opened.createdAt).toBeGreaterThan(0);

    const stores = await readStoreNames(page);
    expect(stores?.sort()).toEqual([...DB_TABLES].sort());

    expectNoErrors(errors);
  });

  test("keeps queueing events with the radios off and keeps them across a reload", async ({
    page,
    context,
  }, testInfo) => {
    const errors = watchForErrors(page);
    await gotoApp(page);
    await waitForAnalyticsEvent(page, "app_opened");

    await context.setOffline(true);
    await expect(page.getByRole("status")).toContainText("Airplane mode");

    await page.getByTestId("theme-cycle").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "sepia");

    const changed = await waitForAnalyticsEvent(page, "theme_changed");
    expect(changed.isOffline).toBe(true);
    expect(changed.viewport).toBe(testInfo.project.name);
    expect(changed.props).toEqual({ theme: "sepia", previousTheme: "light" });
    expect(changed.synced).toBe(0);

    // No collector is configured in this build, so nothing may be marked as sent.
    const queued = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
    expect(queued.length).toBeGreaterThanOrEqual(2);
    expect(queued.every((row) => row.synced === 0)).toBe(true);

    // Persistence, not memory: the rows are still there after a fresh load.
    await context.setOffline(false);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();

    const persisted = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
    expect(persisted.map((row) => row.name)).toEqual(
      expect.arrayContaining(["app_opened", "theme_changed"])
    );

    expectNoErrors(errors);
  });
});

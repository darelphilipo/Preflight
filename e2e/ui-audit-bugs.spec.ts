import fs from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  CATALOG_INDEX,
  closeSettingsSheet,
  downloadForFlight,
  mockCatalog,
  openReadyPreflight,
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
} from "./support/harness";
import { decodeEntities, stripExcerptChrome } from "../scripts/feed-cleanup.mjs";

/**
 * Issue #10 — live UI audit fixes.
 *
 * 1. A returning traveller used to see "Ready offline …" beside "Reading the
 *    catalog…" on a reload, and a "Freed …" receipt could outlive the next pack.
 * 2. "Freed …" counted the catalog JSON cache (which the meter never included),
 *    so the receipt and the displayed storage figure disagreed. Clearing also
 *    used to happen on one tap.
 * 3. "Copied to the clipboard." stayed in the Saved tab for the rest of the visit.
 * 4. The last Saved section sat directly against the fixed bottom navigation.
 * 5. Feed titles/excerpts could carry double-encoded entities and Aeon's
 *    "- by … Read on Aeon" footer (the Dismiss button was already retired).
 *
 * Both viewports run every test; the service worker is blocked so the mocked
 * catalog is reachable during packing, while Dexie and Cache Storage stay real.
 */

test.use({
  serviceWorkers: "block",
  permissions: ["clipboard-read", "clipboard-write"],
});

const ROOT = path.resolve(process.cwd());

type EditionRecord = { totalBytes: number };

/** Pack the mocked 1-hour edition without leaving the boarding card. */
async function packEdition(page: Page): Promise<void> {
  await downloadForFlight(page);
  await openReadyPreflight(page);
  await expect(page.getByTestId("flight-ready")).toContainText("Ready offline");
}

/** First tap arms the confirm; the second tap really clears. */
async function confirmClear(page: Page): Promise<void> {
  // T18c-b: both destructive actions live in the ⚙ sheet's Storage section.
  await openSettingsSheet(page);
  await page.getByTestId("clear-edition").click();
  await expect(page.getByTestId("clear-edition")).toHaveText("Confirm clear?");
  await page.getByTestId("clear-edition").click();
  await expect(page.getByTestId("clear-edition-status")).toContainText("Freed");
}

test.describe("live UI audit", () => {
  test("never shows Ready offline while the catalog is still reading", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packEdition(page);

    // Reload with the catalog held open: the edition is already on the device,
    // but the card must not claim it is ready until it has read the catalog.
    await page.unroute("**/data/index.json");
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/data/index.json", async (route) => {
      await gate;
      await route.fulfill({ json: CATALOG_INDEX });
    });

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("catalog-summary")).toContainText("Reading the catalog");
    await expect(page.getByTestId("packed-summary")).toHaveCount(0);
    await expect(page.getByTestId("open-edition")).toHaveCount(0);

    release();
    await waitForBoardingCard(page);
    await expect(page.getByTestId("packed-summary")).toContainText("Ready offline");
    await expect(page.getByTestId("open-edition")).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("retires the Freed receipt as soon as the next pack starts", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packEdition(page);

    await confirmClear(page);
    await expect(page.getByTestId("clear-edition-status")).toBeVisible();
    await closeSettingsSheet(page);

    // A new download starts: the old receipt no longer describes the device.
    await packEdition(page);
    await openSettingsSheet(page);
    await expect(page.getByTestId("clear-edition-status")).toHaveCount(0);
    await closeSettingsSheet(page);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("asks twice to clear and reports exactly the bytes the meter showed", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packEdition(page);

    const editions = (await readTable<EditionRecord>(page, "editions")) ?? [];
    expect(editions).toHaveLength(1);
    const totalBytes = editions[0].totalBytes;

    // The ready receipt now speaks in stories; the exact megabytes live in the
    // ⚙ sheet's Storage meter, which is what the clear receipt must match.
    const summary = await page.getByTestId("packed-summary").innerText();
    expect(summary, "the ready receipt stays free of megabytes").not.toMatch(
      /\d+(?:\.\d+)?\s(?:KB|MB)/
    );

    await openSettingsSheet(page);
    const meterText = await page.getByTestId("storage-meter-value").innerText();
    const shownSize = meterText.match(/(\d+(?:\.\d+)?\s(?:KB|MB))/)?.[1];
    expect(shownSize, "the storage meter shows an offline size").toBeTruthy();

    // First tap only arms the confirm.
    await page.getByTestId("clear-edition").click();
    await expect(page.getByTestId("clear-edition")).toHaveText("Confirm clear?");
    expect(((await readTable(page, "editions")) ?? []).length).toBe(1);

    // Cancel leaves the edition untouched.
    await page.getByTestId("clear-edition-cancel").click();
    await expect(page.getByTestId("clear-edition")).toHaveText("Remove downloaded stories");
    expect(((await readTable(page, "editions")) ?? []).length).toBe(1);

    // Confirm for real.
    await page.getByTestId("clear-edition").click();
    await expect(page.getByTestId("clear-edition")).toHaveText("Confirm clear?");
    await page.getByTestId("clear-edition").click();
    const status = await page.getByTestId("clear-edition-status").innerText();
    const freedSize = status.match(/Freed (\d+(?:\.\d+)?\s(?:KB|MB))/)?.[1];
    expect(freedSize).toBe(shownSize);
    await closeSettingsSheet(page);

    const event = await waitForAnalyticsEvent(page, "cache_cleared");
    expect(Number(event.props.freedBytes)).toBe(totalBytes);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("auto-dismisses the Copied receipt instead of leaving it there", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await page.getByTestId("reader-bookmark").click();
    await expect(page.getByTestId("reader-bookmark")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await expect(page.getByTestId("copy-markdown")).toBeEnabled();

    await page.getByTestId("copy-markdown").click();
    await expect(page.getByTestId("export-status")).toHaveText("Copied to the clipboard.");

    // It is a receipt, not a permanent banner: gone within a few seconds.
    await expect(page.getByTestId("export-status")).toHaveCount(0, { timeout: 8_000 });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("leaves breathing room below the last Saved section above the bottom bar", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await expect(page.getByRole("heading", { name: "Reading moments" })).toBeVisible();

    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));

    const navBox = await page.locator('nav[aria-label="Primary"]').boundingBox();
    const lastSection = await page.locator("#main section").last().boundingBox();

    expect(navBox).not.toBeNull();
    expect(lastSection).not.toBeNull();
    if (!navBox || !lastSection) throw new Error("missing layout boxes");

    // At least 24 px of calm between the last Saved section and the nav bar.
    expect(lastSection.y + lastSection.height).toBeLessThanOrEqual(navBox.y - 24);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

test.describe("feed entity + excerpt clean-up", () => {
  test("decodes double-encoded entities and strips Aeon attribution", async () => {
    // One pass turns `&amp;#039;` into `&#039;`; the second pass finishes the job.
    expect(decodeEntities("Alaska&amp;#039;s northern lights")).toBe(
      "Alaska's northern lights"
    );
    expect(decodeEntities("Alaska&#039;s northern lights")).toBe("Alaska's northern lights");
    expect(decodeEntities("Tom &amp; Jerry")).toBe("Tom & Jerry");

    expect(stripExcerptChrome("A dispatch from the north - by Alice Read on Aeon")).toBe(
      "A dispatch from the north"
    );
    expect(stripExcerptChrome("A dispatch from the north Read on Aeon")).toBe(
      "A dispatch from the north"
    );
    // Only a trailing footer is chrome; the phrase inside the story stays.
    expect(stripExcerptChrome("A dispatch Read on Aeon somewhere")).toBe(
      "A dispatch Read on Aeon somewhere"
    );

    // The builder really uses the pure helpers instead of a local one-pass copy.
    const builder = await fs.readFile(path.join(ROOT, "scripts/build-feeds.mjs"), "utf8");
    expect(builder).toContain("stripExcerptChrome");
    expect(builder).toContain("decodeEntities");
    expect(builder).not.toMatch(/function\s+decodeEntities/);
  });
});

import { expect, test, type Page } from "@playwright/test";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  readTable,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";

/**
 * T6b-c — the iOS "Add to Home Screen" persistence tip.
 *
 * iOS Safari may sweep a site's IndexedDB + Cache Storage after about seven days
 * without a visit, which would quietly delete a packed edition. The tip is the
 * one durable fix, so it must appear on iOS Safari outside standalone mode, and
 * stay gone once dismissed.
 *
 * Both viewports run the exact same assertions (`mobile` 390x844 and `desktop`
 * 1280x800); the user agent is overridden per test because the default projects
 * are Chromium-on-Android and Chromium-on-Linux, neither of which needs the tip.
 */

const IOS_SAFARI_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

const IOS_CHROME_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.54 Mobile/15E148 Safari/604.1";

const ANDROID_CHROME_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.6478.122 Mobile Safari/537.36";

type PreferenceRecord = { key: string; value: unknown };

/** Read one persisted preference straight from IndexedDB. */
async function readPreference(page: Page, key: string): Promise<unknown> {
  const rows = (await readTable<PreferenceRecord>(page, "preferences")) ?? [];
  return rows.find((row) => row.key === key)?.value;
}

test.describe("iOS install tip", () => {
  test.describe("iOS Safari", () => {
    test.use({ userAgent: IOS_SAFARI_UA, serviceWorkers: "block" });

    test("offers the tip on both surfaces and forgets it once dismissed", async ({ page }) => {
      const errors = watchForErrors(page);

      await gotoApp(page);

      // Pre-Flight shows it…
      await expect(page.getByTestId("ios-install-tip-preflight")).toBeVisible();
      await expect(page.getByTestId("ios-install-tip-preflight")).toContainText(
        "Add to Home Screen"
      );

      // …and so does the Saved tab, from the same piece of state.
      await primaryNav(page).getByRole("button", { name: "Saved" }).click();
      await expect(page.getByTestId("ios-install-tip-saved")).toBeVisible();
      await page.getByTestId("dismiss-ios-tip").click();
      await expect(page.getByTestId("ios-install-tip-saved")).toHaveCount(0);

      // Dismissing writes the preference (not just component state)…
      await expect
        .poll(async () => readPreference(page, "iosTipDismissed"))
        .toBe(true);

      // …and one anonymous event, with the surface only — no device or UA data.
      const event = await waitForAnalyticsEvent(page, "ios_tip_dismissed");
      expect(event.props).toEqual({ surface: "saved" });

      // Back on Pre-Flight the tip is gone too, with no second dismissal needed.
      await primaryNav(page).getByRole("button", { name: "Pre-Flight" }).click();
      await expect(page.getByTestId("ios-install-tip-preflight")).toHaveCount(0);

      // A reload on the same device remembers the dismissal.
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
      await expect(page.getByTestId("ios-install-tip-preflight")).toHaveCount(0);
      await primaryNav(page).getByRole("button", { name: "Saved" }).click();
      await expect(page.getByTestId("ios-install-tip-saved")).toHaveCount(0);

      await expectNoHorizontalOverflow(page);
      expectNoErrors(errors);
    });
  });

  test.describe("non-iOS browsers", () => {
    test.use({ userAgent: ANDROID_CHROME_UA, serviceWorkers: "block" });

    test("never appears on Android, and nothing is written for it", async ({ page }) => {
      const errors = watchForErrors(page);

      await gotoApp(page);
      await expect(page.getByTestId("ios-install-tip-preflight")).toHaveCount(0);

      await primaryNav(page).getByRole("button", { name: "Saved" }).click();
      await expect(page.getByTestId("ios-install-tip-saved")).toHaveCount(0);

      // The tip is not merely hidden: the preference was never touched.
      expect(await readPreference(page, "iosTipDismissed")).toBeUndefined();

      await expectNoHorizontalOverflow(page);
      expectNoErrors(errors);
    });
  });

  test.describe("iOS Chrome", () => {
    test.use({ userAgent: IOS_CHROME_UA, serviceWorkers: "block" });

    test("stays quiet because the tip names Safari's Share sheet", async ({ page }) => {
      const errors = watchForErrors(page);

      await gotoApp(page);
      await expect(page.getByTestId("ios-install-tip-preflight")).toHaveCount(0);

      await expectNoHorizontalOverflow(page);
      expectNoErrors(errors);
    });
  });

  test.describe("already installed on iOS", () => {
    test.use({ userAgent: IOS_SAFARI_UA, serviceWorkers: "block" });

    test("is absent when launched from the home screen", async ({ page }) => {
      const errors = watchForErrors(page);

      // Legacy iOS Safari exposes the install flag this way; the standards
      // `display-mode: standalone` media query is checked as well.
      await page.addInitScript(() => {
        Object.defineProperty(window.navigator, "standalone", { get: () => true });
      });

      await gotoApp(page);
      await expect(page.getByTestId("ios-install-tip-preflight")).toHaveCount(0);

      await primaryNav(page).getByRole("button", { name: "Saved" }).click();
      await expect(page.getByTestId("ios-install-tip-saved")).toHaveCount(0);

      await expectNoHorizontalOverflow(page);
      expectNoErrors(errors);
    });
  });
});

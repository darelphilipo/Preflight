import { expect, test, type Page } from "@playwright/test";
import { mockCatalog, waitForBoardingCard } from "./support/catalogFixture";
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

/**
 * T17 — the tip now waits for a packed edition on the boarding card, so every
 * case packs first. That is the real moment the advice matters: there is now
 * something worth losing to iOS's storage sweep.
 */
async function packEdition(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Pack for flight" }).click();
  await expect(page.getByTestId("flight-ready")).toContainText("Ready offline", {
    timeout: 20_000,
  });
}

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

      await mockCatalog(page);
      await gotoApp(page);
      await waitForBoardingCard(page);

      // T17: a first visit shows no tip at all — the Pack button owns the fold.
      await expect(page.getByTestId("ios-install-tip-preflight")).toHaveCount(0);

      // …it appears once an edition is packed…
      await packEdition(page);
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

    // T15a — on a narrow iPhone the helper sentence beside the pill used to
    // squeeze "Got it" onto two lines. The pill now keeps one crisp line and
    // the fine print wraps instead.
    test("keeps Got it on a single crisp line", async ({ page }, testInfo) => {
      const errors = watchForErrors(page);

      // The report was from iPhone Safari at 360–390px, so a phone run also
      // measures the narrow end of that range rather than only 390px.
      if (testInfo.project.name === "mobile") {
        await page.setViewportSize({ width: 360, height: 780 });
      }

      await mockCatalog(page);
      await gotoApp(page);
      await waitForBoardingCard(page);
      await packEdition(page);

      const tip = page.getByTestId("ios-install-tip-preflight");
      const pill = page.getByTestId("dismiss-ios-tip");
      await expect(tip).toBeVisible();
      await expect(pill).toBeVisible();

      const metrics = await pill.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const style = window.getComputedStyle(el);
        const box = el.getBoundingClientRect();
        const tipBox = el.closest("aside")?.getBoundingClientRect();
        return {
          text: (el.textContent ?? "").trim(),
          whiteSpace: style.whiteSpace,
          flexShrink: style.flexShrink,
          // One client rect per rendered line box: the honest single-line proof.
          lineBoxes: range.getClientRects().length,
          scrollWidth: el.scrollWidth,
          clientWidth: el.clientWidth,
          width: box.width,
          left: box.left,
          right: box.right,
          tipLeft: tipBox?.left ?? 0,
          tipRight: tipBox?.right ?? 0,
        };
      });

      expect(metrics.text).toBe("Got it");
      expect(metrics.lineBoxes).toBe(1);
      expect(metrics.whiteSpace).toBe("nowrap");
      expect(metrics.flexShrink).toBe("0");
      // Not clipped, and the pill sits fully inside the card.
      expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
      expect(metrics.left).toBeGreaterThanOrEqual(metrics.tipLeft - 1);
      expect(metrics.right).toBeLessThanOrEqual(metrics.tipRight + 1);
      expect(metrics.width).toBeGreaterThan(44);

      // The sentence it sits beside is still readable.
      await expect(tip).toContainText("Shown once — never again after this.");

      await expectNoHorizontalOverflow(page);
      expectNoErrors(errors);
    });
  });

  test.describe("non-iOS browsers", () => {
    test.use({ userAgent: ANDROID_CHROME_UA, serviceWorkers: "block" });

    test("never appears on Android, and nothing is written for it", async ({ page }) => {
      const errors = watchForErrors(page);

      await mockCatalog(page);
      await gotoApp(page);
      await waitForBoardingCard(page);
      await expect(page.getByTestId("ios-install-tip-preflight")).toHaveCount(0);

      // Even with a packed edition the Android browser gets no iOS advice.
      await packEdition(page);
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

      await mockCatalog(page);
      await gotoApp(page);
      await waitForBoardingCard(page);
      await packEdition(page);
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

      await mockCatalog(page);
      await gotoApp(page);
      await waitForBoardingCard(page);
      await expect(page.getByTestId("ios-install-tip-preflight")).toHaveCount(0);

      // Even with a packed edition the Android browser gets no iOS advice.
      await packEdition(page);
      await expect(page.getByTestId("ios-install-tip-preflight")).toHaveCount(0);

      await primaryNav(page).getByRole("button", { name: "Saved" }).click();
      await expect(page.getByTestId("ios-install-tip-saved")).toHaveCount(0);

      await expectNoHorizontalOverflow(page);
      expectNoErrors(errors);
    });
  });
});

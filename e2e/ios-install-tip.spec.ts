import { expect, test, type Page } from "@playwright/test";
import {
  downloadForFlight,
  mockCatalog,
  waitForBoardingCard,
} from "./support/catalogFixture";
import {
  armInstallPrompt,
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  readTable,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";

/**
 * T6b-c / Issue — the "keep your edition on the home screen" tip.
 *
 * iOS Safari may sweep a site's IndexedDB + Cache Storage after about seven days
 * without a visit, which would quietly delete a packed edition. Android cannot
 * install from a Share sheet, so it gets either a one-tap **Install app** (when
 * the browser handed us `beforeinstallprompt`) or the ⋮ → **Add app to Home
 * screen** line. The tip only appears after a pack, and never on iOS Chrome or
 * an already-installed (standalone) launch.
 *
 * Both viewports run the exact same assertions (`mobile` 390x844 and `desktop`
 * 1280x800); the user agent is overridden per test because the default projects
 * are Chromium-on-Android and Chromium-on-Linux.
 */

const IOS_SAFARI_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

const IOS_CHROME_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.54 Mobile/15E148 Safari/604.1";

const ANDROID_CHROME_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.6478.122 Mobile Safari/537.36";

const ANDROID_FIREFOX_UA =
  "Mozilla/5.0 (Android 14; Mobile; rv:127.0) Gecko/127.0 Firefox/127.0";

type PreferenceRecord = { key: string; value: unknown };

/**
 * T17 — the tip waits for a packed edition on the boarding card, so every case
 * packs first. That is the real moment the advice matters: there is now
 * something worth losing to a browser's storage sweep.
 */
async function packEdition(page: Page): Promise<void> {
  // A finished download lands on #read; the install advice lives on the
  // boarding card, so return to Preflight with its ready state intact.
  await downloadForFlight(page);
  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("button", { name: "Preflight" })
    .click();
  await expect(page.getByTestId("flight-ready")).toContainText("Ready offline", {
    timeout: 20_000,
  });
}

/** Read one persisted preference straight from IndexedDB. */
async function readPreference(page: Page, key: string): Promise<unknown> {
  const rows = (await readTable<PreferenceRecord>(page, "preferences")) ?? [];
  return rows.find((row) => row.key === key)?.value;
}

test.describe("install tip", () => {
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
      const tip = page.getByTestId("ios-install-tip-preflight");
      await expect(tip).toBeVisible();
      await expect(tip).toHaveAttribute("data-install-mode", "ios");
      await expect(tip).toContainText("Add to Home Screen");
      await expect(tip.getByTestId("install-app")).toHaveCount(0);

      const gap = await tip.evaluate((tipNode) => {
        const preview = document.querySelector('[data-testid="sample-preview"]');
        if (!preview) return null;
        return tipNode.getBoundingClientRect().top - preview.getBoundingClientRect().bottom;
      });
      if (gap !== null) expect(gap).toBeGreaterThanOrEqual(8);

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

      // Back on Preflight the tip is gone too, with no second dismissal needed.
      await primaryNav(page).getByRole("button", { name: "Preflight" }).click();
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
      await packEdition(page);

      await expect(page.getByTestId("ios-install-tip-preflight")).toHaveCount(0);
      await primaryNav(page).getByRole("button", { name: "Saved" }).click();
      await expect(page.getByTestId("ios-install-tip-saved")).toHaveCount(0);

      await expectNoHorizontalOverflow(page);
      expectNoErrors(errors);
    });
  });

  test.describe("Android Chrome", () => {
    test.use({ userAgent: ANDROID_CHROME_UA, serviceWorkers: "block" });

    test("offers the ⋮ menu line when no install prompt is ready, and dismisses cleanly", async ({
      page,
    }) => {
      const errors = watchForErrors(page);

      await mockCatalog(page);
      await gotoApp(page);
      await waitForBoardingCard(page);
      await expect(page.getByTestId("ios-install-tip-preflight")).toHaveCount(0);

      await packEdition(page);
      const tip = page.getByTestId("ios-install-tip-preflight");
      await expect(tip).toBeVisible();
      await expect(tip).toHaveAttribute("data-install-mode", "manual");
      await expect(tip.getByTestId("install-manual-tip")).toContainText(
        "Add app to Home screen"
      );
      // Only one menu hint: the icon, without a literal "⋮" glyph beside it.
      const manual = tip.getByTestId("install-manual-tip");
      expect(await manual.innerText()).not.toContain("⋮");
      await expect(manual.locator("svg")).toHaveCount(1);
      await expect(tip.getByTestId("install-app")).toHaveCount(0);

      // The Saved tab shares the same state and the same dismissal.
      await primaryNav(page).getByRole("button", { name: "Saved" }).click();
      await expect(page.getByTestId("ios-install-tip-saved")).toBeVisible();
      await page.getByTestId("dismiss-ios-tip").click();
      await expect(page.getByTestId("ios-install-tip-saved")).toHaveCount(0);

      await expect
        .poll(async () => readPreference(page, "iosTipDismissed"))
        .toBe(true);
      const event = await waitForAnalyticsEvent(page, "ios_tip_dismissed");
      expect(event.props).toEqual({ surface: "saved" });

      await primaryNav(page).getByRole("button", { name: "Preflight" }).click();
      await expect(page.getByTestId("ios-install-tip-preflight")).toHaveCount(0);

      await expectNoHorizontalOverflow(page);
      expectNoErrors(errors);
    });

    test("one tap installs when the browser offered beforeinstallprompt", async ({ page }) => {
      const errors = watchForErrors(page);
      const harness = await armInstallPrompt(page);

      await mockCatalog(page);
      await gotoApp(page);
      await waitForBoardingCard(page);
      await packEdition(page);

      // A captured prompt upgrades the same card from advice to one tap.
      await harness.fireInstallPrompt();
      const tip = page.getByTestId("ios-install-tip-preflight");
      await expect(tip).toHaveAttribute("data-install-mode", "prompt");
      const install = page.getByTestId("install-app");
      await expect(install).toBeVisible();
      const box = await install.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(43.5);
      expect(box!.width).toBeGreaterThanOrEqual(43.5);
      // Got it is still there beside it.
      await expect(page.getByTestId("dismiss-ios-tip")).toBeVisible();

      await install.click();

      // The real prompt was replayed exactly once, the app reported installed,
      // and every install surface retires immediately.
      await expect.poll(() => harness.installCalls()).toBe(1);
      await expect(page.getByTestId("ios-install-tip-preflight")).toHaveCount(0);
      await primaryNav(page).getByRole("button", { name: "Saved" }).click();
      await expect(page.getByTestId("ios-install-tip-saved")).toHaveCount(0);

      const event = await waitForAnalyticsEvent(page, "install_prompt_clicked");
      expect(event.props).toEqual({ surface: "preflight", outcome: "accepted" });

      await expectNoHorizontalOverflow(page);
      expectNoErrors(errors);
    });
  });

  test.describe("Android Firefox", () => {
    test.use({ userAgent: ANDROID_FIREFOX_UA, serviceWorkers: "block" });

    test("names the Firefox menu instead of a one-tap install", async ({ page }) => {
      const errors = watchForErrors(page);

      await mockCatalog(page);
      await gotoApp(page);
      await waitForBoardingCard(page);
      await packEdition(page);

      const tip = page.getByTestId("ios-install-tip-preflight");
      await expect(tip).toHaveAttribute("data-install-mode", "manual");
      await expect(tip).toContainText("Add app to Home screen");
      await expect(tip.getByTestId("install-app")).toHaveCount(0);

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

      await primaryNav(page).getByRole("button", { name: "Saved" }).click();
      await expect(page.getByTestId("ios-install-tip-saved")).toHaveCount(0);

      await expectNoHorizontalOverflow(page);
      expectNoErrors(errors);
    });
  });

  test.describe("already installed", () => {
    test.use({ userAgent: ANDROID_CHROME_UA, serviceWorkers: "block" });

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

      // Even with a packed edition an installed launch gets no install advice.
      await packEdition(page);
      await expect(page.getByTestId("ios-install-tip-preflight")).toHaveCount(0);

      await primaryNav(page).getByRole("button", { name: "Saved" }).click();
      await expect(page.getByTestId("ios-install-tip-saved")).toHaveCount(0);

      await expectNoHorizontalOverflow(page);
      expectNoErrors(errors);
    });
  });
});

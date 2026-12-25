import { expect, test } from "@playwright/test";
import {
  armInstallPrompt,
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  readTable,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";
import {
  expandMoreOptions,
  mockCatalog,
  waitForBoardingCard,
} from "./support/catalogFixture";

/**
 * T18a — the Settings & About sheet.
 *
 * The header gains one 44px ⚙ that opens a real dialog: Appearance (the same
 * three-way reading theme) and About & Support. The sheet owns a history entry,
 * so Escape, the X, a backdrop tap and Android Back all leave the app on the
 * screen it was on. Runs on both the `mobile` (390x844) and `desktop`
 * (1280x800) projects.
 */

const SUPPORT_URL = "https://example.com/preflight-support";

async function openSettings(page: import("@playwright/test").Page) {
  await page.getByTestId("open-settings").click();
  const dialog = page.getByTestId("settings-modal");
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute("aria-modal", "true");
  return dialog;
}

test.describe("settings & about sheet", () => {
  test("opens from a thumb-sized header control, and Escape / Back close it in place", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    const trigger = page.getByTestId("open-settings");
    await expect(trigger).toHaveAttribute("aria-label", "Settings & About");
    const box = await trigger.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(43.5);
    expect(box!.height).toBeGreaterThanOrEqual(43.5);

    const dialog = await openSettings(page);
    await expect(dialog.getByRole("heading", { name: "Settings & About" })).toBeVisible();
    await expect(dialog.getByTestId("settings-about-copy")).toContainText("without internet");
    // Issue fix — the sheet's entry names itself in the URL, so real Back has a
    // distinct address to step off instead of a URL-less state marker.
    await expect(page).toHaveURL(/#preflight~preflightSettings$/);

    // T18b: the header carries a cycler + ⚙ only; the three-way selector lives
    // in the sheet, and a direct pick there is reflected back in the cycler.
    const banner = page.getByRole("banner");
    await expect(banner.getByRole("group", { name: "Reading theme" })).toHaveCount(0);
    await expect(page.getByTestId("theme-cycle")).toBeVisible();
    const themeGroup = dialog.getByRole("group", { name: "Reading theme" });
    await expect(themeGroup.getByRole("button")).toHaveCount(3);
    await dialog.getByRole("button", { name: "Sepia theme" }).click();
    await expect(page.getByTestId("theme-cycle")).toHaveAttribute("data-theme-state", "sepia");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "sepia");

    // Issue fix — the filled "selected" ring follows the same tap, never the
    // previous theme. Assert it immediately (no retry gap) and then move on to
    // Cabin Dim, so a one-click lag cannot hide behind the next click.
    const sepiaButton = dialog.getByRole("button", { name: "Sepia theme" });
    const lightButton = dialog.getByRole("button", { name: "Light theme" });
    await expect(themeGroup).toHaveAttribute("data-active-theme", "sepia");
    await expect(sepiaButton).toHaveAttribute("aria-pressed", "true");
    await expect(lightButton).toHaveAttribute("aria-pressed", "false");
    await expect
      .poll(() => sepiaButton.evaluate((element) => getComputedStyle(element).backgroundColor))
      .not.toBe("rgba(0, 0, 0, 0)");
    await expect
      .poll(() => lightButton.evaluate((element) => getComputedStyle(element).backgroundColor))
      .toBe("rgba(0, 0, 0, 0)");

    await dialog.getByRole("button", { name: "Dark theme" }).click();
    await expect(themeGroup).toHaveAttribute("data-active-theme", "oled");
    await expect(dialog.getByRole("button", { name: "Dark theme" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect(sepiaButton).toHaveAttribute("aria-pressed", "false");
    // The root `<html>` (which owns the viewport scrollbar and its reserved
    // gutter) claims the dark scheme too, so no cream strip paints beside the app.
    expect(
      await page.locator("html").evaluate((element) => getComputedStyle(element).colorScheme)
    ).toBe("dark");

    // The open was counted, once, with no content.
    const opened = await waitForAnalyticsEvent(page, "settings_opened");
    expect(opened.props).toEqual({});

    // Escape closes it and hands focus back to the ⚙.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-modal")).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect.poll(() => page.url()).toMatch(/#preflight$/);

    // Browser Back closes it too — and never leaves the app.
    await openSettings(page);
    await expect(page).toHaveURL(/#preflight~preflightSettings$/);
    await page.goBack();
    await expect(page.getByTestId("settings-modal")).toHaveCount(0);
    await expect(page).toHaveURL(/#preflight$/);
    await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
    await expect(page.getByTestId("open-settings")).toBeVisible();

    // Tapping the backdrop is the third way out.
    await openSettings(page);
    await page.getByTestId("settings-backdrop").click({ position: { x: 5, y: 5 } });
    await expect(page.getByTestId("settings-modal")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("applies and persists the reading theme from inside the sheet", async ({ page }) => {
    const errors = watchForErrors(page);
    await gotoApp(page);

    const html = page.locator("html");
    await expect(html).toHaveAttribute("data-theme", "light");

    let dialog = await openSettings(page);
    await dialog.getByRole("button", { name: "Sepia theme" }).click();
    await expect(html).toHaveAttribute("data-theme", "sepia");

    // The sheet stays open so the traveller can see the change everywhere.
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Dark theme" }).click();
    await expect(html).toHaveAttribute("data-theme", "oled");

    await page.keyboard.press("Escape");
    await page.reload({ waitUntil: "domcontentloaded" });

    await expect(html).toHaveAttribute("data-theme", "oled");
    dialog = await openSettings(page);
    await expect(dialog.getByRole("button", { name: "Dark theme" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    expectNoErrors(errors);
  });

  test("the Privacy section owns the analytics switch and its explainer", async ({ page }) => {
    const errors = watchForErrors(page);
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    const dialog = await openSettings(page);
    await expect(dialog.getByRole("heading", { name: "Privacy" })).toBeVisible();
    await expect(dialog.getByTestId("analytics-sent")).toContainText("Counted, never quoted");
    await expect(dialog.getByTestId("analytics-never-sent")).toContainText("Never recorded");

    // The switch is on by default, 44px measured by the touch-target spec.
    const optOut = dialog.getByTestId("analytics-optout");
    await expect(optOut).toHaveAttribute("aria-checked", "true");
    await optOut.click();
    await expect(optOut).toHaveAttribute("aria-checked", "false");

    // It survives a reload, and lives only in the sheet. (The service worker
    // may serve the seeded catalog after a reload, so don't re-wait for the
    // mocked boarding card — the ⚙ is always in the header.)
    await page.reload({ waitUntil: "domcontentloaded" });
    const reopened = await openSettings(page);
    await expect(reopened.getByTestId("analytics-optout")).toHaveAttribute(
      "aria-checked",
      "false"
    );

    await page.keyboard.press("Escape");
    await expect(page.getByTestId("settings-modal")).toHaveCount(0);
    await page.getByRole("navigation", { name: "Primary" }).getByRole("button", { name: "Saved" }).click();
    await expect(page.getByRole("main").getByTestId("analytics-optout")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the Test offline mode section owns the offline preview", async ({ page }) => {
    const errors = watchForErrors(page);
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // T18b-c: the boarding card keeps only Text only behind its disclosure.
    await expandMoreOptions(page);
    await expect(page.getByRole("switch", { name: "Preview offline mode" })).toHaveCount(0);

    const dialog = await openSettings(page);
    await expect(dialog.getByRole("heading", { name: "Test offline mode" })).toBeVisible();
    const toggle = dialog.getByTestId("simulate-offline");
    await expect(toggle).toHaveAttribute("aria-checked", "false");

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    const simulated = await waitForAnalyticsEvent(page, "offline_simulated");
    expect(simulated.props).toEqual({ enabled: true });

    // Closing the sheet leaves the in-memory simulation running, and the app
    // really behaves as if the radios were off.
    await page.getByTestId("settings-close").click();
    await expect(page.getByTestId("settings-modal")).toHaveCount(0);
    await expect(page.getByTestId("offline-banner")).toContainText("Airplane mode");
    await expect(page.getByRole("button", { name: "Download to read offline" })).toBeDisabled();
    await expect(page.getByTestId("offline-pack-hint")).toContainText(
      "Simulated airplane mode"
    );

    // In-memory only: a reload must never trap the traveller in airplane mode.
    // (A registered service worker may bypass the mocked catalog after a reload,
    // so prove the switch reset rather than re-waiting for the boarding card.)
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("offline-banner")).toHaveCount(0);
    const reopened = await openSettings(page);
    await expect(reopened.getByTestId("simulate-offline")).toHaveAttribute(
      "aria-checked",
      "false"
    );

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the Storage section owns the meter and both destructive actions", async ({ page }) => {
    const errors = watchForErrors(page);
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    const dialog = await openSettings(page);
    await expect(dialog.getByRole("heading", { name: "Storage" })).toBeVisible();
    await expect(dialog.getByTestId("storage-meter")).toContainText("of 45 MB");

    // Both destructive actions take two taps: the first only arms the confirm.
    const reset = dialog.getByTestId("reset-all");
    await reset.click();
    await expect(reset).toHaveText("Confirm reset?");
    await dialog.getByTestId("reset-all-cancel").click();
    await expect(reset).toHaveText("Erase everything");

    const clear = dialog.getByTestId("clear-edition");
    await clear.click();
    await expect(clear).toHaveText("Confirm clear?");
    await dialog.getByTestId("clear-edition-cancel").click();
    await expect(clear).toHaveText("Remove downloaded stories");

    // With nothing packed, clearing is honest rather than pretending to free.
    await clear.click();
    await expect(clear).toHaveText("Confirm clear?");
    await clear.click();
    await expect(dialog.getByTestId("clear-edition-status")).toContainText(
      "Nothing downloaded to remove."
    );

    // The boarding card behind the sheet keeps only Text only (T18c-b).
    await page.getByTestId("settings-close").click();
    await expandMoreOptions(page);
    await expect(page.getByTestId("storage-meter")).toHaveCount(0);
    await expect(page.getByTestId("clear-edition")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  /**
   * Issue — a reader who wants to write back.
   *
   * The About credit gains one inline "· Contact me" mailto link. It has to sit
   * on the same line as `u/darelphilip`, wear the identical accent styling in
   * every theme, and count only the surface when tapped (never the address).
   */
  test("offers a Contact me mailto link inline with the About credit", async ({ page }) => {
    const errors = watchForErrors(page);
    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    const dialog = await openSettings(page);
    const contact = dialog.getByTestId("settings-contact");
    const credit = dialog.getByRole("link", { name: "u/darelphilip" });

    await expect(contact).toBeVisible();
    await expect(contact).toHaveAttribute("href", "mailto:hello@pre-flight.in");
    await expect(contact).toContainText("Contact me");
    // A real inline neighbour, not a link hidden in a second card: both
    // addresses share one paragraph.
    expect(
      await dialog.evaluate((root) => {
        const creditLink = root.querySelector('a[href="https://www.reddit.com/u/darelphilip"]');
        const mailLink = root.querySelector('[data-testid="settings-contact"]');
        return Boolean(
          creditLink && mailLink && creditLink.parentElement === mailLink.closest("p")
        );
      })
    ).toBe(true);

    // One line at both viewports, and a thumb-sized target like its neighbour.
    const creditBox = (await credit.boundingBox())!;
    const contactBox = (await contact.boundingBox())!;
    expect(Math.abs(creditBox.y - contactBox.y)).toBeLessThan(2);
    expect(contactBox.height).toBeGreaterThanOrEqual(43.5);

    // Identical accent styling, and it follows Light → Sepia → Cabin Dim
    // without a hardcoded colour of its own.
    for (const theme of ["Light theme", "Sepia theme", "Dark theme"]) {
      await dialog.getByRole("button", { name: theme }).click();
      // Both links fade to the new colour, so compare them once they settle.
      await expect
        .poll(async () => {
          const styles = await Promise.all(
            [credit, contact].map((locator) =>
              locator.evaluate((element) => {
                const style = getComputedStyle(element);
                return `${style.color}|${style.textDecorationLine}`;
              })
            )
          );
          return styles[0] === styles[1];
        })
        .toBe(true);
      await expect(contact).toBeVisible();
    }

    // A mailto: never queues offline; the tap just records the surface.
    await contact.evaluate((element) =>
      element.addEventListener("click", (event) => event.preventDefault(), { once: true })
    );
    await contact.click();
    const tapped = await waitForAnalyticsEvent(page, "contact_link_tapped");
    expect(tapped.props).toEqual({ surface: "settings" });
    await expect(page).toHaveURL(/#preflight~preflightSettings$/);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("hides the coffee link without a URL but still offers Share", async ({ page }) => {
    const errors = watchForErrors(page);
    await gotoApp(page);

    const dialog = await openSettings(page);
    await expect(dialog.getByTestId("settings-support")).toHaveCount(0);
    // Issue — Share Preflight needs no support URL, so the public build still
    // offers one way to pass the app on.
    await expect(dialog.getByTestId("settings-share")).toBeVisible();
    expectNoErrors(errors);
  });

  test("queues the optional support link to Read After Landing when offline", async ({ page }) => {
    const errors = watchForErrors(page);

    // The public build bakes `VITE_SUPPORT_URL` at build time; this runtime
    // seam points a single page at a fixture instead.
    await page.addInitScript((url) => {
      (window as unknown as { __PREFLIGHT_SUPPORT_URL__?: string }).__PREFLIGHT_SUPPORT_URL__ = url;
    }, SUPPORT_URL);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    const dialog = await openSettings(page);
    const support = dialog.getByTestId("settings-support");
    await expect(support).toHaveAttribute("href", SUPPORT_URL);
    await expect(support).toHaveAttribute("target", "_blank");
    await expect(support).toHaveAttribute("rel", "noopener noreferrer");
    await expect(support).toHaveText(/Buy me a coffee/);

    // It sits directly below the "Made with love" credit, and the boarding pass
    // never carries the back-page line.
    expect(
      await dialog.evaluate((root) => {
        const credit = root.querySelector('a[href="https://www.reddit.com/u/darelphilip"]');
        const coffee = root.querySelector('[data-testid="settings-support"]');
        return Boolean(
          credit &&
            coffee &&
            (credit.compareDocumentPosition(coffee) & Node.DOCUMENT_POSITION_FOLLOWING)
        );
      })
    ).toBe(true);
    await expect(page.getByTestId("edition-support")).toHaveCount(0);

    // Fly first: Diagnostics sits in this same sheet, so the simulator is one
    // tap away without closing and hunting through the boarding card (T18b-c).
    await page.getByTestId("simulate-offline").click();
    await expect(page.getByTestId("offline-banner")).toBeVisible();

    await page.getByTestId("settings-support").click();

    // The tap answers instead of looking dead, and the URL really is queued.
    await expect(page.getByTestId("settings-support-status")).toContainText(
      "Saved for later"
    );
    await expect
      .poll(async () => ((await readTable<{ url: string }>(page, "queuedLinks")) ?? []).length)
      .toBe(1);
    const rows = (await readTable<{ url: string }>(page, "queuedLinks")) ?? [];
    expect(rows[0].url).toBe(SUPPORT_URL);

    const queued = await waitForAnalyticsEvent(page, "offline_link_queued");
    expect(queued.props).toMatchObject({ host: "example.com" });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

/**
 * Issue — the quiet "Install on this phone" row inside the About card.
 *
 * It follows the same platform signals as the post-pack tip: Android gets the ⋮
 * line (or a one-tap button when the browser offered `beforeinstallprompt`),
 * iOS Safari names Share, and a standalone launch gets no row at all. The
 * Android user agent is pinned so the row is provable on both viewports.
 */
const ANDROID_CHROME_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.6478.122 Mobile Safari/537.36";

test.describe("install row", () => {
  test.use({ userAgent: ANDROID_CHROME_UA });

  test("names the Android menu in the About card", async ({ page }) => {
    const errors = watchForErrors(page);
    await gotoApp(page);

    const dialog = await openSettings(page);
    const row = dialog.getByTestId("settings-install");
    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute("data-install-mode", "manual");
    await expect(row).toContainText("Install on this phone");
    await expect(row).toContainText("Add app to Home screen");
    await expect(row.getByTestId("settings-install-app")).toHaveCount(0);

    // Issue fix — only one menu hint. The row used to render the Lucide icon
    // *and* a literal "⋮" glyph, so the hint read "Tap ⋮ ⋮, then …".
    const hint = row.locator("p").last();
    expect(await hint.innerText()).not.toContain("⋮");
    await expect(hint.locator("svg")).toHaveCount(1);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("installs in one tap when the browser offered beforeinstallprompt", async ({ page }) => {
    const errors = watchForErrors(page);
    const harness = await armInstallPrompt(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    await harness.fireInstallPrompt();
    const dialog = await openSettings(page);
    const row = dialog.getByTestId("settings-install");
    await expect(row).toHaveAttribute("data-install-mode", "prompt");

    await dialog.getByTestId("settings-install-app").click();
    await expect.poll(() => harness.installCalls()).toBe(1);

    // Installed → the row retires from the sheet immediately.
    await expect(dialog.getByTestId("settings-install")).toHaveCount(0);

    const event = await waitForAnalyticsEvent(page, "install_prompt_clicked");
    expect(event.props).toEqual({ surface: "settings", outcome: "accepted" });

    await expectNoErrors(errors);
  });

  test("hides the row when the app is already installed", async ({ page }) => {
    const errors = watchForErrors(page);

    await page.addInitScript(() => {
      Object.defineProperty(window.navigator, "standalone", { get: () => true });
    });

    await gotoApp(page);
    const dialog = await openSettings(page);
    await expect(dialog.getByTestId("settings-about-copy")).toBeVisible();
    await expect(dialog.getByTestId("settings-install")).toHaveCount(0);

    await expectNoErrors(errors);
  });
});

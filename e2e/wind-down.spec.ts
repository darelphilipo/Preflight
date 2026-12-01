import { expect, test } from "@playwright/test";
import { mockCatalog, packAndOpenMagazine } from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  readTable,
  watchForErrors,
  waitForAnalyticsEvent,
  type AnalyticsEventRow,
} from "./support/harness";

/**
 * T12b — the Wind Down overlay.
 *
 * The soundscapes themselves are proven in Node (T12a, `wind-down-audio.spec.ts`),
 * so this spec is about the *surface*: it opens from the back of the edition, is
 * a real modal dialog, plays and switches without leaving the page, offers the
 * three sleep-timer choices, dims in one tap, and closes cleanly on Escape with
 * focus handed back. Both viewports must stay free of console errors and
 * horizontal overflow.
 */

test.use({ serviceWorkers: "block" });

test.describe("wind down", () => {
  test.beforeEach(async ({ page }) => {
    await mockCatalog(page);
  });

  test("opens from the edition, plays a synthesized soundscape, switches, and closes on Escape", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await gotoApp(page);
    await packAndOpenMagazine(page);

    await page.getByTestId("open-winddown").click();

    const overlay = page.getByTestId("winddown-overlay");
    await expect(overlay).toBeVisible();
    await expect(overlay).toHaveRole("dialog");
    await expect(overlay).toHaveAttribute("aria-modal", "true");
    await expect(overlay).toHaveAttribute("data-dim", "false");
    await expect(page.getByTestId("winddown-halo")).toBeVisible();

    // The soundscape list is the three T12a recipes, one pressed at a time.
    await expect(page.getByTestId("winddown-soundscape-cabin-rain")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect(page.getByTestId("winddown-soundscape-ocean-waves")).toBeVisible();
    await expect(page.getByTestId("winddown-soundscape-warm-drift")).toBeVisible();

    // Play: the button flips to Pause and the <audio> source is a blob built on
    // this device — never a downloaded asset.
    await page.getByTestId("winddown-play").click();
    await expect(page.getByTestId("winddown-play")).toHaveAttribute("data-playing", "true");
    await expect(page.getByTestId("winddown-play")).toContainText("Pause");

    const source = await page
      .getByTestId("winddown-audio")
      .evaluate((element) => (element as HTMLAudioElement).src);
    expect(source.startsWith("blob:")).toBe(true);
    expect(source).not.toMatch(/^https?:/);

    // Switching soundscape while playing keeps the sound going and moves the
    // pressed state instead of stacking a second player.
    await page.getByTestId("winddown-soundscape-warm-drift").click();
    await expect(page.getByTestId("winddown-soundscape-warm-drift")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect(page.getByTestId("winddown-soundscape-cabin-rain")).toHaveAttribute(
      "aria-pressed",
      "false"
    );
    await expect(page.getByTestId("winddown-play")).toHaveAttribute("data-playing", "true");

    // A real volume control, reachable by thumb.
    const volume = page.getByTestId("winddown-volume");
    await expect(volume).toHaveAttribute("aria-label", "Volume");
    await volume.fill("35");
    await expect(volume).toHaveValue("35");

    await expectNoHorizontalOverflow(page);

    // Escape closes the overlay and hands focus back to the button that opened it.
    await page.keyboard.press("Escape");
    await expect(overlay).toHaveCount(0);
    await expect(page.getByTestId("open-winddown")).toBeFocused();
    await expect(page.getByTestId("cover-story")).toBeVisible();

    expectNoErrors(errors);
  });

  test("sets a sleep timer, reports it privately, dims in one tap and turns the timer off", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await gotoApp(page);
    await packAndOpenMagazine(page);

    await page.getByTestId("open-winddown").click();
    const overlay = page.getByTestId("winddown-overlay");
    await expect(overlay).toBeVisible();

    // 15 / 30 / 60 are all offered, with Off as the honest default.
    await expect(page.getByTestId("winddown-timer-15")).toBeVisible();
    await expect(page.getByTestId("winddown-timer-30")).toBeVisible();
    await expect(page.getByTestId("winddown-timer-60")).toBeVisible();
    await expect(page.getByTestId("winddown-timer-off")).toHaveAttribute("aria-pressed", "true");

    await page.getByTestId("winddown-timer-15").click();
    await expect(page.getByTestId("winddown-timer-15")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("winddown-countdown")).toContainText(/Fades out in 1[45]:\d\d/);

    const timerEvent = await waitForAnalyticsEvent(page, "winddown_timer_set");
    expect(timerEvent.props?.minutes).toBe(15);

    // Dim: the controls step out of the way (inert) and one tap brings them back.
    await page.getByTestId("winddown-dim").click();
    await expect(overlay).toHaveAttribute("data-dim", "true");
    const undim = page.getByTestId("winddown-undim");
    await expect(undim).toBeVisible();
    await expect(undim).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(overlay).toHaveAttribute("data-dim", "false");
    await expect(page.getByTestId("winddown-dim")).toBeVisible();

    // Off retires the countdown and reports minutes: 0 (no timer, no countdown).
    await page.getByTestId("winddown-timer-off").click();
    await expect(page.getByTestId("winddown-countdown")).toHaveCount(0);
    await expect
      .poll(async () => {
        const rows = await readTable<AnalyticsEventRow>(page, "analyticsQueue");
        return rows?.filter((row) => row.name === "winddown_timer_set").at(-1)?.props?.minutes ?? null;
      })
      .toBe(0);

    await expectNoHorizontalOverflow(page);

    await page.getByTestId("winddown-close").click();
    await expect(overlay).toHaveCount(0);

    expectNoErrors(errors);
  });
});

test.describe("wind down with reduced motion", () => {
  test.use({ serviceWorkers: "block", reducedMotion: "reduce" });

  test("the breathing halo is static when the traveller asked for less motion", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await mockCatalog(page);
    await gotoApp(page);
    await packAndOpenMagazine(page);

    await page.getByTestId("open-winddown").click();
    const halo = page.getByTestId("winddown-halo");
    await expect(halo).toBeVisible();

    const animation = await halo.evaluate((element) => getComputedStyle(element).animationName);
    expect(animation).toBe("none");

    await page.getByTestId("winddown-close").click();
    await expect(page.getByTestId("winddown-overlay")).toHaveCount(0);

    expectNoErrors(errors);
  });
});

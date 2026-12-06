import { expect, test } from "@playwright/test";
import { mockCatalog, packAndOpenMagazine } from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  readTable,
  seedTable,
  watchForErrors,
  waitForAnalyticsEvent,
  type AnalyticsEventRow,
} from "./support/harness";

/**
 * T12b — the Wind Down overlay.
 *
 * The two sound files themselves are proven in Node and Chromium (T12a,
 * `wind-down-audio.spec.ts`), so this spec is about the *surface*: it opens from
 * the back of the edition, is a real modal dialog, plays the bundled loop and
 * switches without leaving the page, offers the three sleep-timer choices, dims
 * in one tap, and closes cleanly on Escape with focus handed back. Both
 * viewports must stay free of console errors and horizontal overflow.
 */

test.use({ serviceWorkers: "block" });

test.describe("wind down", () => {
  test.beforeEach(async ({ page }) => {
    await mockCatalog(page);
  });

  test("opens from the edition, plays a bundled loop, switches, and closes on Escape", async ({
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

    // The list is exactly the two bundled loops, one pressed at a time.
    await expect(page.getByTestId("winddown-soundscape-cabin-rain")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect(page.getByTestId("winddown-soundscape-deep-sleep")).toBeVisible();
    // The retired synthesized recipes are gone, not just hidden.
    await expect(page.getByTestId("winddown-soundscape-ocean-waves")).toHaveCount(0);
    await expect(page.getByTestId("winddown-soundscape-warm-drift")).toHaveCount(0);

    // Play: the button flips to Pause and the <audio> points at the bundled file
    // inside the app's own base path — no blob, no third-party host.
    await page.getByTestId("winddown-play").click();
    await expect(page.getByTestId("winddown-play")).toHaveAttribute("data-playing", "true");
    await expect(page.getByTestId("winddown-play")).toContainText("Pause");

    const source = await page
      .getByTestId("winddown-audio")
      .evaluate((element) => (element as HTMLAudioElement).src);
    expect(source).toMatch(/\/audio\/cabin-rain\.m4a$/);
    expect(source.startsWith("blob:")).toBe(false);
    expect(new URL(source).origin).toBe(new URL(page.url()).origin);

    // Switching soundscape while playing keeps the sound going, repoints the one
    // element and moves the pressed state instead of stacking a second player.
    await page.getByTestId("winddown-soundscape-deep-sleep").click();
    await expect(page.getByTestId("winddown-soundscape-deep-sleep")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect(page.getByTestId("winddown-soundscape-cabin-rain")).toHaveAttribute(
      "aria-pressed",
      "false"
    );
    await expect(page.getByTestId("winddown-play")).toHaveAttribute("data-playing", "true");
    await expect
      .poll(() =>
        page
          .getByTestId("winddown-audio")
          .evaluate((element) => (element as HTMLAudioElement).src)
      )
      .toMatch(/\/audio\/deep-sleep\.m4a$/);
    await expect(page.getByTestId("winddown-audio")).toHaveCount(1);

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
  test("remembers the last sound and volume, and stops the sound when it closes", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await gotoApp(page);
    await packAndOpenMagazine(page);

    await page.getByTestId("open-winddown").click();
    const overlay = page.getByTestId("winddown-overlay");
    await expect(overlay).toBeVisible();

    // A first visit starts on the documented defaults.
    await expect(page.getByTestId("winddown-soundscape-cabin-rain")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect(page.getByTestId("winddown-volume")).toHaveValue("70");

    // Choose another sound: the change is reported as an id only.
    await page.getByTestId("winddown-soundscape-deep-sleep").click();
    await expect(page.getByTestId("winddown-soundscape-deep-sleep")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    const changed = await waitForAnalyticsEvent(page, "winddown_soundscape_changed");
    expect(changed.props?.soundscape).toBe("deep-sleep");
    expect(Object.keys(changed.props ?? {})).toEqual(["soundscape"]);

    await page.getByTestId("winddown-volume").fill("42");
    await expect(page.getByTestId("winddown-volume")).toHaveValue("42");

    // Start the sound, then close mid-play. The overlay is the only owner of the
    // player, so closing it must leave real silence behind the magazine.
    await page.getByTestId("winddown-play").click();
    await expect(page.getByTestId("winddown-play")).toHaveAttribute("data-playing", "true");
    await page.evaluate(() => {
      (window as unknown as { __winddownAudio?: HTMLAudioElement }).__winddownAudio =
        document.querySelector<HTMLAudioElement>('[data-testid="winddown-audio"]') ?? undefined;
    });

    await page.getByTestId("winddown-close").click();
    await expect(overlay).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as { __winddownAudio?: HTMLAudioElement }).__winddownAudio?.paused ??
            false
        )
      )
      .toBe(true);

    // Both choices reached the device — the debounced volume write is flushed on
    // close, so a quick tap cannot be lost.
    await expect
      .poll(async () => {
        const rows = await readTable<{ key: string; value: unknown }>(page, "preferences");
        return rows?.find((row) => row.key === "windDownSoundscape")?.value ?? null;
      })
      .toBe("deep-sleep");
    await expect
      .poll(async () => {
        const rows = await readTable<{ key: string; value: unknown }>(page, "preferences");
        const stored = rows?.find((row) => row.key === "windDownVolume")?.value;
        return typeof stored === "number" ? Math.round(stored * 100) : null;
      })
      .toBe(42);

    // Reopening starts where the last night ended.
    await page.getByTestId("open-winddown").click();
    await expect(page.getByTestId("winddown-soundscape-deep-sleep")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect(page.getByTestId("winddown-volume")).toHaveValue("42");

    // …and so does a later launch: reload with the edition still on the device.
    await page.reload();
    await page.getByTestId("open-winddown").click();
    await expect(page.getByTestId("winddown-soundscape-deep-sleep")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect(page.getByTestId("winddown-volume")).toHaveValue("42");

    // The open is reported with the sound it actually started on (id only).
    await expect
      .poll(async () => {
        const rows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
        return rows.filter((row) => row.name === "winddown_started").at(-1)?.props?.soundscape ?? null;
      })
      .toBe("deep-sleep");

    await expectNoHorizontalOverflow(page);
    await page.getByTestId("winddown-close").click();
    await expect(page.getByTestId("winddown-overlay")).toHaveCount(0);

    expectNoErrors(errors);
  });

  /**
   * Issue — two bundled loops: a saved id from the old synthesized build must
   * still open on a real sound. `ocean-waves` and `warm-drift` both became
   * **Deep Sleep**, and the stored preference is corrected in place so the next
   * night never has to migrate again. The one-time
   * `preflight:windDownSoundscape` localStorage bridge is read and retired the
   * same way.
   */
  test("a saved retired sound opens on Deep Sleep instead of silence", async ({ page }) => {
    const errors = watchForErrors(page);
    await gotoApp(page);
    await packAndOpenMagazine(page);

    const storedSoundscape = async (): Promise<unknown> => {
      const rows = await readTable<{ key: string; value: unknown }>(page, "preferences");
      return rows?.find((row) => row.key === "windDownSoundscape")?.value ?? null;
    };

    // 1. A legacy localStorage value is a real claim: it wins on this open,
    //    lands on Deep Sleep and is removed so Dexie becomes the only source.
    await page.evaluate(() => {
      window.localStorage.setItem("preflight:windDownSoundscape", "warm-drift");
    });
    await page.getByTestId("open-winddown").click();
    await expect(page.getByTestId("winddown-soundscape-deep-sleep")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect(page.getByTestId("winddown-soundscape-cabin-rain")).toHaveAttribute(
      "aria-pressed",
      "false"
    );
    await expect
      .poll(() => page.evaluate(() => window.localStorage.getItem("preflight:windDownSoundscape")))
      .toBeNull();
    await expect.poll(storedSoundscape).toBe("deep-sleep");
    await page.getByTestId("winddown-close").click();
    await expect(page.getByTestId("winddown-overlay")).toHaveCount(0);

    // 2. A Dexie row written by the retired build survives a reload too.
    await seedTable(page, "preferences", [
      { key: "windDownSoundscape", value: "ocean-waves", updatedAt: Date.now() },
    ]);
    await page.reload();
    await page.getByTestId("open-winddown").click();
    await expect(page.getByTestId("winddown-soundscape-deep-sleep")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect.poll(storedSoundscape).toBe("deep-sleep");

    // The open receipt names the sound it actually started on (id only).
    await expect
      .poll(async () => {
        const rows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
        return rows.filter((row) => row.name === "winddown_started").at(-1)?.props?.soundscape ?? null;
      })
      .toBe("deep-sleep");

    await page.getByTestId("winddown-close").click();
    await expect(page.getByTestId("winddown-overlay")).toHaveCount(0);

    expectNoErrors(errors);
  });

  /**
   * Issue fix — Browser/Android Back closes Wind Down, never the app.
   *
   * The overlay is lazy-loaded at the very bottom of the Edition, so its history
   * entry is pushed in a layout effect (before paint). One Back must dismiss the
   * night surface, keep `#edition` on screen with the Edition tab lit, and stop
   * the sound; only a second Back leaves the Edition.
   */
  test("Browser Back closes Wind Down and keeps the Edition on screen", async ({ page }) => {
    const errors = watchForErrors(page);
    await gotoApp(page);
    await packAndOpenMagazine(page);

    await page.getByTestId("open-winddown").click();
    await expect(page.getByTestId("winddown-overlay")).toBeVisible();
    // Issue fix — the overlay owns a real URL entry (`#edition~preflightWindDown`),
    // so a real Chrome Back has an address to step off.
    await expect(page).toHaveURL(/#edition~preflightWindDown$/);

    await page.goBack();

    await expect(page.getByTestId("winddown-overlay")).toHaveCount(0);
    await expect(page).toHaveURL(/#edition$/);
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await expect(page.getByTestId("story-list")).toBeVisible();
    await expect(primaryNav(page).getByRole("button", { name: "Edition" })).toHaveAttribute(
      "aria-current",
      "page"
    );

    // The overlay left no stray entry: the next Back returns to the boarding card.
    await page.goBack();
    await expect(page).toHaveURL(/#preflight$/);
    await expect(page.getByTestId("boarding-pass-header")).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

test.describe("wind down covers the whole viewport", () => {
  test.use({ serviceWorkers: "block" });

  test("the night surface reaches the right edge in Light theme, and gives the page back on close", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await mockCatalog(page);
    await gotoApp(page);
    await packAndOpenMagazine(page);

    // The strip was reported in Light theme: on desktop the cream page scrollbar
    // painted beside the OLED surface. Start from Light on purpose.
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "light";
    });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    await page.getByTestId("open-winddown").click();
    const overlay = page.getByTestId("winddown-overlay");
    await expect(overlay).toBeVisible();

    // 1. The painted box really is the viewport: no gap on any edge.
    const geometry = await page.evaluate(() => {
      const element = document.querySelector('[data-testid="winddown-overlay"]');
      if (!element) return null;
      const box = element.getBoundingClientRect();
      const root = document.documentElement;
      return {
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        rootClientWidth: root.clientWidth,
        rootOverflow: getComputedStyle(root).overflow,
        colorScheme: getComputedStyle(element).colorScheme,
        backgroundColor: getComputedStyle(element).backgroundColor,
      };
    });

    expect(geometry).not.toBeNull();
    // Issue #85 — Cabin Night obsidian, not pure black.
    expect(geometry!.backgroundColor).toBe("rgb(11, 14, 20)");
    expect(Math.abs(geometry!.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(geometry!.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(geometry!.width - geometry!.innerWidth)).toBeLessThanOrEqual(1);
    expect(Math.abs(geometry!.height - geometry!.innerHeight)).toBeLessThanOrEqual(1);

    // 2. Nothing is left for the root scrollbar to paint in: locking `html` (not
    // just `body`) removes the scrollbar *and* its reserved gutter, so
    // `clientWidth` is the full viewport width while the overlay is open.
    expect(geometry!.rootOverflow).toBe("hidden");
    expect(geometry!.rootClientWidth).toBe(geometry!.innerWidth);

    // 3. The overlay's own scrollbar can never be painted light either — it is a
    // dark surface in every cabin light, so it declares `color-scheme: dark`.
    expect(geometry!.colorScheme).toBe("dark");

    // No sideways overflow creeps in from the root lock.
    await expectNoHorizontalOverflow(page);

    // 4. Closing hands the page back exactly as it was.
    await page.getByTestId("winddown-close").click();
    await expect(overlay).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(() => ({
          rootOverflow: document.documentElement.style.overflow,
          rootGutter: document.documentElement.style.scrollbarGutter,
          bodyOverflow: document.body.style.overflow,
          bodyPadding: document.body.style.paddingRight,
        }))
      )
      .toEqual({ rootOverflow: "", rootGutter: "", bodyOverflow: "", bodyPadding: "" });

    // The magazine still scrolls (a locked root would silently freeze the page).
    const restored = await page.evaluate(() => ({
      rootOverflow: getComputedStyle(document.documentElement).overflow,
      scrollable: document.documentElement.scrollHeight >= document.documentElement.clientHeight,
    }));
    expect(restored.rootOverflow).not.toBe("hidden");
    expect(restored.scrollable).toBe(true);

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

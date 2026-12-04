import { expect, test, type Page } from "@playwright/test";
import {
  mockCatalog,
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

/**
 * T16a+c-b — the cabin reader's live `~Xm left` / `% read` pill.
 *
 * Every test runs on BOTH viewports (`mobile` 390x844 and `desktop` 1280x800).
 * The bar used to spend its free space on `-` / `+` size buttons; the `Aa`
 * popover (T16a+c-a) freed that room, and this pill now sits in it: a quiet
 * readout of the minutes still to read that updates on every scroll, and — one
 * tap later — the percentage read. The choice is a preference, so it follows the
 * traveller to the next story and across a reload.
 */

test.use({ serviceWorkers: "block" });

type PreferenceRow = { key: string; value: unknown };
type ArticleStateRow = { id: string; scrollProgress: number };

async function openPackedEdition(page: Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
}

async function openCoverStory(page: Page): Promise<void> {
  await page.getByTestId("open-cover-story").click();
  await expect(page.getByTestId("article-reader")).toBeVisible();
}

/** Scroll the reader's own column, not the window. */
async function scrollReader(page: Page, fraction: number): Promise<void> {
  await page.getByTestId("reader-scroll").evaluate((element, ratio) => {
    const max = element.scrollHeight - element.clientHeight;
    element.scrollTop = max * ratio;
  }, fraction);
}

/**
 * Reading down hides the bar by design. Wait for that scroll to be handled, then
 * nudge back up 12px: a bigger jump would change how much is read, and an
 * earlier nudge can be swallowed by a coalesced scroll event.
 */
async function peekBar(page: Page): Promise<void> {
  await expect(page.getByTestId("reader-bar")).toHaveAttribute("data-hidden", "true");
  await page.getByTestId("reader-scroll").evaluate((element) => {
    element.scrollTop = Math.max(0, element.scrollTop - 12);
  });
  await expect(page.getByTestId("reader-bar")).toHaveAttribute("data-hidden", "false");
}

test.describe("reader progress pill", () => {
  test("counts the minutes left on every scroll and flips to percent on one tap", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);
    await openCoverStory(page);

    const pill = page.getByTestId("reader-progress-pill");
    const value = page.getByTestId("reader-progress-value");

    // The fixture's cover story is priced at 14 minutes and is untouched.
    await expect(pill).toHaveAttribute("data-mode", "remaining");
    await expect(value).toHaveText("~14m");
    await expect(pill).toHaveAccessibleName(/About 14 minutes left/);

    // Halfway through, the pill says roughly seven minutes remain.
    await scrollReader(page, 0.5);
    await peekBar(page);
    await expect(pill).toHaveAttribute("data-mode", "remaining");
    await expect
      .poll(async () => Number(await pill.getAttribute("data-value")))
      .toBeGreaterThanOrEqual(6);
    expect(Number(await pill.getAttribute("data-value"))).toBeLessThanOrEqual(8);
    await expect(value).toHaveText(/^~\d+m$/);

    // One tap flips the unit and reads back the share already read.
    await pill.click();
    await expect(pill).toHaveAttribute("data-mode", "percent");
    await expect
      .poll(async () => Number(await pill.getAttribute("data-value")))
      .toBeGreaterThanOrEqual(48);
    await expect(value).toHaveText(/^(4[7-9]|5[0-3])%$/);
    await expect(pill).toHaveAccessibleName(/% read\. Show time left/);

    // Anonymous slug only — the story title never rides along.
    const changed = await waitForAnalyticsEvent(page, "reader_progress_mode_changed");
    expect(changed.props).toMatchObject({ mode: "percent" });
    expect(JSON.stringify(changed.props)).not.toContain("tech story 1");

    // The percentage keeps tracking the reader.
    await scrollReader(page, 0.8);
    await peekBar(page);
    await expect
      .poll(async () => Number(await pill.getAttribute("data-value")))
      .toBeGreaterThanOrEqual(76);
    await expect(value).toHaveText(/^[7-9]\d%$/);

    // The unit is a preference: it must still be `%` after a reload.
    await expect
      .poll(async () => {
        const rows = (await readTable<ArticleStateRow>(page, "articles")) ?? [];
        return rows.find((row) => row.id === "tech-1")?.scrollProgress ?? 0;
      })
      .toBeGreaterThan(0.7);

    await page.reload({ waitUntil: "domcontentloaded" });
    await primaryNav(page).getByRole("button", { name: "Edition" }).click();
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await openCoverStory(page);

    await expect(page.getByTestId("reader-progress-pill")).toHaveAttribute(
      "data-mode",
      "percent"
    );
    await expect(page.getByTestId("reader-progress-value")).toHaveText(/^[7-9]\d%$/);

    // A keyboard user can flip it back, and the choice is stored again.
    await page.getByTestId("reader-progress-pill").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("reader-progress-pill")).toHaveAttribute(
      "data-mode",
      "remaining"
    );
    await expect
      .poll(async () => {
        const rows =
          (await readTable<PreferenceRow>(page, "preferences")) ?? [];
        return rows.find((row) => row.key === "readerProgressMode")?.value ?? "";
      })
      .toBe("remaining");
    await expect
      .poll(async () => {
        const rows = (await readTable<{ name: string; props: { mode?: string } }>(
          page,
          "analyticsQueue"
        )) ?? [];
        return rows
          .filter((row) => row.name === "reader_progress_mode_changed")
          .at(-1)?.props.mode;
      })
      .toBe("remaining");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("reads Done at the very end and keeps five thumb-sized controls on a 375px phone", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    // The narrowest phone the product supports — the bar must not crowd here.
    await page.setViewportSize({ width: 375, height: 667 });
    await openPackedEdition(page);
    await openCoverStory(page);

    const bar = page.getByTestId("reader-bar");
    const pill = page.getByTestId("reader-progress-pill");

    await scrollReader(page, 1);
    await peekBar(page);

    // The last line is in view: the story is finished, so the pill stops
    // promising minutes that no longer exist.
    await expect(pill).toHaveAttribute("data-mode", "done");
    await expect(page.getByTestId("reader-progress-value")).toHaveText("Done");
    await expect(page.getByTestId("reader-finished")).toBeVisible();

    // Five controls, each at least 44x44, all one line tall (no wrapped labels).
    const controlIds = [
      "reader-back",
      "reader-theme",
      "reader-progress-pill",
      "reader-typography",
      "reader-bookmark",
    ];

    for (const id of controlIds) {
      const box = await page.getByTestId(id).boundingBox();
      expect(box, `${id} is laid out`).not.toBeNull();
      expect(box!.width, `${id} is wide enough`).toBeGreaterThanOrEqual(43.5);
      expect(box!.height, `${id} is tall enough`).toBeGreaterThanOrEqual(43.5);
      expect(box!.height, `${id} label does not wrap`).toBeLessThanOrEqual(60);
    }

    // Nothing spills sideways out of the bar or off the phone.
    expect(
      await bar.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)
    ).toBe(true);
    const barBox = await bar.boundingBox();
    expect(barBox).not.toBeNull();
    expect(barBox!.width).toBeLessThanOrEqual(375);

    // Back is still exactly one tap, and the story closes as before.
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

import { expect, test, type Page } from "@playwright/test";
import {
  CATALOG_TOPICS,
  mockCatalog,
  mockReaderImageCatalog,
  packAndOpenMagazine,
  waitForBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";

/**
 * T16a+c-a — the cabin reader's `Aa` typography popover.
 *
 * Every test runs on BOTH viewports (`mobile` 390x844 and `desktop` 1280x800).
 * The bar used to carry permanent `-` / `+` size controls; type is now a
 * set-and-forget choice one tap away, so the three settings (size, typeface,
 * line spacing) must apply instantly, survive a reload, and dismiss cleanly on
 * Escape, an outside tap and browser Back.
 */

test.use({ serviceWorkers: "block" });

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

/** A long story whose publisher wraps it in boxes, as the Guardian and Polygon do. */
async function openLongStory(page: Page): Promise<void> {
  await mockReaderImageCatalog(page);
  const words = "word ".repeat(120);
  await page.route("**/data/topics/tech.json", (route) =>
    route.fulfill({
      json: {
        ...CATALOG_TOPICS.tech,
        articles: CATALOG_TOPICS.tech.articles.map((article) =>
          article.id === "tech-1"
            ? {
                ...article,
                html: `<div><div><p id="a">${words}</p><p id="b">${words}</p><figure><picture><img id="pic" src="./data/images/reader-diagram.webp" alt="Engine" /></picture><figcaption id="cap">The engine</figcaption></figure><p id="c">${words}</p><p>${words}</p><p>${words}</p><p>${words}</p></div></div>`,
              }
            : article
        ),
      },
    })
  );
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
  await openCoverStory(page);
}

/** The story body's live type metrics, read from the real computed styles. */
async function bodyType(page: Page): Promise<{
  fontSize: number;
  lineHeightRatio: number;
  fontFamily: string;
}> {
  return page.getByTestId("reader-body").evaluate((element) => {
    const style = window.getComputedStyle(element);
    const fontSize = Number.parseFloat(style.fontSize);
    const lineHeight = Number.parseFloat(style.lineHeight);
    return {
      fontSize,
      lineHeightRatio: lineHeight / fontSize,
      fontFamily: style.fontFamily,
    };
  });
}

test.describe("reader typography popover", () => {
  test("the Aa popover applies size, typeface and spacing, and remembers them", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);
    await openCoverStory(page);

    // The bar shows one `Aa` instead of the old inline size controls.
    const trigger = page.getByTestId("reader-typography");
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByTestId("reader-typography-popover")).toHaveCount(0);
    await expect(page.getByTestId("reader-font-up")).toHaveCount(0);

    await trigger.click();
    await expect(page.getByTestId("reader-typography-popover")).toBeVisible();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByTestId("reader-font-size")).toHaveText("18");

    // Issue fix — the default (Calm) leading is 1.6: tighter than the old 1.72
    // so more of a phone story fits on screen without crowding the lines.
    const calm = await bodyType(page);
    expect(calm.lineHeightRatio).toBeGreaterThan(1.58);
    expect(calm.lineHeightRatio).toBeLessThan(1.62);

    // Font size.
    await page.getByTestId("reader-font-up").click();
    await expect(page.getByTestId("reader-font-size")).toHaveText("19");
    await expect.poll(async () => (await bodyType(page)).fontSize).toBe(19);

    // Typeface — the easiest proof is the resolved stack containing sans-serif.
    await page.getByTestId("reader-typeface-sans").click();
    await expect(page.getByTestId("reader-typeface-sans")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect
      .poll(async () => (await bodyType(page)).fontFamily)
      .toContain("sans-serif");

    // Line spacing — Compact tightens below the 1.6 default, Airy opens well
    // above it. Both are 44px segmented choices.
    await page.getByTestId("reader-spacing-compact").click();
    await expect(page.getByTestId("reader-spacing-compact")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect
      .poll(async () => (await bodyType(page)).lineHeightRatio)
      .toBeLessThan(1.5);

    await page.getByTestId("reader-spacing-airy").click();
    await expect(page.getByTestId("reader-spacing-airy")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect
      .poll(async () => (await bodyType(page)).lineHeightRatio)
      .toBeGreaterThan(1.85);

    // Anonymous slugs only: no story title, no passage, no words per minute.
    const changed = await waitForAnalyticsEvent(page, "typography_changed");
    expect(changed.props).toMatchObject({ typeface: "sans", spacing: "airy" });
    expect(JSON.stringify(changed.props)).not.toContain("tech story 1");

    await expectNoHorizontalOverflow(page);

    // All three choices survive a reload.
    await page.reload({ waitUntil: "domcontentloaded" });
    // The story that was open comes back by itself.
    await expect(page.getByTestId("article-reader")).toBeVisible();

    await expect.poll(async () => (await bodyType(page)).fontSize).toBe(19);
    await expect
      .poll(async () => (await bodyType(page)).fontFamily)
      .toContain("sans-serif");
    await expect
      .poll(async () => (await bodyType(page)).lineHeightRatio)
      .toBeGreaterThan(1.85);

    // The popover opens on the stored choices rather than the defaults.
    await page.getByTestId("reader-typography").click();
    await expect(page.getByTestId("reader-font-size")).toHaveText("19");
    await expect(page.getByTestId("reader-typeface-sans")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect(page.getByTestId("reader-spacing-airy")).toHaveAttribute(
      "aria-pressed",
      "true"
    );

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("Escape, an outside tap and browser Back dismiss the popover, not the story", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await openPackedEdition(page);
    await openCoverStory(page);

    const popover = page.getByTestId("reader-typography-popover");

    // Escape peels off the popover only.
    await page.getByTestId("reader-typography").click();
    await expect(popover).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await expect(page.getByTestId("reader-typography")).toHaveAttribute(
      "aria-expanded",
      "false"
    );

    // A tap on the story dismisses it too.
    await page.getByTestId("reader-typography").click();
    await expect(popover).toBeVisible();
    await page.getByTestId("reader-title").click();
    await expect(popover).toHaveCount(0);
    await expect(page.getByTestId("article-reader")).toBeVisible();

    // Browser/Android Back returns to the story, never out of it.
    await page.getByTestId("reader-typography").click();
    await expect(popover).toBeVisible();
    await expect(page).toHaveURL(/#article\/tech-1~preflightTypography$/);
    await page.goBack();
    await expect(popover).toHaveCount(0);
    await expect(page).toHaveURL(/#article\/tech-1$/);
    await expect(page.getByTestId("article-reader")).toBeVisible();
    await expect(page.getByTestId("reader-title")).toHaveText("tech story 1");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("rapid size taps keep the text panel and bar, even past the largest size", async ({ page }) => {
    await openLongStory(page);
    const popover = page.getByTestId("reader-typography-popover");
    const bigger = popover.getByRole("button", { name: "Larger text" });

    await page.getByTestId("reader-typography").click();
    await expect(popover).toBeVisible();
    const box = (await bigger.boundingBox())!;
    for (let tap = 0; tap < 10; tap += 1) {
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      // The page moving under the panel, as bigger text makes it do.
      await page.getByTestId("reader-scroll").evaluate((el) => el.scrollBy(0, 40));
    }
    await expect(bigger).toBeDisabled();
    await page.waitForTimeout(300);
    await expect(popover).toBeVisible();
    await expect(page.getByTestId("reader-bar")).toHaveAttribute("data-hidden", "false");
  });

  test("a message leaves with the bar instead of covering the text", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "share", { value: undefined, configurable: true });
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText: async () => undefined },
        configurable: true,
      });
    });
    await openLongStory(page);
    await page.getByTestId("reader-share").click();
    await expect(page.getByTestId("reader-toast")).toBeVisible();
    await page.getByTestId("reader-scroll").evaluate((el) => el.scrollBy(0, 200));
    await expect(page.getByTestId("reader-bar")).toHaveAttribute("data-hidden", "true");
    await expect(page.getByTestId("reader-toast")).toHaveCount(0, { timeout: 700 });
  });

  test("paragraphs, photos and captions keep their distance inside a publisher's boxes", async ({
    page,
  }) => {
    await openLongStory(page);
    const gaps = await page.getByTestId("reader-body").evaluate((body) => {
      const top = (id: string) => body.querySelector(`#${id}`)!.getBoundingClientRect().top;
      const bottom = (id: string) => body.querySelector(`#${id}`)!.getBoundingClientRect().bottom;
      return {
        paragraphs: top("b") - bottom("a"),
        photo: top("pic") - bottom("b"),
        caption: top("cap") - bottom("pic"),
        after: top("c") - bottom("cap"),
      };
    });
    expect(gaps.paragraphs).toBeGreaterThan(16);
    expect(gaps.photo).toBeGreaterThan(24);
    expect(gaps.caption).toBeGreaterThan(2);
    expect(gaps.caption).toBeLessThan(14);
    expect(gaps.after).toBeGreaterThan(24);
  });
});

import { expect, test, type Page } from "@playwright/test";
import {
  CATALOG_TOPICS,
  mockCatalog,
  packAndOpenMagazine,
  pngBytes,
  waitForBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";

/** Leaving a story and coming back to the same place in it. */

test.use({ serviceWorkers: "block" });

const PHOTOS = Array.from({ length: 40 }, (_, i) => `./data/images/spot-${i + 1}.webp`);

/** The cover, `tech-1`, is a list of 40 photos; everything else is text. */
async function openEdition(page: Page): Promise<void> {
  await mockCatalog(page);
  await page.route("**/data/images/spot-*.webp", (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: pngBytes(400, 300) })
  );
  await page.route("**/data/topics/tech.json", (route) => {
    const topic = structuredClone(CATALOG_TOPICS.tech);
    Object.assign(topic.articles[0], {
      html: PHOTOS.map(
        (src, i) => `<h2>Spot ${i + 1}</h2><img src="${src}" alt="" loading="lazy"><p>Words here.</p>`
      ).join(""),
      imageUrls: PHOTOS,
      heroImage: PHOTOS[0],
    });
    return route.fulfill({ json: topic });
  });
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
}

const reader = (page: Page) => page.getByTestId("article-reader");

async function openCover(page: Page): Promise<void> {
  await page.getByTestId("open-cover-story").click();
  await expect(reader(page)).toBeVisible();
}

/** Read down to a heading, a screen at a time so the photos load on the way. */
async function readTo(page: Page, heading: string): Promise<void> {
  await page.getByTestId("reader-scroll").evaluate(async (el, name) => {
    const target = [...el.querySelectorAll("h2")].find((h) => h.textContent === name)!;
    for (let step = 0; step < 200; step += 1) {
      const away = target.getBoundingClientRect().top - el.getBoundingClientRect().top - 60;
      if (Math.abs(away) < 2) break;
      el.scrollTop += Math.max(-500, Math.min(500, away));
      await new Promise((resolve) => setTimeout(resolve, 16));
    }
  }, heading);
}

/** The heading nearest the top of the reader. */
const topHeading = (page: Page) =>
  page.getByTestId("reader-scroll").evaluate((el) => {
    const top = el.getBoundingClientRect().top;
    const first = [...el.querySelectorAll("h2")].find(
      (h) => h.getBoundingClientRect().bottom > top + 40
    );
    return first?.textContent ?? "";
  });

/** What a phone does when someone switches to another app. */
const hideApp = (page: Page) =>
  page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });

test("a photo list reopens at the same photo after the phone closed the app", async ({ page }) => {
  const errors = watchForErrors(page);
  await openEdition(page);
  await openCover(page);
  await readTo(page, "Spot 25");
  await expect.poll(() => topHeading(page)).toBe("Spot 25");
  // Saved the moment the app is left, without waiting for the usual pause.
  await hideApp(page);

  // Twice: coming back must not move the saved place either.
  for (let visit = 0; visit < 2; visit += 1) {
    await page.goto("about:blank");
    await page.goto("./", { waitUntil: "domcontentloaded" });
    await expect(reader(page)).toBeVisible();
    await expect.poll(() => topHeading(page)).toBe("Spot 25");
    // Still there once the photos around it have loaded.
    await page.waitForTimeout(600);
    expect(await topHeading(page)).toBe("Spot 25");
  }

  // Back leaves the story for the reading list, and closing it ends the reopening.
  await page.goBack();
  await expect(reader(page)).toHaveCount(0);
  await expect(page).toHaveURL(/#read$/);
  await page.goto("about:blank");
  await gotoApp(page);
  await waitForBoardingCard(page);
  await expect(reader(page)).toHaveCount(0);
  expectNoErrors(errors);
});

test("a reload keeps the story, and Back still takes one press per step", async ({ page }) => {
  await openEdition(page);
  await openCover(page);
  const first = page.url();
  await page.getByTestId("reader-next").click();
  await expect(page).not.toHaveURL(first);
  const second = page.url();

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(reader(page)).toBeVisible();
  await expect(page).toHaveURL(second);
  await page.goBack();
  await expect(page).toHaveURL(first);
  await expect(reader(page)).toBeVisible();
  await page.goBack();
  await expect(reader(page)).toHaveCount(0);
  await expect(page).toHaveURL(/#read$/);

  // The reader's own Back button steps out of a reloaded story just as cleanly.
  // (Whichever story leads now: reaching the end above may have finished the first.)
  await openCover(page);
  const cover = page.url();
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(reader(page)).toBeVisible();
  await expect(page).toHaveURL(cover);
  await page.getByTestId("reader-back").click();
  await expect(reader(page)).toHaveCount(0);
  await expect(page).toHaveURL(/#read$/);
  await page.goBack();
  await expect(page).toHaveURL(/#preflight$/);
});

test("a kept story reopens on the Saved tab", async ({ page }) => {
  await openEdition(page);
  await openCover(page);
  await page.getByTestId("reader-bookmark").click();
  await page.getByTestId("reader-back").click();
  await page.getByRole("navigation", { name: "Primary" }).getByRole("button", { name: "Saved" }).click();
  await page.getByTestId("open-saved-tech-1").click();
  await expect(reader(page)).toBeVisible();

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(reader(page)).toBeVisible();
  await expect(page).toHaveURL(/#article\/tech-1$/);
  await page.goBack();
  await expect(reader(page)).toHaveCount(0);
  await expect(page).toHaveURL(/#saved$/);
});

test("Continue reading leads back to a half-read story until it is finished", async ({ page }) => {
  const errors = watchForErrors(page);
  await openEdition(page);
  const card = page.getByTestId("continue-reading");
  await expect(page.getByTestId("cover-story")).toBeVisible();
  await expect(card).toHaveCount(0);

  await openCover(page);
  await readTo(page, "Spot 18");
  await page.goBack();
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute("data-story-id", "tech-1");
  await expect(card).toContainText(/Continue reading · \d+ min left/i);
  expect((await card.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expectNoHorizontalOverflow(page);

  await card.click();
  await expect(reader(page)).toBeVisible();
  await expect.poll(() => topHeading(page)).toBe("Spot 18");
  const event = await waitForAnalyticsEvent(page, "continue_reading_opened");
  expect(event.props).toEqual({ topicId: "tech" });

  await readTo(page, "Spot 40");
  await page.getByTestId("reader-scroll").evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect.poll(() =>
    page.getByTestId("reader-progress").getAttribute("data-progress").then(Number)
  ).toBeGreaterThan(0.95);
  await page.goBack();
  await expect(reader(page)).toHaveCount(0);
  await expect(card).toHaveCount(0);
  expectNoErrors(errors);
});

test("a story left more than a day ago waits in the list instead", async ({ page }) => {
  await openEdition(page);
  await openCover(page);
  await page.goto("about:blank");
  // Leaving notes the time, so the note is aged before the app starts again.
  await page.addInitScript(() => {
    const key = "preflight:openStory";
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    if (saved) localStorage.setItem(key, JSON.stringify({ ...saved, at: saved.at - 25 * 3_600_000 }));
  });
  await gotoApp(page);
  await waitForBoardingCard(page);
  await expect(reader(page)).toHaveCount(0);
});

test("a finished story starts from the top again", async ({ page }) => {
  await openEdition(page);
  await openCover(page);
  await readTo(page, "Spot 40");
  await page.getByTestId("reader-scroll").evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect
    .poll(() => page.getByTestId("reader-progress").getAttribute("data-progress").then(Number))
    .toBeGreaterThan(0.98);

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(reader(page)).toBeVisible();
  // Long enough for the photos to load, which is what used to move the page.
  await page.waitForTimeout(600);
  expect(await page.getByTestId("reader-scroll").evaluate((el) => el.scrollTop)).toBeLessThan(5);
  await expect(page.getByTestId("reader-back")).toBeVisible();
});

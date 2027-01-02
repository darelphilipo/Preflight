import { expect, test, type Page } from "@playwright/test";
import {
  CATALOG_INDEX,
  LANDING_CATALOG_INDEX,
  mockCatalog,
  packAndOpenMagazine,
  pngBytes,
  waitForBoardingCard,
  waitForLandingBoardingCard,
} from "./support/catalogFixture";
import {
  contentFloor,
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  watchForErrors,
} from "./support/harness";

/** The home page's cover, and the layout around it on a phone and a desktop. */

test.use({ serviceWorkers: "block" });

const onMobile = () => test.info().project.name === "mobile";

/** Eight teasers with a photo each, so the cover has stories left after the peek. */
async function mockCovers(page: Page, cover = true): Promise<string[]> {
  await mockCatalog(page);
  const base = CATALOG_INDEX.samples![0];
  const samples = Array.from({ length: 8 }, (_, index) => ({
    ...base,
    id: `tech-${index + 1}`,
    title: `Cover story ${index + 1}`,
    heroImage: `./data/images/cover-${index + 1}.webp`,
    ...(cover ? { cover: true } : {}),
  }));
  await page.route("**/data/index.json", (route) =>
    route.fulfill({ json: { ...CATALOG_INDEX, samples } })
  );
  const asked: string[] = [];
  await page.route("**/data/images/cover-*.webp", (route) => {
    asked.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 200, contentType: "image/png", body: pngBytes(840, 480) });
  });
  return asked;
}

/** The eleven topics of the real site, so the chips wrap as they do there. */
async function mockLandingTopics(page: Page): Promise<void> {
  await page.route("**/data/index.json", (route) =>
    route.fulfill({
      json: {
        ...LANDING_CATALOG_INDEX,
        samples: [
          {
            ...CATALOG_INDEX.samples![0],
            topicId: "world",
            heroImage: "./data/images/cover-1.webp",
            cover: true,
          },
        ],
      },
    })
  );
}

const currentPhoto = (page: Page) =>
  page.locator('[data-testid="home-cover-photo"][data-current="true"]');

test("the cover fades to the next story, and pauses on request", async ({ page }) => {
  const errors = watchForErrors(page);
  await mockCovers(page);
  await gotoApp(page);
  await waitForBoardingCard(page);

  const teaser = page.getByTestId("try-one-story");
  const first = (await teaser.getAttribute("data-sample-id"))!;
  await expect(currentPhoto(page)).toHaveCSS("opacity", "1");
  // Only the first photo is loaded up front.
  await expect(page.getByTestId("home-cover-photo")).toHaveCount(1);

  await expect(teaser).not.toHaveAttribute("data-sample-id", first, { timeout: 12_000 });
  const second = (await teaser.getAttribute("data-sample-id"))!;
  await expect(currentPhoto(page)).toHaveAttribute(
    "src",
    new RegExp(`cover-${second.split("-")[1]}\\.webp$`)
  );

  const pause = page.getByTestId("cover-pause");
  await expect(pause).toHaveAccessibleName("Pause slideshow");
  const box = (await pause.boundingBox())!;
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  await pause.click();
  await expect(pause).toHaveAccessibleName("Play slideshow");
  await page.waitForTimeout(7_000);
  await expect(teaser).toHaveAttribute("data-sample-id", second);

  // The peek below never repeats what the cover shows.
  await expect(page.getByTestId(`preview-card-${second}`)).toHaveCount(0);
  expectNoErrors(errors);
});

test("tapping the cover opens the story it shows, and Back returns", async ({ page }) => {
  await mockCovers(page);
  // The fixture's topic file holds this story, so make it the only teaser.
  await page.route("**/data/index.json", (route) =>
    route.fulfill({
      json: {
        ...CATALOG_INDEX,
        samples: [
          { ...CATALOG_INDEX.samples![0], heroImage: "./data/images/cover-1.webp", cover: true },
        ],
      },
    })
  );
  await gotoApp(page);
  await waitForBoardingCard(page);

  // One story: nothing to fade to, so there is nothing to pause.
  await expect(page.getByTestId("cover-pause")).toHaveCount(0);
  await page.getByTestId("try-one-story").click();
  await expect(page.getByTestId("reader-title")).toHaveText("tech story 1");

  await page.goBack();
  await expect(page.getByTestId("article-reader")).toHaveCount(0);
  await expect(page.getByTestId("home-cover")).toBeVisible();
  await expect(primaryNav(page).getByRole("button", { name: "Preflight" })).toHaveAttribute(
    "aria-current",
    "page"
  );
});

test("reduced motion shows one still photo and loads no others", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const asked = await mockCovers(page);
  await gotoApp(page);
  await waitForBoardingCard(page);

  await expect(currentPhoto(page)).toBeVisible();
  await expect(page.getByTestId("cover-pause")).toHaveCount(0);
  const first = await page.getByTestId("try-one-story").getAttribute("data-sample-id");
  await page.waitForTimeout(7_000);
  await expect(page.getByTestId("try-one-story")).toHaveAttribute("data-sample-id", first!);
  await expect(page.getByTestId("home-cover-photo")).toHaveCount(1);
  expect(asked.length).toBeGreaterThan(0);
});

test("a photo that is not good enough is never blown up", async ({ page }) => {
  await mockCovers(page, false);
  await gotoApp(page);
  await waitForBoardingCard(page);

  await expect(page.getByTestId("try-one-story")).toBeVisible();
  await expect(page.getByTestId("home-cover-photo")).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
});

/** Every downloaded photo is upright, and so no good as a cover, unless listed. */
async function downloadWithPhotos(page: Page, wide: string[]): Promise<void> {
  await mockCatalog(page);
  await page.route("**/data/images/**", (route) => {
    const name = new URL(route.request().url()).pathname.split("/").pop()!;
    const [width, height] = wide.includes(name) ? [840, 480] : [480, 840];
    return route.fulfill({
      status: 200,
      contentType: "image/png",
      body: pngBytes(width, height),
    });
  });
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
  await primaryNav(page).getByRole("button", { name: "Preflight" }).click();
  await expect(page.getByTestId("flight-ready")).toBeVisible();
}

/** The photo on show is the wide one, whatever address it came from. */
async function expectWideCover(page: Page): Promise<void> {
  await expect(currentPhoto(page)).toHaveCSS("opacity", "1");
  expect(
    await currentPhoto(page).evaluate((image: HTMLImageElement) => image.naturalWidth)
  ).toBe(840);
}

test("after a download the cover passes over photos it cannot use", async ({ page }) => {
  const errors = watchForErrors(page);
  await downloadWithPhotos(page, ["science-2.webp"]);
  await expectWideCover(page);

  // The same on the next visit, when nothing of the cover is in memory.
  await page.reload();
  await expectWideCover(page);
  expectNoErrors(errors);
});

test("the cover uses the saved photo when image requests stall or fail", async ({ page }) => {
  await downloadWithPhotos(page, ["science-2.webp"]);
  for (const answer of ["stall", "fail"]) {
    await page.unroute("**/data/images/**");
    // No answer at all, as on a very weak connection; then a plain failure.
    await page.route("**/data/images/**", (route) =>
      answer === "fail" ? route.abort() : undefined
    );
    await page.reload();
    await expectWideCover(page);
  }
});

test("with no usable photo the cover is a slim band, not an empty block", async ({ page }) => {
  await downloadWithPhotos(page, []);
  const cover = page.getByTestId("home-cover");
  await expect(cover).toHaveAttribute("data-photo", "false");
  await expect(page.getByTestId("home-cover-photo")).toHaveCount(0);
  if (onMobile()) {
    await expect.poll(async () => (await cover.boundingBox())!.height).toBeLessThan(120);
  }
  await expectNoHorizontalOverflow(page);
});

test("with only News chosen, the cover borrows a calm story from another topic", async ({ page }) => {
  await mockCovers(page);
  const [news, other] = CATALOG_INDEX.topics;
  const base = CATALOG_INDEX.samples![0];
  await page.route("**/data/index.json", (route) =>
    route.fulfill({
      json: {
        ...CATALOG_INDEX,
        samples: [
          { ...base, id: "n1", topicId: news.id, heroImage: "./data/images/cover-1.webp" },
          { ...base, id: "o1", topicId: other.id, heroImage: "./data/images/cover-2.webp", cover: true },
        ],
      },
    })
  );
  await gotoApp(page);
  await waitForBoardingCard(page);
  const pill = page.getByTestId(`topic-pill-${other.id}`);
  if ((await pill.getAttribute("aria-pressed")) === "true") await pill.click();

  await expect(page.getByTestId("try-one-story")).toHaveAttribute("data-sample-id", "o1");
  await expect(currentPhoto(page)).toHaveAttribute("src", /cover-2\.webp$/);
});

test("the header is solid the moment the page scrolls", async ({ page }) => {
  await mockCovers(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  const colour = await page.evaluate(async () => {
    window.scrollTo(0, 80);
    const header = document.querySelector('[data-testid="app-header"]')!;
    while (header.getAttribute("data-over-cover") === "true") {
      await new Promise((done) => setTimeout(done, 5));
    }
    return getComputedStyle(header).backgroundColor;
  });
  expect(colour).toMatch(/^rgb\(/);
});

test("the header and tabs suit the screen", async ({ page }) => {
  const errors = watchForErrors(page);
  await mockCovers(page);
  await gotoApp(page);
  await waitForBoardingCard(page);

  const header = page.getByTestId("app-header");
  const nav = (await primaryNav(page).boundingBox())!;
  const cover = (await page.getByTestId("home-cover").boundingBox())!;
  const card = (await page.getByTestId("boarding-card").boundingBox())!;
  const height = page.viewportSize()!.height;

  if (onMobile()) {
    // Photo from edge to edge, up behind a see-through header; tabs below.
    expect(cover.x).toBe(0);
    expect(cover.y).toBeLessThanOrEqual(0.5);
    expect(cover.width).toBe(page.viewportSize()!.width);
    await expect(header).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    expect(nav.y + nav.height).toBeGreaterThanOrEqual(height - 1);
    await page.evaluate(() => window.scrollTo(0, 80));
    await expect(header).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  } else {
    // Tabs inside the header, and the choices beside the photo.
    const bar = (await header.boundingBox())!;
    expect(nav.y).toBeGreaterThanOrEqual(0);
    expect(nav.y + nav.height).toBeLessThanOrEqual(bar.y + bar.height + 0.5);
    await expect(header).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    expect(card.x).toBeGreaterThan(cover.x + cover.width);
    expect(cover.y + cover.height).toBeLessThanOrEqual(height);
  }

  const cta = (await page.getByRole("button", { name: "Download to read offline" }).boundingBox())!;
  await page.evaluate(() => window.scrollTo(0, 0));
  expect(cta.y + cta.height).toBeLessThanOrEqual(await contentFloor(page));
  await expectNoHorizontalOverflow(page);
  expectNoErrors(errors);
});

for (const [width, height] of [
  [320, 568],
  [667, 375],
  [844, 390],
] as const) {
  test(`the headline and story are clear of the header and tabs at ${width}x${height}`, async ({
    page,
  }) => {
    test.skip(!onMobile(), "small and sideways screens are a phone case");
    await page.setViewportSize({ width, height });
    await mockCovers(page);
    await mockLandingTopics(page);
    await gotoApp(page);
    await waitForLandingBoardingCard(page);

    const bottom = async (id: string) => {
      const box = (await page.getByTestId(id).boundingBox())!;
      return box.y + box.height;
    };
    const floor = await contentFloor(page);
    const headline = (await page.getByRole("heading", { level: 1 }).boundingBox())!;
    const banner = (await page.getByRole("banner").boundingBox())!;
    expect(headline.y).toBeGreaterThanOrEqual(banner.y + banner.height - 12);
    expect(await bottom("try-one-story")).toBeLessThanOrEqual(floor);
    if (height > width) {
      const cta = (await page
        .getByRole("button", { name: "Download to read offline" })
        .boundingBox())!;
      expect(cta.y + cta.height).toBeLessThanOrEqual(floor);
    }
    await expectNoHorizontalOverflow(page);
  });
}

test("a desktop lists stories in two columns, a phone in one", async ({ page }) => {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);

  const lefts = await page
    .getByTestId("story-list")
    .locator(":scope > li")
    .evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().left)));
  expect(lefts.length).toBeGreaterThan(1);
  expect(new Set(lefts).size).toBe(onMobile() ? 1 : 2);

  // The reader keeps its comfortable line length on every screen.
  await page.getByTestId("open-cover-story").click();
  const title = (await page.getByTestId("reader-title").boundingBox())!;
  expect(title.width).toBeLessThanOrEqual(640);
  await page.goBack();
  await expect(page.getByTestId("article-reader")).toHaveCount(0);
});

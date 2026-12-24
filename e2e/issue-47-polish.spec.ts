import { expect, test, type Locator, type Page } from "@playwright/test";
import { cleanArticleHtml } from "../scripts/feed-cleanup.mjs";
import { parseColor } from "../src/lib/contrast";
import {
  CATALOG_INDEX,
  CATALOG_TOPICS,
  GALLERY_ENTRIES,
  IMAGE_BYTES,
  mockCatalog,
  mockGalleryCatalog,
  mockLandingCatalog,
  packAndOpenMagazine,
  waitForBoardingCard,
  waitForLandingBoardingCard,
  type TestTopicPayload,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  watchForErrors,
} from "./support/harness";

/**
 * Issue #47 — the polish pass.
 *
 * One regression file for six small but visible claims:
 *  1. the masthead, tab bar and reader bar paint a solid surface (no show-through),
 *  2. the `BOARDING PASS` strip never wraps to a second line,
 *  3. a card's chapter eyebrow owns its own line above `Source · 31m ago`,
 *  4. `Mark read` is a quiet borderless ghost that still clears 44px,
 *  5. the reader prints the verified hero once, above the column,
 *  6. the photo lightbox is a dark room in every theme.
 *
 * Runs on BOTH viewports: `mobile` (390x844) and `desktop` (1280x800). The
 * 390x720 fold check is mobile-only because it models real browser chrome.
 */

test.use({ serviceWorkers: "block" });

const onMobile = () => test.info().project.name === "mobile";

async function background(locator: Locator): Promise<{ rgb: string; alpha: number }> {
  const rgb = await locator.evaluate((element) => getComputedStyle(element).backgroundColor);
  const parsed = parseColor(rgb);
  expect(parsed, `${rgb} must be a parseable colour`).not.toBeNull();
  return { rgb, alpha: (parsed as { a: number }).a };
}

async function openPackedEdition(page: Page): Promise<void> {
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
}

test.describe("issue 47 polish", () => {
  test("the masthead, tab bar and reader bar paint a solid surface", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    for (const [label, locator] of [
      ["masthead", page.getByTestId("app-header")],
      ["tab bar", primaryNav(page)],
    ] as const) {
      const { rgb, alpha } = await background(locator);
      expect(alpha, `${label} must be opaque, painted ${rgb}`).toBe(1);
      // The old design leaned on `backdrop-blur`; a real surface needs neither.
      const blur = await locator.evaluate((element) => getComputedStyle(element).backdropFilter);
      expect(blur, `${label} must not rely on a backdrop blur`).toBe("none");
    }

    await packAndOpenMagazine(page);
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();

    const bar = page.getByTestId("reader-bar");
    const { rgb, alpha } = await background(bar);
    expect(alpha, `reader bar must be opaque, painted ${rgb}`).toBe(1);
    expect(await bar.evaluate((element) => getComputedStyle(element).backdropFilter)).toBe("none");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the boarding-pass strip stays on one line and the CTA clears the tab bar", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    if (onMobile()) await page.setViewportSize({ width: 390, height: 720 });

    // The nine-chapter production shape is the widest card the strip sits on.
    await mockLandingCatalog(page);
    await gotoApp(page);
    await waitForLandingBoardingCard(page);

    const header = page.getByTestId("boarding-pass-header");
    await expect(header).toBeVisible();
    await expect(header).toContainText(/boarding pass/i);
    // Issue — the strip no longer prints a catalog total (`302 stories` read
    // like a downloaded edition), so the header is one short line by design.
    await expect(header).toHaveAttribute("data-catalog-state", "ready");
    await expect(header.getByTestId("catalog-summary")).toHaveCount(0);

    const strip = await header.evaluate((element) => {
      const title = element.querySelector("h2");
      return {
        headerHeight: element.getBoundingClientRect().height,
        titleHeight: title ? title.getBoundingClientRect().height : 0,
        whiteSpace: getComputedStyle(element).whiteSpace,
        text: (element.textContent ?? "").replace(/\s+/g, " ").trim(),
      };
    });
    expect(strip.text).toBe("Boarding pass");
    expect(strip.whiteSpace).toBe("nowrap");
    // One line box: the strip is never taller than its own title.
    expect(strip.headerHeight).toBeLessThanOrEqual(strip.titleHeight + 1);

    if (onMobile()) {
      const navTop = (await primaryNav(page).boundingBox())!.y;
      const cta = await page.getByRole("button", { name: "Download to read offline" }).boundingBox();
      expect(cta).not.toBeNull();
      expect(
        cta!.y + cta!.height,
        `Pack for flight must end above the tab bar at 390x720 (bottom ${(
          cta!.y + cta!.height
        ).toFixed(1)} > nav top ${navTop.toFixed(1)})`
      ).toBeLessThanOrEqual(navTop + 0.5);
    }

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("cards print a chapter eyebrow over the source line and a ghost Mark read", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    const topic = page.getByTestId("story-topic-science-1");
    const source = page.getByTestId("story-source-science-1");
    await expect(topic).toHaveText("Science & Space");
    expect(await topic.evaluate((element) => getComputedStyle(element).textTransform)).toBe(
      "uppercase"
    );

    // The chapter owns its own line, directly above the source + age line.
    const topicBox = (await topic.boundingBox())!;
    const sourceBox = (await source.boundingBox())!;
    expect(sourceBox.y).toBeGreaterThanOrEqual(topicBox.y + topicBox.height - 0.5);

    // A wrapped line can never start with a dangling separator.
    for (const line of [topic, source]) {
      const text = (await line.innerText()).trim();
      expect(text.startsWith("·"), `dangling separator in "${text}"`).toBe(false);
    }
    await expect(source).toContainText("·");

    // Mark read is a ghost: no border, no fill, still a 44px thumb target.
    const markRead = page.getByTestId("mark-read-science-1");
    const shape = await markRead.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        border: Number.parseFloat(style.borderTopWidth),
        background: style.backgroundColor,
        height: element.getBoundingClientRect().height,
      };
    });
    expect(shape.border, "the ghost control must not draw a border").toBe(0);
    const fill = parseColor(shape.background);
    expect(fill?.a ?? 0, `the ghost control must have no fill (${shape.background})`).toBe(0);
    expect(shape.height, "Mark read keeps the 44px touch floor").toBeGreaterThanOrEqual(43.5);

    // `All` is a pill now, not a circle: real horizontal padding, wider than tall.
    const all = page.getByTestId("length-all");
    const pill = await all.evaluate((element) => {
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      return { paddingLeft: Number.parseFloat(style.paddingLeft), width: box.width, height: box.height };
    });
    expect(pill.paddingLeft).toBeGreaterThanOrEqual(15.5);
    expect(pill.width).toBeGreaterThan(pill.height);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the reader prints the verified hero once, above the column", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await openPackedEdition(page);
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();

    const hero = page.getByTestId("reader-hero");
    await expect(hero).toBeVisible();
    await expect(page.getByTestId("reader-hero-image")).toHaveAttribute(
      "src",
      /\/data\/images\/tech-1\.webp$/
    );

    // The frame really decoded and does not repeat the body's first picture.
    const decoded = await page
      .getByTestId("reader-hero-image")
      .evaluate((image) => (image as HTMLImageElement).naturalWidth);
    expect(decoded).toBeGreaterThan(0);
    await expect(page.getByTestId("reader-body").locator("img")).toHaveCount(0);

    const heroBeforeBody = await page.evaluate(() => {
      const heroElement = document.querySelector('[data-testid="reader-hero"]');
      const body = document.querySelector('[data-testid="reader-body"]');
      if (!heroElement || !body) return false;
      return Boolean(
        heroElement.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING
      );
    });
    expect(heroBeforeBody, "the hero must sit above the reading column").toBe(true);

    // Back returns to the edition (the reader is a history-owned overlay).
    await page.goBack();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect(primaryNav(page).getByRole("button", { name: "Read" })).toHaveAttribute(
      "aria-current",
      "page"
    );

    await expectNoErrors(errors);
  });

  test("does not repeat a hero the body already opens with", async ({ page }) => {
    const errors = watchForErrors(page);

    const bodyFirstTopics: Record<string, TestTopicPayload> = {
      ...CATALOG_TOPICS,
      tech: {
        ...CATALOG_TOPICS.tech,
        articles: CATALOG_TOPICS.tech.articles.map((article) =>
          article.id === "tech-1"
            ? {
                ...article,
                html: [
                  '<figure><img src="./data/images/tech-1.webp" alt="Lead photo" />',
                  "<figcaption>The lead photo already opens the story.</figcaption></figure>",
                  `<p>${"word ".repeat(80)}</p>`,
                ].join(""),
              }
            : article
        ),
      },
    };

    await page.route("**/data/index.json", (route) => route.fulfill({ json: CATALOG_INDEX }));
    await page.route("**/data/topics/*.json", (route) => {
      const id = route.request().url().endsWith("/science.json") ? "science" : "tech";
      return route.fulfill({ json: bodyFirstTopics[id] });
    });
    await page.route("**/data/images/**", (route) =>
      route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES })
    );

    await openPackedEdition(page);
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();

    // The body's first <img> is the packed hero, so no second frame is added.
    await expect(page.getByTestId("reader-body").locator("img")).toHaveCount(1);
    await expect(page.getByTestId("reader-hero")).toHaveCount(0);

    await expectNoErrors(errors);
  });

  test("the photo lightbox is a dark room and Back returns to the wall", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockGalleryCatalog(page);
    await openPackedEdition(page);

    const entry = GALLERY_ENTRIES[0];
    const tile = page.getByTestId(`gallery-photo-${entry.id}`);
    await tile.scrollIntoViewIfNeeded();
    await tile.click();

    const viewer = page.getByTestId("gallery-viewer");
    await expect(viewer).toBeVisible();

    const dark = await viewer.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        background: style.backgroundColor,
        colorScheme: style.colorScheme,
        color: style.color,
      };
    });
    const backdrop = parseColor(dark.background);
    expect(backdrop, `the lightbox must paint black, got ${dark.background}`).toMatchObject({
      r: 0,
      g: 0,
      b: 0,
      a: 1,
    });
    expect(dark.colorScheme).toBe("dark");

    // The caption and credit are explicitly light ink, not the page's muted grey.
    for (const testId of ["gallery-viewer-caption", "gallery-viewer-credit"]) {
      const color = await page
        .getByTestId(testId)
        .evaluate((element) => getComputedStyle(element).color);
      const parsed = parseColor(color);
      expect(parsed, `${testId} colour ${color} must parse`).not.toBeNull();
      const luminance = (parsed as { r: number }).r;
      expect(luminance, `${testId} must read as light ink on black`).toBeGreaterThan(160);
    }

    // A stale light scrollbar/focus ring would betray the theme; the viewer
    // declares its own dark colour scheme instead.
    await expect(page.getByTestId("gallery-viewer-image")).toBeVisible();

    await page.goBack();
    await expect(page.getByTestId("gallery-viewer")).toHaveCount(0);
    await expect(primaryNav(page).getByRole("button", { name: "Read" })).toHaveAttribute(
      "aria-current",
      "page"
    );

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

test.describe("issue 47 feed clean-up", () => {
  test("drops NPR's Up First newsletter preamble", () => {
    const html = [
      "<p>Good morning. You're reading the Up First newsletter. Subscribe here to get it delivered to your inbox, and listen to the Up First podcast for all the news you need to start your day.</p>",
      "<p>The real first paragraph, which is the story a traveller came to read.</p>",
      "<p>A closing paragraph.</p>",
    ].join("");

    const cleaned = cleanArticleHtml(html, "https://www.npr.org/story");
    expect(cleaned).not.toContain("Up First newsletter");
    expect(cleaned).not.toContain("listen to the Up First podcast");
    expect(cleaned).toContain("The real first paragraph");

    // A mid-story mention of the show is the story, not chrome.
    const mentioned = cleanArticleHtml(
      "<p>A paragraph that merely mentions the Up First podcast in passing.</p>",
      "https://www.npr.org/story"
    );
    expect(mentioned).toContain("merely mentions the Up First podcast");
  });
});

import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  CATALOG_INDEX,
  IMAGE_BYTES,
  mockCatalog,
  packAndOpenMagazine,
  waitForBoardingCard,
  waitForCatalogReady,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";
import {
  clampExcerpt,
  cleanArticleHtml,
  dedupePhotoCredits,
  isPhotoCreditLine,
  normalizeBylineText,
  stripBoilerplateText,
  stripCaptionChrome,
  stripComicChrome,
  stripCreditLabel,
  stripExcerptChrome,
  stripInlineSvg,
  stripMarkdown,
  stripTags,
  stripUnlocalizedImages,
} from "../scripts/feed-cleanup.mjs";
import { comicHeroImage } from "../scripts/comic-feeds.mjs";
import { BAD_IMG_RE, hasUnlocalizedImgSrc } from "../scripts/audit-feeds.mjs";

/**
 * P0 — live UI bug regression pack.
 *
 * Five defects were observed in the deployed app:
 *  1. a false "Airplane mode" flash before the first catalog response, which
 *     also disabled Pack and bumped the Saved tab's OFFLINE counter;
 *  2. a second (light grey) page scrollbar behind the open reader;
 *  3. the "No story…" empty state flashing beside "Searching this device…";
 *  4. scraper boilerplate ("Skip to main content"), duplicated lead paragraphs
 *     and frozen interactive embeds leaking into cards and stories;
 *  5. stale chapter pill counts under Hide read and "1 STORIES" in Saved.
 *
 * The service worker is blocked so `page.route` can serve the catalog itself.
 */

test.use({ serviceWorkers: "block" });

const ROOT = path.resolve(process.cwd());

test.describe("live UI bug fixes", () => {
  test("does not flash airplane mode before the first catalog response", async ({ page }) => {
    const errors = watchForErrors(page);

    // Reproduce the live condition: the browser reports offline until the first
    // request completes (VPN / proxy / mobile WebView).
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
    });

    await mockCatalog(page);

    // Hold the catalog response open so the pre-load window is observable.
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/data/index.json", async (route) => {
      await gate;
      await route.fulfill({ json: CATALOG_INDEX });
    });

    await gotoApp(page);
    await expect(page.getByTestId("catalog-summary")).toContainText("Reading the catalog");

    // While the probe is pending there must be no banner and no offline hint.
    // (Pack is legitimately disabled until the topic list arrives.)
    await expect(page.getByTestId("offline-banner")).toHaveCount(0);
    await expect(page.getByTestId("offline-pack-hint")).toHaveCount(0);

    release();
    await waitForBoardingCard(page);

    // A live catalog response settles the probe: still no banner, and Pack opens.
    await expect(page.getByTestId("offline-banner")).toHaveCount(0);
    await expect(page.getByTestId("offline-pack-hint")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Download to read offline" })).toBeEnabled();

    // The launch event was never stamped offline, so Saved's counter stays at 0.
    const opened = await waitForAnalyticsEvent(page, "app_opened");
    expect(opened.isOffline).toBe(false);

    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await expect(page.getByTestId("stats-offline")).toHaveText("0");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("locks the page scroll behind the reader so only one scrollbar shows", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("article-reader")).toBeVisible();

    // The document behind the overlay must not scroll while the reader is open.
    await expect
      .poll(async () => page.evaluate(() => getComputedStyle(document.body).overflow))
      .toBe("hidden");

    // The reader's own column still scrolls normally.
    const readerScrolled = await page.getByTestId("reader-scroll").evaluate((element) => {
      element.scrollTop = 240;
      return element.scrollTop;
    });
    expect(readerScrolled).toBeGreaterThan(0);

    // Reset to the top so the auto-hiding bar stays on screen.
    await page.getByTestId("reader-scroll").evaluate((element) => {
      element.scrollTop = 0;
      element.dispatchEvent(new Event("scroll"));
    });
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    // Closing restores the page exactly as it was.
    await expect
      .poll(async () => page.evaluate(() => getComputedStyle(document.body).overflow))
      .not.toBe("hidden");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("never shows the empty-search line while a search is in flight", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    await page.getByTestId("search-toggle").click();

    // Watch every DOM mutation: the regression was a same-commit flash of
    // "No story…" beside "Searching this device…", too fast to poll for.
    await page.evaluate(() => {
      const state = { violations: 0 };
      const check = () => {
        const empty = document.querySelector('[data-testid="story-list-empty"]');
        const count = document.querySelector('[data-testid="search-count"]');
        if (empty && count && (count.textContent ?? "").includes("Searching this device")) {
          state.violations += 1;
        }
      };

      const observer = new MutationObserver(check);
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });

      const seam = window as unknown as {
        __preflightSearchObserver?: MutationObserver;
        __preflightSearchState?: { violations: number };
      };
      seam.__preflightSearchObserver = observer;
      seam.__preflightSearchState = state;
    });

    await page.getByTestId("search-input").fill("chemistry from the tech desk");
    await expect(page.getByTestId("search-count")).toContainText("1 story found");
    await expect(page.getByTestId("story-list-empty")).toHaveCount(0);

    const violations = await page.evaluate(() => {
      const seam = window as unknown as {
        __preflightSearchObserver?: MutationObserver;
        __preflightSearchState?: { violations: number };
      };
      seam.__preflightSearchObserver?.disconnect();
      return seam.__preflightSearchState?.violations ?? -1;
    });
    expect(violations).toBe(0);

    // A query with no hits still shows the empty state once the search settles.
    await page.getByTestId("search-input").fill("zeppelin");
    await expect(page.getByTestId("story-list-empty")).toContainText("zeppelin");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("chapter counts follow Hide read and Saved pluralizes a single story", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await packAndOpenMagazine(page);

    // One reading moment, so Saved has exactly one story to pluralize.
    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("reader-title")).toHaveText("tech story 1");
    await page.getByTestId("reader-back").click();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);

    // Before hiding anything the pills describe the whole edition.
    await expect(page.getByTestId("chapter-tech").locator("span")).toHaveText("2");
    await expect(page.getByTestId("chapter-science").locator("span")).toHaveText("2");

    // Finish both Science stories, then hide read stories.
    await page.getByTestId("mark-read-science-1").click();
    await page.getByTestId("mark-read-science-2").click();
    await page.getByTestId("hide-read").click();

    await expect(page.getByTestId("chapter-science").locator("span")).toHaveText("0");
    await expect(page.getByTestId("chapter-tech").locator("span")).toHaveText("2");
    await expect(page.getByTestId("chapter-all").locator("span")).toHaveText("2");

    // Saved must say "1 STORY", not "1 STORIES".
    await primaryNav(page).getByRole("button", { name: "Saved" }).click();
    await expect(page.getByTestId("stats-stories")).toHaveText("1");
    const storyTile = page.getByTestId("stats-stories").locator("..");
    await expect(storyTile.getByText("Story", { exact: true })).toBeVisible();
    await expect(storyTile.getByText("Stories", { exact: true })).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("renders a packed NPR caption without its hide-caption button", async ({ page }) => {
    const errors = watchForErrors(page);

    // The deployed pipeline's output: Readability kept NPR's caption button
    // label, so the packed HTML went through `cleanArticleHtml` first.
    const body = [
      `<p>First real paragraph, long enough to be the story's opening line.</p>`,
      `<figure><img src="./data/images/npr-caption.webp" alt="A rocket on a pad"><figcaption>Hulton Archive/Getty Images<span> hide caption</span></figcaption></figure>`,
      `<p>Closing paragraph.</p>`,
    ].join("");
    const packedHtml = cleanArticleHtml(body, "https://www.npr.org/story");

    const index = {
      version: 2,
      generatedAt: "2026-11-29T00:00:00.000Z",
      totalArticles: 1,
      totalImagesBytes: 0,
      topics: [
        {
          id: "world",
          name: "World News",
          articleCount: 1,
          wordCount: 700,
          estimatedBytes: 8_000,
          file: "./data/topics/world.json",
        },
      ],
    };
    const payload = {
      generatedAt: "2026-11-29T00:00:00.000Z",
      topic: { id: "world", name: "World News" },
      articles: [
        {
          id: "npr-caption-1",
          topicId: "world",
          sourceId: "npr-news",
          sourceName: "NPR",
          title: "NPR caption story",
          publishedAt: "2026-11-29T00:00:00.000Z",
          url: "https://www.npr.org/story",
          excerpt: "A packed caption.",
          html: packedHtml,
          heroImage: null,
          imageUrls: ["./data/images/npr-caption.webp"],
          wordCount: 700,
          readMinutes: 3,
          estimatedBytes: 8_000,
        },
      ],
    };

    await page.route("**/data/index.json", (route) => route.fulfill({ json: index }));
    await page.route("**/data/topics/*.json", (route) =>
      route.fulfill({ json: payload })
    );
    await page.route("**/data/images/**", (route) =>
      route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES })
    );

    await gotoApp(page);
    await waitForCatalogReady(page);
    await expect(page.getByTestId("topic-pill-world")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await packAndOpenMagazine(page);

    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("reader-title")).toHaveText("NPR caption story");

    const readerBody = page.getByTestId("reader-body");
    // The credit survives; the button label never reaches the reader.
    await expect(readerBody).toContainText("Hulton Archive/Getty Images");
    await expect(readerBody).not.toContainText("hide caption");
    await expect(readerBody).not.toContainText("toggle caption");

    // Back closes the reader cleanly (no new view is added by this fix).
    await page.goBack();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect(page.getByTestId("cover-story")).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("renders a packed Colossal story without its membership ask", async ({ page }) => {
    const errors = watchForErrors(page);

    // The deployed pipeline's output: Colossal appends its membership ask to the
    // body, so the packed HTML went through `cleanArticleHtml` first.
    const body = [
      `<p>The studio opened in 2014 and shows twenty artists a year.</p>`,
      `<p>Do stories and artists like this matter to you? Become a Colossal Member today and support independent arts publishing for as little as $5 per month. You'll connect with a community of like-minded readers who are passionate about contemporary art, help support our programs, and more.</p>`,
      `<p>Its next exhibition opens in March.</p>`,
    ].join("");
    const packedHtml = cleanArticleHtml(body, "https://www.thisiscolossal.com/story");

    const index = {
      version: 2,
      generatedAt: "2026-11-29T00:00:00.000Z",
      totalArticles: 1,
      totalImagesBytes: 0,
      topics: [
        {
          id: "world",
          name: "World News",
          articleCount: 1,
          wordCount: 700,
          estimatedBytes: 8_000,
          file: "./data/topics/world.json",
        },
      ],
    };
    const payload = {
      generatedAt: "2026-11-29T00:00:00.000Z",
      topic: { id: "world", name: "World News" },
      articles: [
        {
          id: "colossal-plea-1",
          topicId: "world",
          sourceId: "colossal",
          sourceName: "Colossal",
          title: "A potter's year in Kyoto",
          publishedAt: "2026-11-29T00:00:00.000Z",
          url: "https://www.thisiscolossal.com/story",
          excerpt: "A potter's year in Kyoto.",
          html: packedHtml,
          heroImage: null,
          imageUrls: ["./data/images/colossal.webp"],
          wordCount: 700,
          readMinutes: 3,
          estimatedBytes: 8_000,
        },
      ],
    };

    await page.route("**/data/index.json", (route) => route.fulfill({ json: index }));
    await page.route("**/data/topics/*.json", (route) => route.fulfill({ json: payload }));
    await page.route("**/data/images/**", (route) =>
      route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES })
    );

    await gotoApp(page);
    await waitForCatalogReady(page);
    await expect(page.getByTestId("topic-pill-world")).toHaveAttribute("aria-pressed", "true");
    await packAndOpenMagazine(page);

    await page.getByTestId("open-cover-story").click();
    await expect(page.getByTestId("reader-title")).toHaveText("A potter's year in Kyoto");

    const readerBody = page.getByTestId("reader-body");
    await expect(readerBody).toContainText("The studio opened in 2014");
    await expect(readerBody).toContainText("Its next exhibition opens in March.");
    await expect(readerBody).not.toContainText("Colossal Member");
    await expect(readerBody).not.toContainText("arts publishing");
    await expect(readerBody).not.toContainText("support our programs");

    // Back closes the reader cleanly (no new view is added by this fix).
    await page.goBack();
    await expect(page.getByTestId("article-reader")).toHaveCount(0);
    await expect(page.getByTestId("cover-story")).toBeVisible();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

test.describe("feed scraper clean-up", () => {
  test("strips boilerplate, duplicated leads and frozen interactive widgets", () => {
    const dek = "A new era for orbital testing.";
    const html = [
      `<a href="#main">Skip to main content</a>`,
      `<p>${dek}</p>`,
      `<div class="orbit-widget">ORBITS TESTED 0 · HITS 0</div>`,
      `<p>The first real paragraph, long enough to be the story's opening line.</p>`,
      `<p>A closing paragraph.</p>`,
    ].join("");

    const cleaned = cleanArticleHtml(html, "https://example.com/story", dek);
    const text = stripBoilerplateText(stripTags(cleaned));

    expect(text).not.toContain("Skip to main");
    expect(text).not.toContain("ORBITS TESTED");
    expect(text).not.toContain(dek);
    expect(text).toContain("The first real paragraph");
    expect(text).toContain("A closing paragraph.");

    // Boilerplate is stripped even when it leads a plain-text preview.
    expect(stripBoilerplateText("Skip to main content… Real reporting starts here.")).toBe(
      "Real reporting starts here."
    );
  });

  /**
   * Issue fix — "L ast week … 2026 ,".
   *
   * `stripTags()` used to replace *every* tag with a space, so a drop cap split
   * into its own element ("<span>L</span>ast") became "L ast" and a link before
   * punctuation ("<a>2026</a>,") became "2026 ,". Only block-level tags end a
   * word now; inline tags vanish without a separator.
   */
  test("flattens HTML without splitting drop caps or punctuation", () => {
    expect(stripTags('<span class="dropcap">L</span>ast week the crew flew.')).toBe(
      "Last week the crew flew."
    );
    expect(stripTags('in <a href="https://example.com">2026</a>, the sky')).toBe(
      "in 2026, the sky"
    );
    expect(stripTags("<p>One.</p><p>Two.</p>")).toBe("One. Two.");
    // A <br> still ends the line, and emphasis never separates a word.
    expect(stripTags("<p>Line<br>break</p>")).toBe("Line break");
    expect(stripTags("The <em>quiet</em> <strong>cabin</strong>.")).toBe(
      "The quiet cabin."
    );
    // Inline tags around real prose keep their spacing intact.
    expect(stripTags("<p>A <span>seat</span> belt.</p>")).toBe("A seat belt.");
  });

  /**
   * Issue fix — a photo credit emitted twice.
   *
   * NPR can end a caption paragraph with "Michael M. Santiago/Getty Images
   * North America" and then emit that exact string again as the next standalone
   * paragraph, so the reader printed the same credit twice in a row. Only a
   * consecutive duplicate is dropped; a first credit is always kept.
   */
  test("drops a photo credit repeated as the next paragraph", () => {
    const credit = "Michael M. Santiago/Getty Images North America";

    expect(isPhotoCreditLine(credit)).toBe(true);
    expect(isPhotoCreditLine("NASA/JPL-Caltech")).toBe(true);
    expect(
      isPhotoCreditLine("The crew spent the morning checking the engines before takeoff.")
    ).toBe(false);

    const html = [
      `<p>New York wakes up after the storm. ${credit}</p>`,
      `<p>${credit}</p>`,
      `<p>Another paragraph.</p>`,
      `<figure><img src="x.jpg"><figcaption>People walk past the terminal. ${credit}</figcaption></figure>`,
      `<p>${credit}</p>`,
    ].join("");

    const deduped = dedupePhotoCredits(html);
    // The end-of-paragraph credit and the caption credit survive; the two
    // standalone repeats are gone.
    expect((deduped.match(/Michael M\. Santiago/g) ?? []).length).toBe(2);
    expect(stripTags(deduped)).toContain("Another paragraph.");
    expect(stripTags(deduped)).toContain("People walk past the terminal.");

    const cleaned = cleanArticleHtml(html, "https://www.npr.org/story");
    expect((cleaned.match(/Michael M\. Santiago/g) ?? []).length).toBe(2);

    // A single credit after unrelated prose is not a duplicate.
    const single = dedupePhotoCredits(`<p>Story text.</p><p>${credit}</p>`);
    expect(single).toContain(credit);
  });

  /**
   * Issue fix — Ars Technica repeats a whole caption (with its `Credit:` label)
   * verbatim, and NPR's bold caption button can survive as inline chrome.
   *
   * A consecutive duplicate caption is dropped even when the copy carries a
   * `Credit: Vantor` label the old agency matcher did not know, and any bold or
   * inline `hide caption` / `toggle caption` wrapper is removed outright.
   */
  test("drops a repeated Ars Technica caption and bold caption chrome", () => {
    const caption = "A rocket climbs through the fog above the launch pad.";
    const labelled = `${caption} Credit: Vantor`;

    expect(isPhotoCreditLine("Credit: Vantor")).toBe(true);
    expect(stripCreditLabel("Photo credit: Vantor")).toBe("Vantor");
    expect(stripCreditLabel(caption)).toBe(caption);

    const html = [
      `<figure><img src="x.jpg"><figcaption>${labelled}</figcaption></figure>`,
      `<p>${labelled}</p>`,
      `<p><strong>hide caption</strong></p>`,
      `<p>Ordinary prose with a <strong>toggle caption</strong> label inside.</p>`,
      `<p>Another paragraph.</p>`,
    ].join("");

    const deduped = dedupePhotoCredits(html);
    // Figure caption + duplicate paragraph: only one copy survives.
    expect((deduped.match(/Credit: Vantor/g) ?? []).length).toBe(1);

    const cleaned = cleanArticleHtml(html, "https://arstechnica.com/story");
    expect((cleaned.match(/Credit: Vantor/g) ?? []).length).toBe(1);
    expect(stripTags(cleaned)).toContain(caption);
    expect(stripTags(cleaned)).toContain("Another paragraph.");
    // Bold and inline button labels are chrome, never copy.
    expect(cleaned).not.toMatch(/hide\s+caption/i);
    expect(cleaned).not.toMatch(/toggle\s+caption/i);
  });

  /**
   * Issue #27 — BBC copy-paste artefacts.
   *
   * BBC bylines arrive concatenated, captions can keep an orphaned
   * "Figure caption," label, and the body can end with a related-links module
   * full of dead bullets. None of it belongs in an offline magazine.
   */
  test("cleans BBC bylines, caption labels and trailing related-story chrome", () => {
    expect(normalizeBylineText("ByDan JohnsonKyiv correspondent, BBC News")).toBe(
      "By Dan Johnson Kyiv correspondent, BBC News"
    );
    // Ordinary bylines are untouched, including names with internal capitals.
    expect(normalizeBylineText("By Ronald McDonald")).toBe("By Ronald McDonald");

    const html = [
      `<p>ByDan JohnsonKyiv correspondent, BBC News</p>`,
      `<p>First real paragraph, long enough to be the opening line.</p>`,
      `<figure><img src="x.jpg"><figcaption>Figure caption, A rocket on the launch pad.</figcaption></figure>`,
      `<p>Closing paragraph.</p>`,
      `<h2>More on this story</h2>`,
      `<ul><li><a href="/other">Another headline</a></li><li> </li></ul>`,
    ].join("");

    const cleaned = cleanArticleHtml(html, "https://bbc.example/story");
    const text = stripTags(cleaned);

    expect(text).toContain("By Dan Johnson Kyiv correspondent, BBC News");
    expect(text).toContain("A rocket on the launch pad.");
    expect(text).not.toContain("Figure caption");
    expect(text).not.toContain("More on this story");
    expect(text).not.toContain("Another headline");
    expect(cleaned).not.toMatch(/<li>\s*<\/li>/);
  });

  /**
   * Issue — NPR's caption UI.
   *
   * NPR wraps every image caption in a "hide caption" / "toggle caption"
   * button. Readability keeps the label, so a packed caption read
   * "Hulton Archive/Getty Images hide caption". The label is chrome; the credit
   * and the caption itself must survive.
   */
  test("strips NPR hide/toggle caption button chrome from captions", () => {
    expect(stripCaptionChrome("Hulton Archive/Getty Images hide caption")).toBe(
      "Hulton Archive/Getty Images"
    );
    expect(stripCaptionChrome("hide caption A rocket on the launch pad")).toBe(
      "A rocket on the launch pad"
    );
    expect(stripCaptionChrome("A rocket on the launch pad. toggle caption")).toBe(
      "A rocket on the launch pad."
    );
    // Readability sometimes keeps both labels on one caption.
    expect(stripCaptionChrome("Getty Images hide caption toggle caption")).toBe(
      "Getty Images"
    );
    // Ordinary prose that happens to contain the words mid-sentence is kept.
    expect(stripCaptionChrome("You can hide caption text in the template.")).toBe(
      "You can hide caption text in the template."
    );
    // Captions that land in a card preview lose the label too, even when a
    // "Read more" suffix sat after it.
    expect(stripExcerptChrome("Hulton Archive/Getty Images hide caption")).toBe(
      "Hulton Archive/Getty Images"
    );
    expect(stripExcerptChrome("Hulton Archive/Getty Images hide caption Read more")).toBe(
      "Hulton Archive/Getty Images"
    );

    const html = [
      `<p>First real paragraph, long enough to be the opening line.</p>`,
      `<figure><img src="x.jpg"><figcaption><span>Hulton Archive/Getty Images</span><button>hide caption</button></figcaption></figure>`,
      `<figure><img src="y.jpg"><figcaption>NASA/JPL-Caltech toggle caption</figcaption></figure>`,
      `<figure><img src="z.jpg"><figcaption>AP hide caption A man walks past the rocket.</figcaption></figure>`,
      `<p>Closing paragraph.</p>`,
    ].join("");

    const cleaned = cleanArticleHtml(html, "https://www.npr.org/story");
    const text = stripTags(cleaned);

    expect(text).toContain("Hulton Archive/Getty Images");
    expect(text).toContain("NASA/JPL-Caltech");
    expect(text).toContain("AP A man walks past the rocket.");
    expect(text).not.toMatch(/hide\s+caption/i);
    expect(text).not.toMatch(/toggle\s+caption/i);
    expect(cleaned).not.toContain("<button");
  });

  /**
   * T15c-c — raw Markdown must never reach a card.
   *
   * A Lemmy post body is Markdown, so `[#TextureTuesday](https://…)` was shown
   * to the traveller as literal syntax. The helper keeps the words and drops
   * every marker, and the builder routes both the Lemmy body and the Curiosity
   * summary through it.
   */
  test("turns Markdown-heavy excerpts into plain text", () => {
    // The live case: a hashtag link and a bare image, both Markdown.
    expect(
      stripMarkdown(
        "**Morning!** [#TextureTuesday](https://lemmy.world/post/1) is here — [full set](https://imgur.com/a/x) ![alt](https://i.imgur.com/a.jpg)"
      )
    ).toBe("Morning! #TextureTuesday is here — full set");

    // A link keeps its label whatever the target looks like (no scheme, mailto,
    // one level of nested parentheses).
    expect(stripMarkdown("[the report](www.example.com/x)")).toBe("the report");
    expect(stripMarkdown("Write to [us](mailto:hi@example.com)")).toBe("Write to us");
    expect(stripMarkdown("Read [Foo](https://en.wikipedia.org/wiki/Foo_(bar)) today")).toBe(
      "Read Foo today"
    );

    // Residual bracket syntax, reference links and autolinks.
    expect(stripMarkdown("[the report][1] and [notes]")).toBe("the report and notes");
    expect(stripMarkdown("See <https://example.com/x> for detail")).toBe("See for detail");

    // Emphasis, code and strike markers.
    expect(stripMarkdown("**bold** __also bold__ *em* _also em_ ~~gone~~ `code`")).toBe(
      "bold also bold em also em gone code"
    );

    // A bare URL nobody could tap offline is removed, not printed.
    expect(stripMarkdown("Source: https://example.com/a/b?c=d. Thanks")).toBe(
      "Source: Thanks"
    );

    // Heading / bullet / blockquote markers never lead a preview.
    expect(stripMarkdown("# Heading\n- bullet one\n> quoted line")).toBe(
      "Heading bullet one quoted line"
    );

    // An ordinary sentence is untouched and no stray spacing is introduced.
    expect(stripMarkdown("A calm sentence with 5 * 3 and no Markdown.")).toBe(
      "A calm sentence with 5 * 3 and no Markdown."
    );

    // The excerpt cleaner inherits the Markdown pass, so publisher chrome and
    // raw syntax disappear in one call.
    expect(
      stripExcerptChrome("**Big** news and a [full report](https://example.com/x) … Read more")
    ).toBe("Big news and a full report");

    // The builder really cleans a Lemmy post body and the Curiosity summary.
    const builder = readFileSync(path.join(ROOT, "scripts/build-feeds.mjs"), "utf8");
    expect(builder).toMatch(/stripExcerptChrome\(\s*stripBoilerplateText\(\s*decodeEntities\(post\.body/);
    expect(builder).toMatch(/curiosityExcerpt\(stripExcerptChrome\(excerptSource\)\)/);
  });

  /**
   * Issue fix — a stripped video player must not leave its play icon behind.
   *
   * DW News hands over a `<video>` shell with an inline `<svg>` play button.
   * Removing the player but keeping the icon let a dimension-less SVG expand to
   * the full column width (~450px of blank icon). The cleanup pass removes every
   * inline SVG and the empty wrapper it leaves; `src/index.css` also caps any
   * legacy SVG already packed on a device.
   */
  test("strips inline SVG player icons and leaves no empty frame", () => {
    const html = [
      `<p>Intro paragraph.</p>`,
      `<figure class="video-player"><svg viewBox="0 0 24 24" width="24" height="24"><path d="M8 5v14l11-7z"></path></svg><figcaption>A player that cannot work offline.</figcaption></figure>`,
      `<div class="player-shell"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"></circle></svg></div>`,
      `<p>Closing paragraph.</p>`,
    ].join("");

    const cleaned = cleanArticleHtml(html, "https://example.com/story");

    expect(cleaned).not.toContain("<svg");
    expect(cleaned).not.toContain("M8 5v14l11-7z");
    expect(cleaned).not.toContain("player-shell");
    expect(cleaned).toContain("A player that cannot work offline.");
    expect(cleaned).toContain("Closing paragraph.");

    // The pure helper (and the final localize pass) removes it too.
    expect(stripInlineSvg(html)).not.toContain("<svg");
    const builder = readFileSync(path.join(ROOT, "scripts/build-feeds.mjs"), "utf8");
    expect(builder).toContain("stripInlineSvg(stripUnlocalizedImages(");
  });

  /**
   * Issue #37 — an image that was not packed must not reach the reader.
   *
   * `localizeImages()` already drops a picture it could not download, but the
   * final HTML is the real contract: only `./data/images/...` may survive. A
   * `<picture>`'s external `<source>`, a leftover `srcset` or a relative
   * publisher path would otherwise become a broken frame in airplane mode
   * (The Public Domain Review shipped exactly that).
   */
  test("drops unlocalized images so offline HTML only points at packed files", () => {
    const html = [
      `<p>Intro paragraph.</p>`,
      `<figure><img src="https://cdn.example.com/remote.jpg" alt="remote"><figcaption>Kept caption.</figcaption></figure>`,
      `<p><img src="/images/relative.jpg" alt="relative"></p>`,
      `<picture><source srcset="https://cdn.example.com/a.webp"><img src="./data/images/abc.webp" alt="local" srcset="https://cdn.example.com/a.webp 2x" data-src="https://cdn.example.com/a.jpg"></picture>`,
      `<p><img src="./data/images/kept.webp" alt="kept" data-lazy-src="https://cdn.example.com/lazy.jpg" data-original="https://cdn.example.com/orig.jpg" data-srcset="https://cdn.example.com/x.webp 1x" data-caption="Safe text"></p>`,
      `<p>Closing paragraph.</p>`,
    ].join("");

    const cleaned = stripUnlocalizedImages(html);

    expect(cleaned).toContain('src="./data/images/abc.webp"');
    expect(cleaned).not.toContain("cdn.example.com");
    expect(cleaned).not.toContain("/images/relative.jpg");
    expect(cleaned).not.toContain("<source");
    // A <picture> keeps its localized <img> but nothing that could override it.
    expect(cleaned).toContain('<picture><img src="./data/images/abc.webp" alt="local"></picture>');
    // Every data-* attribute (data-lazy-src, data-original, data-srcset, …) is
    // stripped from a kept localized <img>, not just data-src.
    expect(cleaned).toContain('<img src="./data/images/kept.webp" alt="kept">');
    expect(cleaned).not.toMatch(/\sdata-[a-z-]+=/i);
    // The caption and the prose stay; only the picture frame goes.
    expect(cleaned).toContain("Kept caption.");
    expect(cleaned).toContain("Closing paragraph.");
    // No empty paragraph is left where a picture used to be.
    expect(cleaned).not.toMatch(/<p>\s*<\/p>/);

    // The builder runs this guarantee over every localized body.
    const builder = readFileSync(path.join(ROOT, "scripts/build-feeds.mjs"), "utf8");
    expect(builder).toContain("stripUnlocalizedImages(dom.window.document.body.innerHTML)");
  });

  /**
   * Feed QA — `BAD_IMG_RE` must key on a real `src=` attribute, not a
   * `data-*-src` fallback. A localized `<img data-lazy-src="https://…" src="./data/images/…">`
   * is safe offline and must not be flagged.
   */
  test("feed QA flags only real unlocalized <img src> attributes", () => {
    expect(BAD_IMG_RE.test('<img src="https://cdn.example.com/a.jpg" alt="">')).toBe(true);
    // Relative `/images/…` paths are local and allowed; other roots are flagged.
    expect(BAD_IMG_RE.test('<img src="/images/a.jpg" alt="">')).toBe(false);
    expect(BAD_IMG_RE.test('<img src="/other/a.jpg" alt="">')).toBe(true);
    expect(BAD_IMG_RE.test('<img alt="" src="http://cdn.example.com/a.jpg">')).toBe(true);
    // Localized images with external data-* fallbacks are offline-safe.
    expect(
      hasUnlocalizedImgSrc(
        '<img src="./data/images/a.webp" data-lazy-src="https://cdn.example.com/a.jpg" alt="">'
      )
    ).toBe(false);
    expect(
      hasUnlocalizedImgSrc(
        '<img src="./data/images/a.webp" data-src="https://cdn.example.com/a.jpg" alt="">'
      )
    ).toBe(false);
    // A real external src beside a data-* attribute is still caught.
    expect(
      hasUnlocalizedImgSrc(
        '<img src="https://cdn.example.com/a.jpg" data-src="./data/images/a.webp" alt="">'
      )
    ).toBe(true);
    // Relative /images paths are local and allowed.
    expect(hasUnlocalizedImgSrc('<img src="/images/a.jpg">')).toBe(false);
    expect(hasUnlocalizedImgSrc("")).toBe(false);
  });

  /**
   * Issue fix — SMBC ships its strip through RSS as a link to the bonus panel
   * plus a "Hovertext:" label above the alt joke. Both are publisher furniture,
   * so neither may open a card preview or the reader body.
   */
  test("strips SMBC bonus-panel and Hovertext chrome from comics", () => {
    const html = [
      `<p><a href="https://www.smbc-comics.com/comic/x">Click here to go see the bonus panel!</a></p>`,
      `<p>Hovertext: I have measured out my life in coffee spoons.</p>`,
      `<figure><img src="./data/images/smbc.webp" alt=""><figcaption>A comic.</figcaption></figure>`,
    ].join("");

    const cleaned = cleanArticleHtml(html, "https://www.smbc-comics.com/comic/x");
    const text = stripTags(cleaned);

    expect(text).not.toMatch(/bonus panel/i);
    expect(text).not.toMatch(/hover\s*text/i);
    // The joke itself is the comic's caption, so it stays.
    expect(text).toContain("I have measured out my life in coffee spoons.");
    expect(cleaned).toContain("smbc.webp");

    // The same chrome never reaches a card excerpt.
    expect(
      stripExcerptChrome("Click here to go see the bonus panel! Hovertext: The joke.")
    ).toBe("The joke.");
    expect(stripComicChrome("Tap to view the bonus panel! Real words")).toBe("Real words");
    // An ordinary sentence that merely says "bonus" is untouched.
    expect(stripComicChrome("A bonus panel of experts")).toBe("A bonus panel of experts");
  });

  /**
   * Issue fix — truncation must not say the full stop twice (`graves.…`).
   * One `clampExcerpt()` trims the trailing mark before the single ellipsis.
   */
  test("clamps excerpts with exactly one ellipsis", () => {
    expect(clampExcerpt("A short, complete sentence.", 220)).toBe(
      "A short, complete sentence."
    );

    // The period lands exactly on the cut, the live `graves.…` shape.
    expect(clampExcerpt(`${"g".repeat(218)}. tail`, 220)).toBe(`${"g".repeat(218)}…`);
    // An existing ellipsis at the cut is not doubled either.
    expect(clampExcerpt(`${"g".repeat(218)}… tail`, 220)).toBe(`${"g".repeat(218)}…`);

    const clamped = clampExcerpt("word ".repeat(80), 220);
    expect(clamped.length).toBeLessThanOrEqual(220);
    expect(clamped.endsWith("…")).toBe(true);
    expect(clamped).not.toContain("...");
    expect(clamped).not.toMatch(/\.…$/);

    // The builder uses the shared clamp, not a bare slice + "..." append.
    const builder = readFileSync(path.join(ROOT, "scripts/build-feeds.mjs"), "utf8");
    expect(builder).toContain("clampExcerpt(excerptSource, 220)");
    expect(builder).not.toContain('excerptSource.length > 220 ? "..."');
  });

  /**
   * Issue fix — a comic's strip *is* the story, so its card must always show
   * that packed picture as the thumbnail, never a text-only card.
   */
  test("always uses a comic's packed strip as its card thumbnail", () => {
    expect(comicHeroImage("smbc", ["./data/images/smbc.webp"], null)).toBe(
      "./data/images/smbc.webp"
    );
    // The first packed picture wins even if the pipeline reported another hero.
    expect(comicHeroImage("xkcd", ["./data/images/a.webp", "./data/images/b.webp"], "./data/images/b.webp")).toBe(
      "./data/images/a.webp"
    );
    // No packed picture: fall back to whatever the pipeline verified, then null.
    expect(comicHeroImage("smbc", [], "./data/images/fallback.webp")).toBe(
      "./data/images/fallback.webp"
    );
    expect(comicHeroImage("smbc", [], null)).toBeNull();
    // A text feed keeps the pipeline's hero and never borrows a body image.
    expect(comicHeroImage("aeon", ["./data/images/aeon.webp"], null)).toBeNull();
    expect(comicHeroImage("aeon", [], "./data/images/hero.webp")).toBe(
      "./data/images/hero.webp"
    );

    const builder = readFileSync(path.join(ROOT, "scripts/build-feeds.mjs"), "utf8");
    expect(builder).toContain(
      "comicHeroImage(feed.id, localized.imageUrls, localized.heroImage)"
    );
    // A responsive `<picture>` placeholder still resolves to the real file —
    // now through the shared high-resolution helper, and before Readability.
    expect(builder).toContain("resolveImageSource(img)");
    expect(builder).toContain("promoteImageSources(dom.window.document)");
  });

  /**
   * Issue #37 — the reader already renders the story title as `<h1>`, so a
   * body `<h1>` (Experimental History, Bored Panda, Kagi Small Web) would
   * print a second top-level heading and break the outline. It is demoted,
   * never deleted, so the words and styling survive.
   */
  test("demotes body h1s so the reader owns the only top-level heading", () => {
    const html = [
      `<h1 class="lede">A body headline</h1>`,
      `<p>First real paragraph, long enough to be the opening line.</p>`,
      `<h1>Second heading</h1>`,
      `<p>Closing paragraph.</p>`,
    ].join("");

    const cleaned = cleanArticleHtml(html, "https://example.com/story", "", "The feed title");

    expect(cleaned).not.toMatch(/<h1\b/i);
    expect(cleaned).toContain('<h2 class="lede">A body headline</h2>');
    expect(cleaned).toContain("<h2>Second heading</h2>");

    // A leading h1 that repeats the feed title is still removed outright.
    const repeated = cleanArticleHtml(
      `<h1>The feed title</h1><p>Story paragraph.</p>`,
      "https://example.com/story",
      "",
      "The feed title"
    );
    expect(repeated).not.toContain("The feed title");
  });
});

test.describe("what a site prints above its story", () => {
  test("Polygon's date, biography and sign-in link are dropped, the story stays", () => {
    const cleaned = cleanArticleHtml(
      `<article><header><p><time><span>Published</span> Dec 27, 2026, 12:00 PM EST</time></p>
       <div data-nosnippet=""><p>Ann Lee loves films.</p></div>
       <p>Bo Ray is the Weekend News Editor at Polygon, reporting on games.</p>
       <p>A second look at the film</p><figure><img src="a.webp"></figure></header>
       <a id="login-button-article-sidebar"><p>Sign in to your Polygon.com account</p></a>
       <div id="article-body"><div data-nosnippet=""><p>Published in 2022, the comic did well.</p></div>
       <p>Jo Day is a writer who features in the film.</p></div></article>`,
      "https://www.polygon.com/story"
    );
    expect(cleaned).not.toMatch(/Published Dec|<time|Ann Lee|Bo Ray|Sign in/);
    for (const kept of ["A second look", "a.webp", "Published in 2022", "Jo Day is a writer"]) {
      expect(cleaned).toContain(kept);
    }
  });

  test("a biography opening is kept on sites without that layout", () => {
    const html = "<p>Ann Lee is a writer from Leeds. Updated March 3, 2026 was her best day.</p>";
    expect(cleanArticleHtml(html, "https://example.com/a")).toContain("Ann Lee is a writer");
  });
});

import { expect, test } from "@playwright/test";
import {
  CATALOG_TOPICS,
  closeSettingsSheet,
  downloadForFlight,
  expandMoreOptions,
  mockCatalog,
  mockVibeCatalog,
  openReadyPreflight,
  openSettingsSheet,
  waitForBoardingCard,
  waitForSixTopicBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  readTable,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";

/**
 * T3a — Calm boarding card (Mode 1).
 *
 * Proves the three-tap promise: pick a topic pill, pick a flight length, press
 * Pack for flight. The suite mocks the catalog payloads so it never depends on
 * third-party RSS availability, and blocks the service worker so `page.route`
 * can see the packer's own fetches (a worker would bypass Playwright routing).
 */

test.use({ serviceWorkers: "block" });

type TestEdition = {
  id: string;
  flightMinutes: number;
  articleCount: number;
  verifiedImageCount: number;
  totalBytes: number;
  status: string;
};

type PreferenceRow = { key: string; value: unknown; updatedAt: number };

test.describe("boarding card", () => {
  test("packs in three taps and reports a verified flight", async ({ page }) => {
    const errors = watchForErrors(page);
    const requested: string[] = [];
    page.on("request", (request) => requested.push(new URL(request.url()).pathname));

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    // Issue — a pill is the chapter's name, not the size of the whole catalog.
    // The story total survives only in the accessible label.
    const tech = page.getByTestId("topic-pill-tech");
    await expect(tech).toHaveText("Tech");
    await expect(tech).toHaveAttribute("aria-label", "Tech & Engineering — 2 stories");
    // The estimate reads stories + megabytes only; `· extra reading` is gone.
    await expect(page.getByTestId("pack-estimate")).not.toContainText("extra reading");

    // Tap 1 — drop the topic we do not want this flight.
    const science = page.getByTestId("topic-pill-science");
    await science.click();
    await expect(science).toHaveAttribute("aria-pressed", "false");

    // Tap 2 — a three-hour flight.
    await page.getByTestId("flight-length-180").click();
    await expect(page.getByTestId("flight-length-180")).toHaveAttribute("aria-pressed", "true");
    // T17b: the header no longer repeats the length in a pill of its own; the
    // segment is the single statement of the choice.
    await expect(page.getByTestId("flight-length-60")).toHaveAttribute("aria-pressed", "false");

    // Tap 3 — pack, which auto-opens #read with a confirmation toast.
    await downloadForFlight(page);
    await expect(page.getByTestId("ready-toast")).toContainText("2 stories");

    // Returning to Preflight keeps the ready handoff intact.
    await openReadyPreflight(page);
    const ready = page.getByTestId("flight-ready");
    await expect(ready).toContainText("Ready offline");
    await expect(ready).toContainText("2 stories");

    // The storage meter always states the ceiling in plain megabytes. T18c-b
    // moved it into the ⚙ sheet's Storage section.
    await openSettingsSheet(page);
    await expect(page.getByTestId("storage-meter")).toContainText("of 45 MB");
    await closeSettingsSheet(page);

    // Only the chosen chapter was downloaded.
    expect(requested.some((path) => path.endsWith("/data/topics/tech.json"))).toBe(true);
    expect(requested.some((path) => path.endsWith("/data/topics/science.json"))).toBe(false);

    const editions = (await readTable<TestEdition>(page, "editions")) ?? [];
    expect(editions).toHaveLength(1);
    expect(editions[0]).toMatchObject({
      flightMinutes: 180,
      articleCount: 2,
      verifiedImageCount: 2,
      status: "ready",
    });
    expect(editions[0].totalBytes).toBeGreaterThan(0);

    // Anonymous analytics: topic slugs and counts only, never titles or URLs.
    const selected = await waitForAnalyticsEvent(page, "topics_selected");
    expect(selected.props).toMatchObject({ count: 1, topicIds: "tech" });

    const length = await waitForAnalyticsEvent(page, "flight_length_changed");
    expect(length.props).toMatchObject({ minutes: 180 });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("remembers topic, length and image-lite choices across a reload", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    await page.getByTestId("topic-pill-science").click();
    await page.getByTestId("flight-length-360").click();
    await expandMoreOptions(page);
    await page.getByRole("switch", { name: "Text only" }).click();
    await expect(page.getByRole("switch", { name: "Text only" })).toHaveAttribute(
      "aria-checked",
      "true"
    );

    // Everything is written to Dexie, not held in React state.
    await expect
      .poll(async () => {
        const rows = (await readTable<PreferenceRow>(page, "preferences")) ?? [];
        const byKey = new Map(rows.map((row) => [row.key, row.value]));
        return {
          selectedTopics: byKey.get("selectedTopics"),
          flightMinutes: byKey.get("flightMinutes"),
          imageMode: byKey.get("imageMode"),
        };
      })
      .toEqual({
        selectedTopics: ["tech"],
        flightMinutes: 360,
        imageMode: "lite",
      });

    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForBoardingCard(page);

    await expect(page.getByTestId("topic-pill-tech")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("topic-pill-science")).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId("flight-length-360")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("flight-length-60")).toHaveAttribute("aria-pressed", "false");
    // The disclosure is session-only, so a reload starts collapsed again.
    await expandMoreOptions(page);
    await expect(page.getByRole("switch", { name: "Text only" })).toHaveAttribute(
      "aria-checked",
      "true"
    );

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("Fewer photos keeps six per story, and only one photo switch is on", async ({ page }) => {
    const errors = watchForErrors(page);
    await mockCatalog(page);
    const fetched = new Set<string>();
    page.on("request", (request) => {
      const name = /images\/(list-\d+)\.webp/.exec(request.url())?.[1];
      if (name) fetched.add(name);
    });
    const srcs = Array.from({ length: 14 }, (_, i) => `./data/images/list-${i + 1}.webp`);
    const list = (src: string, i: number) =>
      `<h2>#${i + 1} Item ${i + 1}</h2><p><img src="${src}" alt=""></p>`;
    await page.route("**/data/topics/*.json", async (route) => {
      const id = route.request().url().endsWith("/science.json") ? "science" : "tech";
      const topic = structuredClone(CATALOG_TOPICS[id]);
      topic.articles = topic.articles.map((article) => ({ ...article, imageUrls: [], heroImage: null }));
      if (id === "tech") {
        Object.assign(topic.articles[0], {
          html: `<p>Intro words.</p>${srcs.map(list).join("")}`,
          imageUrls: srcs,
          heroImage: srcs[0],
        });
      }
      await route.fulfill({ json: topic });
    });
    await gotoApp(page);
    await waitForBoardingCard(page);
    await expandMoreOptions(page);

    const fewer = page.getByRole("switch", { name: "Fewer photos" });
    const textOnly = page.getByRole("switch", { name: "Text only" });
    await expect(fewer).toHaveAttribute("aria-checked", "false");
    await textOnly.click();
    await fewer.click();
    await expect(fewer).toHaveAttribute("aria-checked", "true");
    await expect(textOnly).toHaveAttribute("aria-checked", "false");
    await expect(page.getByTestId("pack-estimate")).toContainText("Fewer photos");

    await downloadForFlight(page);
    const rows = await readTable<{ html: string; imageUrls: string[] }>(page, "articleContent");
    const story = rows!.find((row) => row.html.includes("Intro words."))!;
    expect(story.imageUrls).toEqual(srcs.slice(0, 6));
    expect(story.html).toContain("#6 Item 6");
    expect(story.html).not.toContain("#7 Item 7");
    expect(story.html).toContain("See the rest at");
    expect([...fetched].sort()).toEqual([1, 2, 3, 4, 5, 6].map((n) => `list-${n}`));

    await page.reload();
    await openReadyPreflight(page);
    await expandMoreOptions(page);
    await expect(page.getByRole("switch", { name: "Fewer photos" })).toHaveAttribute(
      "aria-checked",
      "true"
    );
    expectNoErrors(errors);
  });

  test("image-lite packs text-first and downloads no images", async ({ page }) => {
    const errors = watchForErrors(page);
    const catalog = await mockCatalog(page);

    await gotoApp(page);
    await waitForBoardingCard(page);

    await expandMoreOptions(page);
    await page.getByRole("switch", { name: "Text only" }).click();
    await downloadForFlight(page);
    await expect(page.getByTestId("cover-story")).toBeVisible();
    await openReadyPreflight(page);

    const ready = page.getByTestId("flight-ready");
    await expect(ready).toContainText("Ready offline");
    await expect(ready).not.toContainText("missing");

    expect(catalog.imageRequests()).toBe(0);

    const editions = (await readTable<TestEdition>(page, "editions")) ?? [];
    expect(editions).toHaveLength(1);
    expect(editions[0]).toMatchObject({
      // T21b: 1h carries 1.75× reading, so all four 3k-word stories fit.
      articleCount: 4,
      verifiedImageCount: 0,
      status: "ready",
    });

    const mode = await waitForAnalyticsEvent(page, "image_mode_changed");
    expect(mode.props).toMatchObject({ imageMode: "lite" });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("offers topics and only topics — the Flight Mood strip is retired", async ({ page }) => {
    const errors = watchForErrors(page);

    // The six-topic catalog used to render all three mood presets, so it is the
    // honest fixture for "they are really gone".
    await mockVibeCatalog(page);
    await gotoApp(page);
    await waitForSixTopicBoardingCard(page);

    await expect(page.getByTestId("vibe-pills")).toHaveCount(0);
    for (const id of ["vibe-deep-focus", "vibe-light-visual", "vibe-world-briefing"]) {
      await expect(page.getByTestId(id)).toHaveCount(0);
    }
    await expect(page.getByText("Flight mood")).toHaveCount(0);
    await expect(page.getByText("Deep Focus")).toHaveCount(0);

    // Topics are still the one selection control, and still pack. (The card
    // starts with every chapter lit, so a tap narrows the flight.)
    const longreads = page.getByTestId("topic-pill-longreads");
    await expect(longreads).toHaveAttribute("aria-pressed", "true");
    await longreads.click();
    await expect(longreads).toHaveAttribute("aria-pressed", "false");
    await downloadForFlight(page);
    await expect(page.getByTestId("cover-story")).toBeVisible();

    // And the retired preset event never fires.
    const rows = (await readTable<{ name: string }>(page, "analyticsQueue")) ?? [];
    expect(rows.some((row) => row.name === "vibe_selected")).toBe(false);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("keeps its technical controls behind one collapsed disclosure", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    const toggle = page.getByTestId("more-options-toggle");
    await expect(toggle).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toContainText("More options");

    // The one path is on screen: topics, flight length and the primary action.
    await expect(page.getByTestId("topic-pills")).toBeVisible();
    await expect(page.getByTestId("flight-length-60")).toBeVisible();
    const packButton = page.getByRole("button", { name: "Download to read offline" });
    await expect(packButton).toBeVisible();

    // ... and nothing technical is painted until it is asked for.
    await expect(page.getByTestId("more-options-region")).toHaveCount(0);
    await expect(page.getByTestId("storage-meter")).toHaveCount(0);
    await expect(page.getByTestId("clear-edition")).toHaveCount(0);
    await expect(page.getByRole("switch", { name: "Text only" })).toHaveCount(0);
    await expect(page.getByRole("switch", { name: "Preview offline mode" })).toHaveCount(0);
    await expect(page.getByText("How downloading works")).toHaveCount(0);

    // The disclosure sits below the primary button, not above it.
    const geometry = await page.evaluate(() => {
      const button = Array.from(document.querySelectorAll("button")).find(
        (element) => (element.textContent ?? "").trim() === "Download to read offline"
      );
      const trigger = document.querySelector('[data-testid="more-options-toggle"]');
      if (!button || !trigger) return null;
      return {
        packBottom: button.getBoundingClientRect().bottom,
        toggleTop: trigger.getBoundingClientRect().top,
        toggleHeight: trigger.getBoundingClientRect().height,
      };
    });
    expect(geometry).not.toBeNull();
    expect(geometry!.toggleTop).toBeGreaterThanOrEqual(geometry!.packBottom);
    expect(geometry!.toggleHeight).toBeGreaterThanOrEqual(44);

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByTestId("more-options-region")).toBeVisible();
    // T18c-b: the storage meter and its clear control moved to the ⚙ sheet, so
    // the boarding card's disclosure is Image-lite and the packing explainer.
    await expect(page.getByTestId("storage-meter")).toHaveCount(0);
    await expect(page.getByTestId("clear-edition")).toHaveCount(0);
    await expect(page.getByRole("switch", { name: "Text only" })).toBeVisible();
    // T18b-c: the offline simulator moved to the ⚙ sheet's Diagnostics section.
    await expect(page.getByRole("switch", { name: "Preview offline mode" })).toHaveCount(0);
    await expect(page.getByText("How downloading works")).toBeVisible();

    // Everything still works when expanded: Image-lite writes through as before.
    await page.getByRole("switch", { name: "Text only" }).click();
    await expect(page.getByRole("switch", { name: "Text only" })).toHaveAttribute(
      "aria-checked",
      "true"
    );
    const mode = await waitForAnalyticsEvent(page, "image_mode_changed");
    expect(mode.props).toMatchObject({ imageMode: "lite" });

    // Collapsing hides the region but never loses the choice.
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByTestId("more-options-region")).toHaveCount(0);
    await expandMoreOptions(page);
    await expect(page.getByRole("switch", { name: "Text only" })).toHaveAttribute(
      "aria-checked",
      "true"
    );

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("refuses to pack with no topic selected", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    await page.getByTestId("topic-pill-tech").click();
    await page.getByTestId("topic-pill-science").click();

    await expect(page.getByText("Pick at least one topic to download.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Download to read offline" })).toBeDisabled();

    const editions = (await readTable<TestEdition>(page, "editions")) ?? [];
    expect(editions).toHaveLength(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

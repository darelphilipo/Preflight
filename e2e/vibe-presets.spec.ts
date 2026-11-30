import { expect, test } from "@playwright/test";
import {
  mockVibeCatalog,
  waitForVibeBoardingCard,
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
 * T8 — one-tap flight-vibe presets on the boarding card.
 *
 * A preset sets every topic in its mood, manual taps still work afterwards (and
 * quietly clear the preset), and the choice survives a reload. The suite mocks
 * a six-topic catalog so all three presets are real, and blocks the service
 * worker so `page.route` can see the packer's own fetches.
 */

test.use({ serviceWorkers: "block" });

type TestEdition = {
  id: string;
  flightMinutes: number;
  articleCount: number;
  status: string;
};

type PreferenceRow = { key: string; value: unknown; updatedAt: number };

test.describe("flight-vibe presets", () => {
  test("one tap sets the mood and the edition packs cleanly", async ({ page }) => {
    const errors = watchForErrors(page);
    const requested: string[] = [];
    page.on("request", (request) => requested.push(new URL(request.url()).pathname));

    await mockVibeCatalog(page);
    await gotoApp(page);
    await waitForVibeBoardingCard(page);

    // Everything starts selected, so no preset claims to be the current mood.
    await expect(page.getByTestId("vibe-deep-focus")).toHaveAttribute("aria-pressed", "false");

    await page.getByTestId("vibe-deep-focus").click();

    await expect(page.getByTestId("vibe-deep-focus")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("topic-pill-longreads")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("topic-pill-science")).toHaveAttribute("aria-pressed", "true");
    for (const id of ["breaks", "culture", "world", "tech"]) {
      await expect(page.getByTestId(`topic-pill-${id}`)).toHaveAttribute(
        "aria-pressed",
        "false"
      );
    }
    await expect(page.getByText("2 of 6 topics selected")).toBeVisible();

    await page.getByRole("button", { name: "Pack for flight" }).click();

    const ready = page.getByTestId("flight-ready");
    await expect(ready).toContainText("Flight ready", { timeout: 20_000 });
    // 1h ≈ 11k words at 3k per story, drawn from the two chosen topics only.
    await expect(ready).toContainText("3 stories");

    expect(requested.some((path) => path.endsWith("/data/topics/longreads.json"))).toBe(true);
    expect(requested.some((path) => path.endsWith("/data/topics/science.json"))).toBe(true);
    expect(requested.some((path) => path.endsWith("/data/topics/world.json"))).toBe(false);

    const editions = (await readTable<TestEdition>(page, "editions")) ?? [];
    expect(editions).toHaveLength(1);
    expect(editions[0]).toMatchObject({ flightMinutes: 60, articleCount: 3, status: "ready" });

    // Anonymous: the preset name, a count and catalog slugs — never a title.
    const vibe = await waitForAnalyticsEvent(page, "vibe_selected");
    expect(vibe.props).toMatchObject({
      vibe: "deep-focus",
      count: 2,
      topicIds: "longreads,science",
    });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("a manual topic tweak clears the preset but keeps the choice", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockVibeCatalog(page);
    await gotoApp(page);
    await waitForVibeBoardingCard(page);

    await page.getByTestId("vibe-world-briefing").click();
    await expect(page.getByTestId("vibe-world-briefing")).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    await expect(page.getByTestId("topic-pill-world")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("topic-pill-tech")).toHaveAttribute("aria-pressed", "true");

    // Drop one topic by hand: the preset steps aside, the survivor stays.
    await page.getByTestId("topic-pill-world").click();

    await expect(page.getByTestId("vibe-world-briefing")).toHaveAttribute(
      "aria-pressed",
      "false"
    );
    await expect(page.getByTestId("topic-pill-world")).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId("topic-pill-tech")).toHaveAttribute("aria-pressed", "true");

    await expect
      .poll(async () => {
        const rows = (await readTable<PreferenceRow>(page, "preferences")) ?? [];
        return rows.find((row) => row.key === "selectedTopics")?.value;
      })
      .toEqual(["tech"]);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the preset survives a reload and can be switched off", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockVibeCatalog(page);
    await gotoApp(page);
    await waitForVibeBoardingCard(page);

    await page.getByTestId("vibe-light-visual").click();
    await expect(page.getByTestId("vibe-light-visual")).toHaveAttribute("aria-pressed", "true");

    // The preset is written to Dexie, so wait for the row before reloading —
    // a navigation can otherwise race the in-flight preference write.
    await expect
      .poll(async () => {
        const rows = (await readTable<PreferenceRow>(page, "preferences")) ?? [];
        return rows.find((row) => row.key === "selectedTopics")?.value;
      })
      .toEqual(["breaks", "culture"]);

    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForVibeBoardingCard(page);

    await expect(page.getByTestId("vibe-light-visual")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("topic-pill-breaks")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("topic-pill-culture")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("topic-pill-world")).toHaveAttribute("aria-pressed", "false");

    // Tapping the active preset again releases its topics; the card then says
    // plainly that a topic is needed instead of silently offering an empty pack.
    await page.getByTestId("vibe-light-visual").click();
    await expect(page.getByTestId("vibe-light-visual")).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByText("Pick at least one topic to pack.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Pack for flight" })).toBeDisabled();

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

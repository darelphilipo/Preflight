import { expect, test } from "@playwright/test";
import {
  PILL_TOPICS,
  mockLandingCatalog,
  mockPillCatalog,
  waitForCatalogReady,
  waitForLandingBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  watchForErrors,
} from "./support/harness";

/**
 * Issue — the topic rail must stay calm under a thumb.
 *
 * Two failures are pinned here on both viewports:
 *  - an empty faint dashed pill used to appear beside `Food` once all 14
 *    chapters were visible/selected;
 *  - deselecting a pinned chapter collapsed the row mid-tap, so the next pill
 *    moved out from under the finger.
 *
 * The first-visit default is also proven: news plus the three calmest reader
 * chapters (`world`, `longreads`, `science`, `health`), never a saved list.
 */

test.use({ serviceWorkers: "block" });

test.describe("topic pills", () => {
  test("starts on the four default chapters and never draws an empty toggle", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await mockPillCatalog(page);
    await gotoApp(page);
    await waitForCatalogReady(page);

    // First visit: exactly the four defaults are selected. Every chapter exists
    // in this production-shaped 14-topic catalog, so no fallback is involved.
    for (const id of ["world", "longreads", "science", "health"]) {
      await expect(page.getByTestId(`topic-pill-${id}`)).toHaveAttribute(
        "aria-pressed",
        "true"
      );
    }
    for (const id of ["tech", "breaks", "curiosity", "food"]) {
      const pill = page.getByTestId(`topic-pill-${id}`);
      if ((await pill.count()) > 0) {
        await expect(pill).toHaveAttribute("aria-pressed", "false");
      }
    }

    // Expand and select every chapter.
    const toggle = page.getByTestId("topics-toggle");
    await toggle.click();
    await expect(toggle).toContainText("Fewer topics");
    for (const topic of PILL_TOPICS) {
      const pill = page.getByTestId(`topic-pill-${topic.id}`);
      await expect(pill).toBeVisible();
      if ((await pill.getAttribute("aria-pressed")) !== "true") await pill.click();
    }

    // 14/14 selected and expanded: the toggle is a real `Fewer topics` control.
    await expect(toggle).toContainText("Fewer topics");

    // Collapsing now hides nothing, so the dashed pill must disappear entirely
    // instead of painting an empty `+ … more` chip beside Food.
    await toggle.click();
    await expect(page.getByTestId("topics-toggle")).toHaveCount(0);
    for (const topic of PILL_TOPICS) {
      await expect(page.getByTestId(`topic-pill-${topic.id}`)).toBeVisible();
    }

    // Deselecting a chapter keeps it exactly where it was: no reflow mid-tap.
    const food = page.getByTestId("topic-pill-food");
    const before = (await food.boundingBox())!;
    await food.click();
    await expect(food).toHaveAttribute("aria-pressed", "false");
    await expect(food).toBeVisible();
    await expect(page.getByTestId("topics-toggle")).toHaveCount(0);

    const after = (await food.boundingBox())!;
    expect(Math.round(after.x)).toBe(Math.round(before.x));
    expect(Math.round(after.y)).toBe(Math.round(before.y));
    expect(Math.round(after.width)).toBe(Math.round(before.width));

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("keeps a deselected pinned chapter visible on the compact landing card", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await mockLandingCatalog(page);
    await gotoApp(page);
    await waitForLandingBoardingCard(page);

    // `health` is selected by default but lives outside the compact six, so it
    // is pinned beside them. Deselecting it must not collapse the row.
    const health = page.getByTestId("topic-pill-health");
    const toggle = page.getByTestId("topics-toggle");
    const label = await toggle.innerText();
    const before = (await health.boundingBox())!;

    await health.click();
    await expect(health).toHaveAttribute("aria-pressed", "false");
    await expect(health).toBeVisible();
    await expect(toggle).toHaveText(label);

    const after = (await health.boundingBox())!;
    expect(Math.round(after.x)).toBe(Math.round(before.x));
    expect(Math.round(after.y)).toBe(Math.round(before.y));

    // An explicit collapse retires the session latch, so an unselected
    // chapter is folded away again (the traveller asked for the calm six).
    await toggle.click();
    await expect(toggle).toHaveText("Fewer topics");
    await toggle.click();
    await expect(page.getByTestId("topic-pill-health")).toHaveCount(0);
    await expect(toggle).not.toHaveText(label);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

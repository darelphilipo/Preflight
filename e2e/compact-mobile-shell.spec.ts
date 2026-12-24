import { expect, test, type Locator } from "@playwright/test";
import {
  downloadForFlight,
  mockCatalog,
  openReadyPreflight,
  waitForBoardingCard,
} from "./support/catalogFixture";
import {
  TABS,
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  watchForErrors,
} from "./support/harness";

/**
 * Issue #23 — the compact-phone shell.
 *
 * A five-device screenshot sweep caught three visual bugs at `375x667`
 * (iPhone SE) that the wider 390px pass never showed:
 *   1. `PRE-FLIGHT` wrapped at its hyphen, making the active tab taller;
 *   2. `OFFLINE READING` clipped to `OFFLINE READ…` in the masthead;
 *   3. the `✓` on `Ready offline` floated onto a line above its text.
 *
 * The default projects still prove 390x844 (mobile) and 1280x800 (desktop);
 * the SE-specific cases resize the page to the exact 375x667 viewport.
 */

test.use({ serviceWorkers: "block" });

const IPHONE_SE = { width: 375, height: 667 } as const;

/** Number of rendered line boxes inside a text element (1 = single line). */
async function lineCount(locator: Locator): Promise<number> {
  return locator.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return range.getClientRects().length;
  });
}

/** The three tab labels with their rendered geometry. */
async function tabGeometry(page: Parameters<typeof primaryNav>[0]) {
  return primaryNav(page)
    .getByRole("button")
    .evaluateAll((buttons) =>
      buttons.map((button) => {
        const label = button.querySelector("span");
        const rect = button.getBoundingClientRect();
        return {
          height: rect.height,
          width: rect.width,
          labelHeight: label ? label.getBoundingClientRect().height : 0,
          labelWidth: label ? label.getBoundingClientRect().width : 0,
        };
      })
    );
}

/** The masthead subtitle must render in full, never as an ellipsis. */
async function expectSubtitleIntact(page: Parameters<typeof primaryNav>[0]): Promise<void> {
  const subtitle = page.getByTestId("header-subtitle");
  await expect(subtitle).toHaveText("Offline reading");

  const metrics = await subtitle.evaluate((node) => ({
    clientWidth: node.clientWidth,
    scrollWidth: node.scrollWidth,
    whiteSpace: getComputedStyle(node).whiteSpace,
  }));

  expect(metrics.whiteSpace).toBe("nowrap");
  expect(
    metrics.scrollWidth,
    "the OFFLINE READING subtitle must not truncate"
  ).toBeLessThanOrEqual(metrics.clientWidth + 1);
}

/** Every bottom-nav label is a single unbroken line, and all tabs match. */
async function expectTabsOnOneLine(page: Parameters<typeof primaryNav>[0]): Promise<void> {
  for (const { id, label } of [
    { id: "preflight", label: TABS[0].label },
    { id: "edition", label: TABS[1].label },
    { id: "saved", label: TABS[2].label },
  ] as const) {
    const navLabel = page.getByTestId(`nav-label-${id}`);
    await expect(navLabel).toHaveText(label);
    expect(await lineCount(navLabel), `${label} must stay on one line`).toBe(1);
    expect(await navLabel.evaluate((node) => getComputedStyle(node).whiteSpace)).toBe(
      "nowrap"
    );
  }

  const tabs = await tabGeometry(page);
  expect(tabs).toHaveLength(3);
  const tabHeights = tabs.map((tab) => tab.height);
  expect(
    Math.max(...tabHeights) - Math.min(...tabHeights),
    "all three tabs must share one height"
  ).toBeLessThanOrEqual(0.5);

  const labelHeights = tabs.map((tab) => tab.labelHeight);
  expect(
    Math.max(...labelHeights) - Math.min(...labelHeights),
    "all three labels must share one line height"
  ).toBeLessThanOrEqual(0.5);

  for (const tab of tabs) {
    expect(
      tab.labelWidth,
      "a nowrap label must still fit inside its tab (no clipped PRE-FLIGHT)"
    ).toBeLessThanOrEqual(tab.width - 1);
  }
}

test.describe("compact phone shell", () => {
  test("keeps the bottom tabs and masthead on one line", async ({ page }) => {
    const errors = watchForErrors(page);
    await gotoApp(page);

    await expectTabsOnOneLine(page);
    await expectSubtitleIntact(page);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("survives the 375x667 iPhone SE viewport", async ({ page }, testInfo) => {
    test.skip(
      testInfo.project.name === "desktop",
      "375x667 is a phone viewport; the desktop project runs the 1280x800 pass"
    );

    const errors = watchForErrors(page);
    await page.setViewportSize(IPHONE_SE);
    await gotoApp(page);

    await expectTabsOnOneLine(page);
    await expectSubtitleIntact(page);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("keeps the Ready offline checkmark inline at 375x667", async ({ page }, testInfo) => {
    test.skip(
      testInfo.project.name === "desktop",
      "375x667 is a phone viewport; the desktop project runs the 1280x800 pass"
    );

    const errors = watchForErrors(page);
    await page.setViewportSize(IPHONE_SE);

    await mockCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    await downloadForFlight(page);
    await openReadyPreflight(page);

    const summary = page.getByTestId("packed-summary");
    await expect(summary).toContainText("Ready offline");
    await expect(page.getByTestId("open-edition")).toBeVisible();

    const geometry = await summary.evaluate((node) => {
      const icon = node.querySelector("svg");
      const text = node.querySelector("span");
      if (!icon || !text) throw new Error("the status line is missing its icon or text");

      const iconBox = icon.getBoundingClientRect();
      const textBox = text.getBoundingClientRect();
      const lineHeight = Number.parseFloat(getComputedStyle(text).lineHeight);

      return {
        flexWrap: getComputedStyle(node).flexWrap,
        iconTop: iconBox.top,
        iconRight: iconBox.right,
        textTop: textBox.top,
        textLeft: textBox.left,
        lineHeight: Number.isFinite(lineHeight) ? lineHeight : textBox.height,
      };
    });

    // The icon sits beside the text, not on a line of its own above it.
    expect(geometry.flexWrap).toBe("nowrap");
    expect(geometry.iconRight).toBeLessThanOrEqual(geometry.textLeft + 1);
    expect(
      Math.abs(geometry.iconTop - geometry.textTop),
      "the checkmark must share the status text's first line"
    ).toBeLessThan(geometry.lineHeight / 2);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

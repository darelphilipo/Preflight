import { expect, test, type Page } from "@playwright/test";
import {
  mockCatalog,
  openSettingsSheet,
  packAndOpenMagazine,
  waitForBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  readTable,
  waitForAnalyticsEvent,
  watchForErrors,
  type AnalyticsEventRow,
} from "./support/harness";

/**
 * Issue — "Share Preflight" beside the coffee link.
 *
 * Sharing must work on both surfaces (⚙ Settings → About and the End of Edition
 * footer) and on BOTH viewports: the native OS sheet when the browser has one,
 * a copied link with a quiet confirmation when it does not, and total silence
 * when the traveller dismisses the OS sheet. The link always renders, even in
 * the public build where `VITE_SUPPORT_URL` is unset.
 *
 * `navigator.share`/`navigator.clipboard` are stubbed per page so the spec never
 * depends on the host OS share dialog (which does not exist in CI).
 */

test.use({ serviceWorkers: "block" });

const SUPPORT_URL = "https://example.com/preflight-support";

type ShareMode = "native" | "abort" | "clipboard";

async function stubShare(page: Page, mode: ShareMode): Promise<void> {
  await page.addInitScript((shareMode: string) => {
    const scope = window as unknown as {
      __shareCalls?: Array<{ title?: string; text?: string; url?: string }>;
      __copiedTexts?: string[];
    };
    scope.__shareCalls = [];
    scope.__copiedTexts = [];

    const nav = navigator as unknown as { share?: unknown; clipboard?: unknown };

    if (shareMode === "native" || shareMode === "abort") {
      Object.defineProperty(nav, "share", {
        configurable: true,
        value: async (data: { title?: string; text?: string; url?: string }) => {
          scope.__shareCalls!.push(data);
          if (shareMode === "abort") {
            throw Object.assign(new Error("dismissed"), { name: "AbortError" });
          }
        },
      });
    } else {
      Object.defineProperty(nav, "share", { configurable: true, value: undefined });
    }

    if (shareMode === "clipboard" || shareMode === "abort") {
      Object.defineProperty(nav, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            scope.__copiedTexts!.push(text);
          },
        },
      });
    }
  }, mode);
}

async function withSupportUrl(page: Page): Promise<void> {
  await page.addInitScript((url) => {
    (window as unknown as { __PREFLIGHT_SUPPORT_URL__?: string }).__PREFLIGHT_SUPPORT_URL__ = url;
  }, SUPPORT_URL);
}

function shareCalls(page: Page) {
  return page.evaluate(
    () =>
      (window as unknown as { __shareCalls?: Array<{ title?: string; text?: string; url?: string }> })
        .__shareCalls ?? []
  );
}

function copiedTexts(page: Page) {
  return page.evaluate(
    () => (window as unknown as { __copiedTexts?: string[] }).__copiedTexts ?? []
  );
}

const EXPECTED_PAYLOAD = {
  title: "Preflight",
  text: "Pack a fresh offline magazine before your next flight — free, no ads, no sign-up.",
  url: "https://pre-flight.in",
};

async function openEditionFooter(page: Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);
  const footer = page.getByTestId("edition-support");
  await footer.scrollIntoViewIfNeeded();
  await expect(footer).toBeVisible();
}

test.describe("share preflight", () => {
  test("Settings → About shares natively beside the coffee link", async ({ page }) => {
    const errors = watchForErrors(page);

    await withSupportUrl(page);
    await stubShare(page, "native");
    await gotoApp(page);
    await openSettingsSheet(page);

    const share = page.getByTestId("settings-share");
    const coffee = page.getByTestId("settings-support");
    await expect(share).toBeVisible();
    await expect(coffee).toBeVisible();
    await expect(share).toContainText("Share Preflight");
    // It is a real 44px thumb target with a quiet outlined pill, not another
    // filled call to action competing with the coffee button.
    expect((await share.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(
      await share.evaluate((element) => getComputedStyle(element).borderTopWidth)
    ).not.toBe("0px");

    await share.click();

    await expect.poll(() => shareCalls(page)).toEqual([EXPECTED_PAYLOAD]);
    const event = await waitForAnalyticsEvent(page, "app_shared");
    expect(event.props).toEqual({ method: "native", surface: "settings" });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("Settings copies the link when the browser has no share sheet", async ({ page }) => {
    const errors = watchForErrors(page);

    await stubShare(page, "clipboard");
    await gotoApp(page);
    await openSettingsSheet(page);

    await page.getByTestId("settings-share").click();

    await expect(page.getByTestId("settings-share-status")).toHaveText(
      "Link copied — ready to share."
    );
    await expect.poll(() => copiedTexts(page)).toEqual(["https://pre-flight.in"]);
    const event = await waitForAnalyticsEvent(page, "app_shared");
    expect(event.props).toEqual({ method: "clipboard", surface: "settings" });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("a dismissed share sheet in Settings stays quiet", async ({ page }) => {
    const errors = watchForErrors(page);

    await stubShare(page, "abort");
    await gotoApp(page);
    await openSettingsSheet(page);

    await page.getByTestId("settings-share").click();
    // Give the rejected share a beat to settle before grading silence.
    await page.waitForTimeout(400);

    await expect(page.getByTestId("settings-share-status")).toHaveCount(0);
    expect(await copiedTexts(page)).toEqual([]);
    const queue = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
    expect(queue.filter((row) => row.name === "app_shared")).toHaveLength(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the End of Edition shares natively on the coffee line", async ({ page }) => {
    const errors = watchForErrors(page);

    await withSupportUrl(page);
    await stubShare(page, "native");
    await openEditionFooter(page);

    const footer = page.getByTestId("edition-support");
    const share = page.getByTestId("edition-share");
    await expect(share).toBeVisible();
    expect((await share.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);

    // One quiet line: "Enjoyed your flight? Buy me a coffee · Share Preflight".
    await expect(footer).toContainText("Buy me a coffee · Share Preflight");
    expect(
      await footer.evaluate((root) => {
        const coffee = root.querySelector('[data-testid="edition-support-link"]');
        const shareButton = root.querySelector('[data-testid="edition-share"]');
        return Boolean(
          coffee &&
            shareButton &&
            (coffee.compareDocumentPosition(shareButton) & Node.DOCUMENT_POSITION_FOLLOWING)
        );
      })
    ).toBe(true);

    await share.click();

    await expect.poll(() => shareCalls(page)).toEqual([EXPECTED_PAYLOAD]);
    const event = await waitForAnalyticsEvent(page, "app_shared");
    expect(event.props).toEqual({ method: "native", surface: "colophon" });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("the End of Edition copies the link without a share sheet", async ({ page }) => {
    const errors = watchForErrors(page);

    await stubShare(page, "clipboard");
    await openEditionFooter(page);

    await page.getByTestId("edition-share").click();

    await expect(page.getByTestId("edition-share-status")).toHaveText(
      "Link copied — ready to share."
    );
    await expect.poll(() => copiedTexts(page)).toEqual(["https://pre-flight.in"]);
    const event = await waitForAnalyticsEvent(page, "app_shared");
    expect(event.props).toEqual({ method: "clipboard", surface: "colophon" });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("a dismissed share sheet at the end of the edition stays quiet", async ({ page }) => {
    const errors = watchForErrors(page);

    await stubShare(page, "abort");
    await openEditionFooter(page);

    await page.getByTestId("edition-share").click();
    await page.waitForTimeout(400);

    await expect(page.getByTestId("edition-share-status")).toHaveCount(0);
    expect(await copiedTexts(page)).toEqual([]);
    const queue = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
    expect(queue.filter((row) => row.name === "app_shared")).toHaveLength(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

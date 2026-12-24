import { expect, test } from "@playwright/test";

import {
  auditDialog,
  auditStructure,
  findUnnamedControls,
  focusIsVisible,
} from "./support/a11yAudit";
import {
  expandMoreOptions,
  mockGalleryCatalog,
  packAndOpenMagazine,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  watchForErrors,
} from "./support/harness";

/**
 * T14c — the programmatic accessibility gate.
 *
 * WCAG 2.1 Level A is mostly about structure, and structure is the part a
 * screenshot cannot show: one `banner`, one `main`, one `navigation`, an `h1`
 * that opens the outline without a skipped level, and a name on every control
 * (an icon-only button is invisible to a screen reader otherwise).
 *
 * The audit helpers live in `e2e/support/a11yAudit.ts` and read the *rendered*
 * document — no test ids, no component internals — so a future refactor cannot
 * make the gate pass by accident.
 */

test.use({ serviceWorkers: "block" });

test("the boarding card keeps one landmark set, one h1 and an unbroken outline", async ({
  page,
}) => {
  const errors = watchForErrors(page);
  await gotoApp(page);
  await expandMoreOptions(page);

  // WCAG 3.1.1 / 2.4.2: a language on the document and a real title.
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await expect(page).toHaveTitle(/Preflight/);

  const report = await auditStructure(page);

  expect(report.banners, "exactly one banner landmark").toBe(1);
  expect(report.mains, "exactly one main landmark").toBe(1);
  expect(report.navigation, "exactly one navigation landmark").toBe(1);
  expect(report.h1Count, "exactly one h1 on the boarding card").toBe(1);
  expect(report.skips, "the heading outline never skips a level").toEqual([]);
  expect(report.unlabelledImages, "every image carries an alt attribute").toEqual([]);

  // The outline really is the shape the copy promises: the h1, then the
  // boarding card, then the folded explainer.
  expect(report.headings.map((heading) => heading.level)).toEqual([1, 2, 3]);

  await expectNoHorizontalOverflow(page);
  expectNoErrors(errors);
});

test("the edition and the saved tab keep the same structure", async ({ page }) => {
  const errors = watchForErrors(page);
  await mockGalleryCatalog(page);
  await gotoApp(page);
  await expect(page).toHaveTitle(/Free Offline, Ad-Free Reading App/);

  await packAndOpenMagazine(page);
  // T14c: the title names the screen the history entry will reopen.
  await expect(page).toHaveTitle(/Reading/);

  const edition = await auditStructure(page);
  expect(edition.banners, "the Edition has one banner").toBe(1);
  expect(edition.mains, "the Edition has one main").toBe(1);
  expect(edition.navigation, "the Edition has one navigation").toBe(1);
  expect(edition.h1Count, "exactly one h1 while no story is open").toBe(1);
  expect(edition.skips, "the Edition outline never skips a level").toEqual([]);
  expect(edition.unlabelledImages, "every Edition image carries an alt").toEqual([]);

  await primaryNav(page).getByRole("button", { name: "Saved" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page).toHaveTitle(/Saved/);

  const saved = await auditStructure(page);
  expect(saved.banners, "the Saved tab has one banner").toBe(1);
  expect(saved.mains, "the Saved tab has one main").toBe(1);
  expect(saved.navigation, "the Saved tab has one navigation").toBe(1);
  expect(saved.h1Count, "exactly one h1 on the Saved tab").toBe(1);
  expect(saved.skips, "the Saved outline never skips a level").toEqual([]);
  expect(saved.unlabelledImages, "every Saved image carries an alt").toEqual([]);

  await expectNoHorizontalOverflow(page);
  expectNoErrors(errors);
});

test("every interactive control on every route has an accessible name", async ({ page }) => {
  const errors = watchForErrors(page);
  await mockGalleryCatalog(page);
  await gotoApp(page);
  await expandMoreOptions(page);

  const boardingCard = await findUnnamedControls(page);
  expect(boardingCard, "unnamed controls on the boarding card").toEqual([]);

  await packAndOpenMagazine(page);
  const edition = await findUnnamedControls(page);
  expect(edition, "unnamed controls on the Edition").toEqual([]);

  // The gallery only exists once the spread is packed, so its tiles are proven
  // here rather than on the boarding card.
  await expect(page.getByTestId("photo-gallery")).toBeVisible();
  expect(
    await page.getByTestId("photo-gallery").locator('[aria-label=""]').count(),
    "no gallery control is labelled with an empty string"
  ).toBe(0);

  await primaryNav(page).getByRole("button", { name: "Saved" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  const saved = await findUnnamedControls(page);
  expect(saved, "unnamed controls on the Saved tab").toEqual([]);

  expectNoErrors(errors);
});

test("each overlay is a named modal dialog with a heading, and Escape closes it", async ({
  page,
}) => {
  const errors = watchForErrors(page);
  await mockGalleryCatalog(page);
  await gotoApp(page);
  await packAndOpenMagazine(page);

  // 1. The cabin reader: its own h1 documents the story it is showing.
  await page.getByTestId("open-cover-story").click();
  await expect(page.getByTestId("article-reader")).toBeVisible();

  const reader = await auditDialog(page);
  expect(reader, "the reader is a dialog").not.toBeNull();
  expect(reader?.modal, "the reader is modal").toBe(true);
  expect(reader?.name, "the reader has an accessible name").toContain("Reading");
  expect(reader?.headings.length, "the reader carries exactly one heading").toBe(1);
  expect(reader?.headings[0].level, "the reader's heading is an h1").toBe(1);
  expect(reader?.unnamedControls, "unnamed reader controls").toEqual([]);

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("article-reader")).toHaveCount(0);

  // 2. The photo viewer: named by the photo, not by the word "viewer".
  await page.getByTestId("photo-gallery").locator('[data-testid^="gallery-photo-"]').first().click();
  await expect(page.getByTestId("gallery-viewer")).toBeVisible();

  const viewer = await auditDialog(page);
  expect(viewer?.modal, "the photo viewer is modal").toBe(true);
  expect(viewer?.name, "the viewer is named after the photo").not.toBe("");
  expect(viewer?.name, "the viewer never falls back to a generic label").not.toBe(
    "Photo gallery viewer"
  );
  expect(viewer?.headings.length, "the viewer carries exactly one heading").toBe(1);
  expect(viewer?.unnamedControls, "unnamed viewer controls").toEqual([]);

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("gallery-viewer")).toHaveCount(0);

  // 3. Wind Down: labelled by its own heading.
  await page.getByTestId("open-winddown").click();
  await expect(page.getByTestId("winddown-overlay")).toBeVisible();

  const windDown = await auditDialog(page);
  expect(windDown?.modal, "Wind Down is modal").toBe(true);
  expect(windDown?.name, "Wind Down is named by its heading").toContain("cabin");
  expect(windDown?.headings.length, "Wind Down carries exactly one heading").toBe(1);
  expect(windDown?.unnamedControls, "unnamed Wind Down controls").toEqual([]);

  await page.keyboard.press("Escape");
  await expect(page.getByTestId("winddown-overlay")).toHaveCount(0);

  await expectNoHorizontalOverflow(page);
  expectNoErrors(errors);
});

test("keyboard focus always lands on a visibly ringed control", async ({ page }) => {
  const errors = watchForErrors(page);
  await gotoApp(page);

  const visited: string[] = [];
  for (let step = 0; step < 14; step += 1) {
    await page.keyboard.press("Tab");
    const focused = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      return (
        el.getAttribute("data-testid") ??
        el.getAttribute("aria-label") ??
        (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40) ??
        el.tagName
      );
    });
    if (!focused) break;
    visited.push(focused);
    expect(await focusIsVisible(page), `focus ring on "${focused}" (Tab #${step + 1})`).toBe(true);
  }

  // The run must have actually walked the card, not bounced off one element.
  expect(visited.length).toBeGreaterThanOrEqual(10);

  expectNoErrors(errors);
});

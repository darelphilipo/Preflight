import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  watchForErrors,
} from "./support/harness";

/**
 * Static SEO landing pages (the guides under `public/<slug>/`).
 *
 * Every document is plain HTML with zero JavaScript, so it must render
 * without the app shell and without an internet connection: above-the-fold CTA
 * to `/`, readable comparison/FAQ copy, a 12px text floor and no horizontal
 * panning on a phone. Every case runs on BOTH viewports (`mobile` 390x844 and
 * `desktop` 1280x800).
 */

test.use({ serviceWorkers: "block" });

const DIST = path.join(process.cwd(), "dist");
const LANDING_AT_ROOT =
  /^\/(offline-reading-flights|pocket-alternative|offline-commute-reading|distraction-free-reading|omnivore-instapaper-alternative|offline-reading-without-wifi)\/$/;

const LANDINGS = [
  {
    path: "/offline-reading-flights/",
    canonical: "https://pre-flight.in/offline-reading-flights/",
    title:
      "Offline Reading App for Flights — Read News & Longreads in Airplane Mode | Preflight",
    heading: "Read a whole magazine in airplane mode.",
    cta: "Pack your flight edition →",
  },
  {
    path: "/pocket-alternative/",
    canonical: "https://pre-flight.in/pocket-alternative/",
    title: "Free Offline Pocket Alternative (No Account, No Ads) | Preflight",
    heading: "Your flight reading, packed before you board.",
    cta: "Try Preflight free →",
  },
  {
    path: "/offline-commute-reading/",
    canonical: "https://pre-flight.in/offline-commute-reading/",
    title: "Read News Offline on Your Subway or Train Commute | Preflight",
    heading: "Read news offline on your subway or train commute.",
    cta: "Pack your commute edition →",
  },
  {
    path: "/distraction-free-reading/",
    canonical: "https://pre-flight.in/distraction-free-reading/",
    title: "Distraction-Free Reading App: No Ads, No Feed | Preflight",
    heading: "Read something good, then stop.",
    cta: "Start reading →",
  },
  {
    path: "/omnivore-instapaper-alternative/",
    canonical: "https://pre-flight.in/omnivore-instapaper-alternative/",
    title: "Free Omnivore & Instapaper Alternative, No Account | Preflight",
    heading: "A reading list that fills itself.",
    cta: "Try Preflight free →",
  },
  {
    path: "/offline-reading-without-wifi/",
    canonical: "https://pre-flight.in/offline-reading-without-wifi/",
    title: "Read Articles Offline Without Wi-Fi (Free) | Preflight",
    heading: "Read articles without Wi‑Fi, wherever you end up.",
    cta: "Download something to read →",
  },
] as const;

/** The footer label every guide uses for each of the others. */
const FOOTER_LABELS: Record<string, string> = {
  "/offline-reading-flights/": "Offline reading for flights",
  "/offline-commute-reading/": "Commute reading guide",
  "/offline-reading-without-wifi/": "Reading without Wi-Fi",
  "/distraction-free-reading/": "Distraction-free reading",
  "/pocket-alternative/": "Free Pocket alternative",
  "/omnivore-instapaper-alternative/": "Omnivore & Instapaper alternative",
};

const siblingsOf = (landingPath: string) =>
  Object.entries(FOOTER_LABELS)
    .filter(([href]) => href !== landingPath)
    .map(([href, label]) => ({ href, label }));

/**
 * Serve the built landing documents from their production root paths.
 *
 * `vite preview` mounts the whole build under the app base (`/preflight/` in
 * the test harness) while GitHub Pages ships with `VITE_BASE=/`. Routing the
 * root URLs to the exact files in `dist/` keeps this spec pointed at the
 * URLs Google, Bing and a real visitor will use, without changing the shared
 * base for every other spec.
 */
async function serveLandingFiles(page: Page): Promise<void> {
  await page.route("**/*", async (route) => {
    const { pathname } = new URL(route.request().url());
    const match = LANDING_AT_ROOT.exec(pathname);
    if (match) {
      return route.fulfill({
        path: path.join(DIST, match[1], "index.html"),
        contentType: "text/html; charset=utf-8",
      });
    }
    if (pathname === "/favicon.svg") {
      return route.fulfill({
        path: path.join(DIST, "favicon.svg"),
        contentType: "image/svg+xml",
      });
    }
    return route.continue();
  });
}

/** Open a landing page at its real production URL. */
async function openLanding(page: Page, landingPath: string): Promise<void> {
  await serveLandingFiles(page);
  const response = await page.goto(landingPath, { waitUntil: "domcontentloaded" });
  expect(response, `${landingPath} should answer`).not.toBeNull();
  expect(response!.status(), `${landingPath} should be 200`).toBe(200);
}

/** The smallest rendered font size, proving the 12px floor holds. */
async function smallestFontSize(page: Page): Promise<number> {
  return page.evaluate(() => {
    let smallest = Number.POSITIVE_INFINITY;
    for (const element of Array.from(document.querySelectorAll("body *"))) {
      if (element.closest("script, style")) continue;
      const hasOwnText = Array.from(element.childNodes).some(
        (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim().length > 0
      );
      if (!hasOwnText) continue;
      const size = Number.parseFloat(getComputedStyle(element).fontSize);
      if (Number.isFinite(size) && size < smallest) smallest = size;
    }
    return smallest;
  });
}

test.describe("static landing pages", () => {
  for (const landing of LANDINGS) {
    test(`${landing.path} renders from static HTML with no JavaScript`, async ({ page }) => {
      const errors = watchForErrors(page);

      // Prove zero-JS: no executable scripts and no script files at all.
      await openLanding(page, landing.path);

      expect(await page.title()).toBe(landing.title);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(landing.heading);
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        "href",
        landing.canonical
      );

      // One primary CTA above the fold, pointing at the app root.
      const cta = page.locator("a.cta").first();
      await expect(cta).toBeVisible();
      await expect(cta).toHaveText(landing.cta);
      await expect(cta).toHaveAttribute("href", "/");

      // The document itself ships no executable JavaScript.
      await expect(page.locator("script:not([type='application/ld+json'])")).toHaveCount(0);
      const jsonLd = await page.locator("script[type='application/ld+json']").allTextContents();
      expect(jsonLd.length).toBeGreaterThan(0);
      for (const block of jsonLd) {
        const parsed = JSON.parse(block) as { "@graph"?: Array<{ "@type"?: string }> };
        const types = (parsed["@graph"] ?? []).map((entry) => entry["@type"]);
        expect(types).toContain("SoftwareApplication");
        expect(types).toContain("FAQPage");
      }

      // A real FAQ that opens without a line of JavaScript.
      const firstFaq = page.locator("details").first();
      await expect(firstFaq).toBeVisible();
      await expect(firstFaq).toHaveJSProperty("open", false);
      await firstFaq.locator("summary").click();
      await expect(firstFaq).toHaveJSProperty("open", true);
      await expect(firstFaq.locator("p").first()).toBeVisible();

      // Phone-sized type floor and no sideways panning.
      expect(await smallestFontSize(page)).toBeGreaterThanOrEqual(12);
      await expectNoHorizontalOverflow(page);

      // Footer gives a way back to the app and to every other guide.
      const footer = page.locator("footer");
      await expect(footer.locator('a[href="/"]').first()).toBeVisible();
      for (const sibling of siblingsOf(landing.path)) {
        await expect(footer.locator(`a[href="${sibling.href}"]`).first()).toHaveText(
          sibling.label
        );
      }

      expectNoErrors(errors);
    });

    test(`${landing.path} cross-links and Back return cleanly`, async ({ page }) => {
      const errors = watchForErrors(page);

      await openLanding(page, landing.path);
      for (const sibling of siblingsOf(landing.path)) {
        await page.locator("footer").locator(`a[href="${sibling.href}"]`).first().click();
        await expect(page).toHaveURL(new RegExp(`${sibling.href}$`));
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

        // Browser / Android Back steps back to the guide you came from.
        await page.goBack();
        await expect(page).toHaveURL(new RegExp(`${landing.path}$`));
        await expect(page.getByRole("heading", { level: 1 })).toHaveText(landing.heading);
        await expect(page.locator("a.cta").first()).toHaveAttribute("href", "/");
      }

      await expectNoHorizontalOverflow(page);
      expectNoErrors(errors);
    });
  }
});

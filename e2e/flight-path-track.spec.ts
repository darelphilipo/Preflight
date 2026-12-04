import { expect, test, type Page } from "@playwright/test";
import {
  CATALOG_INDEX,
  CATALOG_TOPICS,
  IMAGE_BYTES,
  waitForBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  watchForErrors,
} from "./support/harness";

/**
 * T20b — the flight-path packing track (`ONLINE ··· ✈ ··· OFFLINE`).
 *
 * The old horizontal bar is now a dotted route between two quiet labels, with
 * a small plane that parks at the current progress. These tests prove the
 * metaphor stays honest (the plane's position is the real progress value), that
 * it never widens the page in any theme, that `prefers-reduced-motion` freezes
 * the glide, and that the single-progress rule from T20a still holds.
 *
 * Both viewports run these tests (`mobile` 390x844, `desktop` 1280x800); the
 * 390x720 case is mobile-only because it models real browser chrome.
 */

test.use({ serviceWorkers: "block" });

const onMobile = () => test.info().project.name === "mobile";

/**
 * The shared fixture answers instantly, which would flash the packing state
 * past the browser. Topic *and* image payloads are delayed here so the plane
 * has a real journey to observe at both 4% and 50%+.
 */
async function mockSlowCatalog(page: Page, delayMs = 3_000): Promise<void> {
  await page.route("**/data/index.json", (route) => route.fulfill({ json: CATALOG_INDEX }));
  await page.route("**/data/topics/*.json", async (route) => {
    const id = route.request().url().endsWith("/science.json") ? "science" : "tech";
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    await route.fulfill({ json: CATALOG_TOPICS[id] });
  });
  await page.route("**/data/images/**", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    await route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES });
  });
}

type TrackSnapshot = {
  progress: number;
  planeLeftPercent: number;
  planeCenter: number;
  trackLeft: number;
  trackWidth: number;
  transitionDuration: string;
};

async function readTrack(page: Page): Promise<TrackSnapshot> {
  return page.evaluate(() => {
    const bar = document.querySelector('[data-testid="pack-progress"]') as HTMLElement | null;
    const track = document.querySelector('[data-testid="flight-path"]') as HTMLElement | null;
    const plane = document.querySelector(
      '[data-testid="flight-path-plane"]'
    ) as HTMLElement | null;

    if (!bar || !track || !plane) throw new Error("the flight path is not mounted");

    const trackBox = track.getBoundingClientRect();
    const planeBox = plane.getBoundingClientRect();

    return {
      progress: Number(bar.dataset.progress),
      planeLeftPercent: Number.parseFloat(plane.style.left),
      planeCenter: planeBox.left + planeBox.width / 2,
      trackLeft: trackBox.left,
      trackWidth: trackBox.width,
      transitionDuration: getComputedStyle(plane).transitionDuration,
    };
  });
}

/** Start a pack and wait for the track to report its first real value. */
async function startPacking(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Pack for flight" }).click();
  await expect(page.getByTestId("pack-progress")).toBeVisible();

  await page.waitForFunction(() => {
    const bar = document.querySelector('[data-testid="pack-progress"]');
    return Boolean(bar && Number((bar as HTMLElement).dataset.progress) > 0);
  });
}

/** The plane must sit exactly on the reported progress, within sub-pixel slack. */
async function expectPlaneOnProgress(page: Page): Promise<TrackSnapshot> {
  // The plane glides to its new position over 420ms. Let the CSS transition
  // finish before measuring, but ignore the infinite spinner animation — that
  // one never finishes while packing.
  await page.evaluate(async () => {
    const transitions = document
      .getAnimations()
      .filter((animation) => animation instanceof CSSTransition);
    await Promise.all(transitions.map((animation) => animation.finished.catch(() => undefined)));
  });

  const snapshot = await readTrack(page);

  expect(snapshot.progress).toBeGreaterThan(0);
  expect(snapshot.progress).toBeLessThanOrEqual(100);
  expect(snapshot.planeLeftPercent).toBeCloseTo(snapshot.progress, 1);

  const expectedCenter = snapshot.trackLeft + (snapshot.trackWidth * snapshot.progress) / 100;
  expect(
    Math.abs(snapshot.planeCenter - expectedCenter),
    `the plane should park at ${snapshot.progress}% of the route`
  ).toBeLessThanOrEqual(2);

  return snapshot;
}

test.describe("flight-path packing track", () => {
  test("draws ONLINE ··· ✈ ··· OFFLINE and parks the plane on the real progress", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await mockSlowCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);

    await startPacking(page);

    // The two endpoints are real, legible labels (12px floor) — not decoration
    // that shrank below the reading line on a phone.
    const online = page.getByTestId("flight-path-online");
    const offline = page.getByTestId("flight-path-offline");
    await expect(online).toBeVisible();
    await expect(offline).toBeVisible();
    await expect(online).toHaveText("ONLINE");
    await expect(offline).toHaveText("OFFLINE");

    for (const label of [online, offline]) {
      const fontSize = await label.evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
      expect(fontSize).toBeGreaterThanOrEqual(12);
    }

    // The progressbar keeps its accessible contract while the row is decorative.
    const bar = page.getByTestId("pack-progress");
    await expect(bar).toHaveAttribute("role", "progressbar");
    const valuenow = Number(await bar.getAttribute("aria-valuenow"));
    expect(valuenow).toBeGreaterThan(0);

    const first = await expectPlaneOnProgress(page);

    // Once images verify, the plane really travels rather than sitting still.
    await page.waitForFunction(() => {
      const bar = document.querySelector('[data-testid="pack-progress"]');
      return Boolean(bar && Number((bar as HTMLElement).dataset.progress) >= 50);
    });
    const later = await expectPlaneOnProgress(page);
    expect(later.progress).toBeGreaterThan(first.progress);
    expect(later.planeCenter).toBeGreaterThan(first.planeCenter);

    // The track is a packing-only view: the verified handoff replaces it.
    await expect(page.getByTestId("open-edition")).toBeVisible({ timeout: 30_000 });
    await expect(bar).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("stays inside the card in Light, Sepia and Cabin Dim", async ({ page }) => {
    const errors = watchForErrors(page);

    await mockSlowCatalog(page, 4_000);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await startPacking(page);

    for (const theme of ["light", "sepia", "oled"] as const) {
      for (let i = 0; i < 3; i += 1) {
        if ((await page.locator("html").getAttribute("data-theme")) === theme) break;
        await page.getByTestId("theme-cycle").click();
      }
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);

      // Let the body colour transitions settle before sampling; the packing
      // spinner is an infinite animation and is deliberately excluded.
      await page.evaluate(async () => {
        const transitions = document
          .getAnimations()
          .filter((animation) => animation instanceof CSSTransition);
        await Promise.all(
          transitions.map((animation) => animation.finished.catch(() => undefined))
        );
      });

      await expect(page.getByTestId("flight-path")).toBeVisible();
      const colours = await page.evaluate(() => {
        const probe = (value: string) => {
          const node = document.createElement("div");
          node.style.color = value;
          document.body.appendChild(node);
          const colour = getComputedStyle(node).color;
          node.remove();
          return colour;
        };

        return {
          online: getComputedStyle(
            document.querySelector('[data-testid="flight-path-online"]') as HTMLElement
          ).color,
          offline: getComputedStyle(
            document.querySelector('[data-testid="flight-path-offline"]') as HTMLElement
          ).color,
          plane: getComputedStyle(
            document.querySelector('[data-testid="flight-path-plane"]') as HTMLElement
          ).color,
          muted: probe("var(--pf-muted)"),
          ink: probe("var(--pf-ink)"),
        };
      });

      // The labels and the plane resolve to their theme tokens, never to a
      // transparent `color-mix` fallback that would vanish on one theme.
      expect(colours.online, `${theme}: ONLINE label colour`).toBe(colours.muted);
      expect(colours.offline, `${theme}: OFFLINE label colour`).toBe(colours.muted);
      expect(colours.plane, `${theme}: plane colour`).toBe(colours.ink);

      await expectPlaneOnProgress(page);
      await expectNoHorizontalOverflow(page);
    }

    expectNoErrors(errors);
  });

  test("parks the plane when the traveller prefers reduced motion", async ({ page }) => {
    const errors = watchForErrors(page);

    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockSlowCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await startPacking(page);

    const snapshot = await expectPlaneOnProgress(page);
    // Transition is neutralised (the stylesheet's 0.01ms guard resolves to
    // 0.00001s), so progress changes snap instead of gliding.
    expect(parseFloat(snapshot.transitionDuration)).toBeLessThanOrEqual(0.001);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("fits above the tab bar at 390x720 while packing", async ({ page }) => {
    test.skip(!onMobile(), "390x720 models mobile browser chrome; desktop has room to spare");

    const errors = watchForErrors(page);
    await page.setViewportSize({ width: 390, height: 720 });

    await mockSlowCatalog(page);
    await gotoApp(page);
    await waitForBoardingCard(page);
    await startPacking(page);

    const navTop = (await primaryNav(page).boundingBox())!.y;
    const track = await page.getByTestId("flight-path").boundingBox();
    expect(track).not.toBeNull();
    // The whole flight row — labels included — stays above the tab bar and
    // inside the card, so the track never becomes its own scroll target.
    expect(track!.x).toBeGreaterThanOrEqual(0);
    expect(track!.x + track!.width).toBeLessThanOrEqual(390 + 0.5);
    expect(track!.y + track!.height).toBeLessThanOrEqual(navTop + 0.5);

    // Still one progress indicator: the in-card track, never the dock too.
    await expect(page.getByTestId("sticky-pack-dock")).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

import { expect, test, type Page } from "@playwright/test";
import {
  CATALOG_INDEX,
  CATALOG_TOPICS,
  IMAGE_BYTES,
  makeArticle,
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

/** A captive portal answering a topic request with HTML instead of JSON. */
const PORTAL_HTML = "<!doctype html><html><body><h1>Airport Wi-Fi sign-in</h1></body></html>";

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
  trailWidth: number;
  trailTransitionDuration: string;
  trailColor: string;
};

async function readTrack(page: Page): Promise<TrackSnapshot> {
  return page.evaluate(() => {
    const bar = document.querySelector('[data-testid="pack-progress"]') as HTMLElement | null;
    const track = document.querySelector('[data-testid="flight-path"]') as HTMLElement | null;
    const plane = document.querySelector(
      '[data-testid="flight-path-plane"]'
    ) as HTMLElement | null;
    const trail = document.querySelector(
      '[data-testid="flight-path-trail"]'
    ) as HTMLElement | null;

    if (!bar || !track || !plane || !trail) throw new Error("the flight path is not mounted");

    const trackBox = track.getBoundingClientRect();
    const planeBox = plane.getBoundingClientRect();
    const trailStyle = getComputedStyle(trail);

    return {
      progress: Number(bar.dataset.progress),
      planeLeftPercent: Number.parseFloat(plane.style.left),
      planeCenter: planeBox.left + planeBox.width / 2,
      trackLeft: trackBox.left,
      trackWidth: trackBox.width,
      transitionDuration: getComputedStyle(plane).transitionDuration,
      trailWidth: trail.getBoundingClientRect().width,
      trailTransitionDuration: trailStyle.transitionDuration,
      trailColor: trailStyle.borderTopColor,
    };
  });
}

/** Start a pack and wait for the track to report its first real value. */
async function startPacking(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Download to read offline" }).click();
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

  // Issue fix — the coloured trail covers exactly the distance already flown,
  // and eases with the same duration as the plane.
  const expectedTrail = (snapshot.trackWidth * snapshot.progress) / 100;
  expect(
    Math.abs(snapshot.trailWidth - expectedTrail),
    `the trail should cover ${snapshot.progress}% of the route`
  ).toBeLessThanOrEqual(2);
  expect(snapshot.trailTransitionDuration).toBe(snapshot.transitionDuration);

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

    // Issue fix — the plane is Lucide's takeoff icon and travels left-to-right
    // on its own. Rotating the older `Plane` by 90° pointed it nose-down, which
    // read as a crash rather than a departure.
    const planeIcon = page.getByTestId("flight-path-plane").locator("svg");
    await expect(planeIcon).toHaveClass(/lucide-plane-takeoff/);
    await expect(planeIcon).not.toHaveClass(/rotate-90/);
    expect(await planeIcon.evaluate((node) => getComputedStyle(node).transform)).toBe("none");

    // Issue fix — the technical narration ("Downloading photos — 60/115")
    // is not traveller-facing and used to clip behind the tab bar on a phone.
    // It stays in the accessibility tree (1×1px, clipped) while packing, so a
    // screen reader still hears progress; only failures are painted.
    const status = page.getByTestId("pack-status");
    await expect(status).toHaveCount(1);
    await expect(status).toHaveAttribute("aria-live", "polite");
    await expect(status).toHaveClass(/sr-only/);
    await expect(status).toContainText(
      /Checking the catalog|Downloading topics|Downloading photos|Saving your stories/
    );
    const statusStyle = await status.evaluate((node) => {
      const style = getComputedStyle(node);
      return {
        position: style.position,
        width: style.width,
        height: style.height,
        overflow: style.overflow,
      };
    });
    expect(statusStyle.position).toBe("absolute");
    expect(statusStyle.width).toBe("1px");
    expect(statusStyle.height).toBe("1px");
    expect(statusStyle.overflow).toBe("hidden");

    const first = await expectPlaneOnProgress(page);

    // Once images verify, the plane really travels rather than sitting still.
    await page.waitForFunction(() => {
      const bar = document.querySelector('[data-testid="pack-progress"]');
      return Boolean(bar && Number((bar as HTMLElement).dataset.progress) >= 15);
    });
    const later = await expectPlaneOnProgress(page);
    expect(later.progress).toBeGreaterThan(first.progress);
    expect(later.planeCenter).toBeGreaterThan(first.planeCenter);

    // The track is a packing-only view: the automatic #read handoff replaces it.
    await expect(page.getByTestId("cover-story")).toBeVisible({ timeout: 30_000 });
    await expect(bar).toHaveCount(0);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("counts the photos, fills the button and says how long is left", async ({ page }) => {
    const errors = watchForErrors(page);
    await mockSlowCatalog(page, 10);
    const photos = Array.from({ length: 48 }, (_, i) => `./data/images/p${i}.webp`);
    await page.route("**/data/topics/*.json", async (route) => {
      const id = route.request().url().endsWith("/science.json") ? "science" : "tech";
      const topic = structuredClone(CATALOG_TOPICS[id]);
      // Six per story: a story's later photos are not part of this wait.
      if (id === "tech") {
        topic.articles = Array.from({ length: 8 }, (_, i) => ({
          ...makeArticle(i + 1, "tech"),
          wordCount: 1_000,
          imageUrls: photos.slice(i * 6, i * 6 + 6),
        }));
      }
      await route.fulfill({ json: topic });
    });
    await page.route("**/data/images/**", async (route) => {
      // Long enough for a time to be shown, which needs a few seconds of pace.
      await new Promise((resolve) => setTimeout(resolve, 1_400));
      await route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES });
    });
    await gotoApp(page);
    await waitForBoardingCard(page);
    await startPacking(page);

    const detail = page.getByTestId("pack-detail");
    await expect(detail).toHaveText(/^Photo \d+ of \d+$/);
    await expect(detail).toHaveText(/^Photo \d+ of \d+ · (about [1-6]0 sec left|about 1 min left|a few seconds left)$/);
    await expect(page.getByRole("button", { name: /^Downloading… [1-9]\d%$/ })).toBeVisible();

    // The button fills to the same point the plane has reached.
    const [fill, progress] = await page.evaluate(() => [
      (document.querySelector('[data-testid="pack-button-fill"]') as HTMLElement).style.width,
      (document.querySelector('[data-testid="pack-progress"]') as HTMLElement).dataset.progress,
    ]);
    expect(fill).toBe(`${progress}%`);

    // All of it is on screen above the tab bar, without scrolling.
    const box = await detail.boundingBox();
    const nav = await page.getByRole("navigation", { name: "Primary" }).boundingBox();
    if (nav && nav.y > 200) expect(box!.y + box!.height).toBeLessThanOrEqual(nav.y);
    await expectNoHorizontalOverflow(page);

    await page.getByTestId("pack-cancel").click();
    await expect(detail).toHaveCount(0);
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
          trail: getComputedStyle(
            document.querySelector('[data-testid="flight-path-trail"]') as HTMLElement
          ).borderTopColor,
          muted: probe("var(--pf-muted)"),
          ink: probe("var(--pf-ink)"),
          accent: probe("var(--pf-accent)"),
        };
      });

      // The labels and the plane resolve to their theme tokens, never to a
      // transparent `color-mix` fallback that would vanish on one theme.
      expect(colours.online, `${theme}: ONLINE label colour`).toBe(colours.muted);
      expect(colours.offline, `${theme}: OFFLINE label colour`).toBe(colours.muted);
      expect(colours.plane, `${theme}: plane colour`).toBe(colours.ink);
      expect(colours.trail, `${theme}: flown trail colour`).toBe(colours.accent);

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
    expect(parseFloat(snapshot.trailTransitionDuration)).toBeLessThanOrEqual(0.001);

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

  /**
   * Issue fix — quieting the technical narration must not silence a real
   * failure. When the pack cannot produce an edition, `pack-status` comes back
   * as painted, readable copy so the traveller knows to try again.
   */
  test("paints the failure message when a pack cannot finish", async ({ page }) => {
    const errors = watchForErrors(page);

    await page.route("**/data/index.json", (route) => route.fulfill({ json: CATALOG_INDEX }));
    await page.route("**/data/topics/*.json", (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: PORTAL_HTML })
    );

    await gotoApp(page);
    await waitForBoardingCard(page);
    await page.getByRole("button", { name: "Download to read offline" }).click();

    const status = page.getByTestId("pack-status");
    await expect(status).toContainText("No topic data could be loaded", { timeout: 20_000 });
    await expect(status).not.toHaveClass(/sr-only/);
    await expect(status).toHaveAttribute("aria-live", "polite");

    // Painted means a real box a traveller can read — not the 1×1px clipped
    // copy that belongs to a running pack.
    const box = await status.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(12);
    const fontSize = await status.evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
    expect(fontSize).toBeGreaterThanOrEqual(12);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

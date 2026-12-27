import { expect, test, type Page } from "@playwright/test";
import {
  CATALOG_INDEX,
  CATALOG_TOPICS,
  IMAGE_BYTES,
  downloadFreshCopy,
  expandMoreOptions,
  makeArticle,
  openSettingsSheet,
  waitForBoardingCard,
} from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  readCachePaths,
  readTable,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";

/**
 * A download hands over once every story has its text and first six photos. The
 * rest arrive while the traveller reads, and survive a lost connection, a
 * closed app, a new download and a clear.
 */

test.use({ serviceWorkers: "block" });

const PHOTOS = 14;
const FIRST = 6;
const LATER = 2 * (PHOTOS - FIRST);
const photo = (story: string, index: number) => `./data/images/${story}-p${index}.webp`;
const isLater = (path: string) => Number(/-p(\d+)\.webp$/.exec(path)?.[1] ?? 0) > FIRST;

type StoryRow = {
  id: string;
  pendingImages?: string[];
  verifiedImageCount: number;
  isBookmarked: boolean;
};
type Edition = {
  id: string;
  totalBytes: number;
  imageUrls: string[];
  verifiedImageCount: number;
  status: string;
};

interface Network {
  /** Later photos wait until this is called. */
  open: () => void;
  requested: string[];
  gone: Set<string>;
  /** Later photos fail as if the signal were too weak. */
  weak: boolean;
}

async function mockPhotoStories(page: Page): Promise<Network> {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  const network: Network = { open, requested: [], gone: new Set(), weak: false };
  const stories = [1, 2].map((index) => {
    const base = makeArticle(index, "tech");
    const imageUrls = Array.from({ length: PHOTOS }, (_, i) => photo(base.id, i + 1));
    return {
      ...base,
      heroImage: imageUrls[0],
      imageUrls,
      html: imageUrls
        .map((src, i) => `<h2>#${i + 1} Item</h2><p>${"word ".repeat(40)}</p><img src="${src}">`)
        .join(""),
    };
  });

  await page.route("**/data/index.json", (route) =>
    route.fulfill({ json: { ...CATALOG_INDEX, topics: [CATALOG_INDEX.topics[0]] } })
  );
  await page.route("**/data/topics/*.json", (route) =>
    route.fulfill({ json: { ...CATALOG_TOPICS.tech, articles: stories } })
  );
  await page.route("**/data/images/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().resourceType() !== "image") network.requested.push(path);
    if (isLater(path)) await gate;
    if (network.weak && isLater(path)) {
      await route.abort("connectionreset").catch(() => {});
      return;
    }
    if ([...network.gone].some((name) => path.endsWith(name))) {
      await route.fulfill({ status: 404, body: "" }).catch(() => {});
      return;
    }
    await route
      .fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES })
      .catch(() => {});
  });
  return network;
}

async function download(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Download to read offline" }).click();
  await expect(page.getByTestId("cover-story")).toBeVisible();
}

const edition = async (page: Page) => (await readTable<Edition>(page, "editions"))![0];
const pendingCount = async (page: Page) =>
  ((await readTable<StoryRow>(page, "articles")) ?? []).reduce(
    (sum, row) => sum + (row.pendingImages?.length ?? 0),
    0
  );
const names = (paths: string[]) => paths.map((path) => path.split("/").pop()!).sort();
const cached = async (page: Page) => names((await readCachePaths(page)).images);

test("Read opens after six photos a story, and the rest arrive while reading", async ({ page }) => {
  const errors = watchForErrors(page);
  const network = await mockPhotoStories(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await download(page);

  // Read is open although not one later photo has arrived.
  const before = await edition(page);
  expect(before.status).toBe("ready");
  expect(before.verifiedImageCount).toBe(2 * FIRST);
  expect(await cached(page)).toHaveLength(2 * FIRST);
  expect(await pendingCount(page)).toBe(LATER);
  const line = page.getByTestId("photo-backfill");
  await expect(line).toHaveText(`Saving more photos · 0 of ${LATER} · keep the app open`);
  await expectNoHorizontalOverflow(page);

  // The open story shows boxes, not broken pictures, and says what is coming.
  await page.getByTestId("open-cover-story").click();
  const body = page.getByTestId("reader-body");
  await expect(body.locator("img[data-pending-src]")).toHaveCount(PHOTOS - FIRST);
  await expect(page.getByTestId("reader-photos-left")).toHaveText(
    `Saving ${PHOTOS - FIRST} more photos…`
  );

  network.open();
  await expect(body.locator("img[data-pending-src]")).toHaveCount(0);
  await expect(body.locator("img[src]")).toHaveCount(PHOTOS);
  await expect(page.getByTestId("reader-photos-left")).toHaveText("Photos saved");
  await page.goBack();
  await expect(page.getByTestId("reader-body")).toHaveCount(0);
  await expect(line).toHaveText("All photos saved");

  // The device and its records agree, down to the bytes.
  const after = await edition(page);
  expect(await pendingCount(page)).toBe(0);
  expect(names(after.imageUrls)).toEqual(await cached(page));
  expect(after.imageUrls).toHaveLength(2 * PHOTOS);
  expect(after.verifiedImageCount).toBe(2 * PHOTOS);
  expect(after.totalBytes - before.totalBytes).toBe(LATER * IMAGE_BYTES.byteLength);
  // Each photo was downloaded once.
  expect(new Set(network.requested).size).toBe(network.requested.length);
  const event = await waitForAnalyticsEvent(page, "extra_photos_saved");
  expect(event.props).toEqual({ photos: LATER, missed: 0 });
  expectNoErrors(errors);
});

test("a lost connection keeps what arrived and carries on after reopening", async ({
  page,
  context,
}) => {
  const network = await mockPhotoStories(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await download(page);
  await expect(page.getByTestId("photo-backfill")).toHaveAttribute("data-phase", "saving");

  await context.setOffline(true);
  await expect(page.getByTestId("photo-backfill")).toHaveText(
    `${LATER} more photos will download when you’re online`
  );
  await page.getByTestId("open-cover-story").click();
  await expect(page.getByTestId("reader-photos-left")).toHaveText(
    `${PHOTOS - FIRST} more photos will download when you’re online`
  );
  await expect(page.getByTestId("reader-body").locator("img[src]")).toHaveCount(FIRST);
  await page.goBack();

  // The app is closed and opened again later, with a connection.
  network.open();
  await context.setOffline(false);
  await page.reload();
  await expect.poll(() => pendingCount(page), { timeout: 15_000 }).toBe(0);
  expect(await cached(page)).toHaveLength(2 * PHOTOS);
});

test("the story being read gets its photos first", async ({ page }) => {
  const network = await mockPhotoStories(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await download(page);
  // Six requests are already waiting on the network; the second story is next.
  await expect.poll(() => network.requested.filter(isLater).length).toBe(6);
  const first = /tech-\d/.exec(network.requested.filter(isLater)[0])![0];
  const other = first === "tech-1" ? "tech-2" : "tech-1";
  await page.evaluate((id) => {
    window.location.hash = `#article/${id}`;
  }, other);
  await page.reload();
  await expect(page.getByTestId("reader-body")).toBeVisible();

  const start = network.requested.length;
  await expect.poll(() => network.requested.length, { timeout: 10_000 }).toBe(start + 6);
  expect(network.requested.slice(start).every((path) => path.includes(`/${other}-`))).toBe(true);
  network.open();
  await expect.poll(() => pendingCount(page), { timeout: 10_000 }).toBe(0);
});

test("removing the download halfway stops the rest and leaves nothing behind", async ({ page }) => {
  const network = await mockPhotoStories(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await download(page);
  await expect(page.getByTestId("photo-backfill")).toHaveAttribute("data-phase", "saving");

  await openSettingsSheet(page);
  await page.getByTestId("clear-edition").click();
  await page.getByTestId("clear-edition").click();
  await expect.poll(async () => (await readTable(page, "editions"))?.length).toBe(0);

  const asked = network.requested.length;
  network.open();
  await page.waitForTimeout(1_500);
  expect(await cached(page)).toEqual([]);
  expect(network.requested).toHaveLength(asked);
});

test("a bookmarked story still gets its photos after the download is replaced", async ({ page }) => {
  const network = await mockPhotoStories(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await download(page);
  await page.getByTestId("open-cover-story").click();
  await page.getByTestId("reader-bookmark").click();
  await page.goBack();

  // The next download carries other stories.
  await page.unroute("**/data/topics/*.json");
  await page.route("**/data/topics/*.json", (route) =>
    route.fulfill({ json: { ...CATALOG_TOPICS.tech, articles: [makeArticle(9, "tech")] } })
  );
  await primaryNav(page).getByRole("button", { name: "Preflight" }).click();
  await page.getByTestId("repack").click();
  await downloadFreshCopy(page);
  await expect
    .poll(async () => (await readTable<StoryRow>(page, "articles"))?.map((row) => row.id).sort())
    .toContain("tech-9");
  expect(await pendingCount(page)).toBe(PHOTOS - FIRST);

  network.open();
  await expect.poll(() => pendingCount(page), { timeout: 10_000 }).toBe(0);
  expect(await cached(page)).toHaveLength(PHOTOS + 1);
  // The new edition does not claim the kept story's photos as its own.
  expect((await edition(page)).imageUrls).toHaveLength(1);
});

test("a photo the site no longer has is given up only after three tries", async ({ page }) => {
  await page.clock.install();
  const network = await mockPhotoStories(page);
  network.gone.add("tech-1-p9.webp");
  network.open();
  await gotoApp(page);
  await waitForBoardingCard(page);
  await download(page);
  const line = page.getByTestId("photo-backfill");
  const tries = () => network.requested.filter((path) => path.endsWith("tech-1-p9.webp")).length;

  await expect(line).toHaveAttribute("data-phase", "waiting");
  expect(await pendingCount(page)).toBe(1);
  await page.clock.fastForward(31_000);
  await expect.poll(tries).toBe(2);
  await expect(line).toHaveAttribute("data-phase", "waiting");
  expect(await pendingCount(page)).toBe(1);
  await page.clock.fastForward(61_000);
  await expect(line).toHaveText("Photos saved, except 1 that wasn’t available");
  expect(tries()).toBe(3);
  expect(await pendingCount(page)).toBe(0);
  expect((await edition(page)).imageUrls).toHaveLength(2 * PHOTOS - 1);
});

test("a photo that is only missing for a moment still arrives", async ({ page }) => {
  await page.clock.install();
  const network = await mockPhotoStories(page);
  network.gone.add("tech-1-p9.webp");
  network.open();
  await gotoApp(page);
  await waitForBoardingCard(page);
  await download(page);
  await expect(page.getByTestId("photo-backfill")).toHaveAttribute("data-phase", "waiting");
  network.gone.clear();
  await page.clock.fastForward(31_000);
  await expect(page.getByTestId("photo-backfill")).toHaveText("All photos saved");
  expect(await cached(page)).toHaveLength(2 * PHOTOS);
});

test("a login page answering for the site never costs a photo", async ({ page }) => {
  await page.clock.install();
  const network = await mockPhotoStories(page);
  network.gone.add(".webp");
  await gotoApp(page);
  await waitForBoardingCard(page);
  network.gone.clear();
  await download(page);
  await page.route("**/data/index.json", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: "<h1>Log in to Wi-Fi</h1>" })
  );
  network.gone.add(".webp");
  network.open();
  const line = page.getByTestId("photo-backfill");
  for (const wait of [31_000, 61_000, 121_000, 241_000]) {
    await expect(line).toHaveAttribute("data-phase", "waiting");
    await page.clock.fastForward(wait);
    await page.waitForTimeout(300);
  }
  expect(await pendingCount(page)).toBe(LATER);
});

test("photos arriving above the line being read do not move it", async ({ page }) => {
  const network = await mockPhotoStories(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await download(page);
  await page.getByTestId("open-cover-story").click();
  const body = page.getByTestId("reader-body");
  await expect(body.locator("img[data-pending-src]")).toHaveCount(PHOTOS - FIRST);
  // Safari does not keep the place by itself, so this must hold without help.
  await page.addStyleTag({ content: "* { overflow-anchor: none !important; }" });

  const heading = body.locator("h2", { hasText: "#12 Item" });
  await heading.evaluate((node) => node.scrollIntoView({ block: "start" }));
  await page.mouse.move(200, 300);
  await page.mouse.wheel(0, -60);
  await page.waitForTimeout(300);
  const top = async () => (await heading.boundingBox())!.y;
  const height = () => body.evaluate((node) => node.scrollHeight);
  const [before, tall] = [await top(), await height()];

  network.open();
  await expect(body.locator("img[data-pending-src]")).toHaveCount(0);
  // The square test photos are taller than their boxes, so the body really grew.
  await expect.poll(height).toBeGreaterThan(tall + 200);
  expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(2);
});

test("a full device keeps the stories and stops asking for photos", async ({ page }) => {
  await page.addInitScript(() => {
    const put = Cache.prototype.put;
    Cache.prototype.put = function (request, response) {
      if (/-p(7|8|9|1\d)\.webp/.test(String(request))) {
        return Promise.reject(new DOMException("full", "QuotaExceededError"));
      }
      return put.call(this, request, response);
    };
  });
  const network = await mockPhotoStories(page);
  network.open();
  await gotoApp(page);
  await waitForBoardingCard(page);
  await download(page);
  await expect(page.getByTestId("photo-backfill")).toHaveText(
    `No space left, so ${LATER} photos weren’t saved`
  );
  expect(network.requested.filter(isLater).length).toBeLessThan(LATER);
  expect((await edition(page)).imageUrls).toHaveLength(2 * FIRST);
  await page.getByTestId("open-cover-story").click();
  await expect(page.getByTestId("reader-body")).toContainText("#14 Item");
});

test("the download says what is left, and every tab shows it until it is done", async ({ page }) => {
  const errors = watchForErrors(page);
  const network = await mockPhotoStories(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await expect(page.getByTestId("nav-photo-ring")).toHaveCount(0);
  await download(page);

  const toast = page.getByTestId("ready-toast");
  await expect(toast).toHaveText(
    `Ready offline · 2 stories. Keep the app open to save ${LATER} more photos.`
  );
  const box = (await toast.locator("p").boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await expectNoHorizontalOverflow(page);

  const ring = page.getByTestId("nav-photo-ring");
  for (const tab of ["Preflight", "Saved", "Read"]) {
    // The ring is decoration: the tab keeps its plain name.
    await primaryNav(page).getByRole("button", { name: tab, exact: true }).click();
    await expect(ring).toBeVisible();
  }
  await primaryNav(page).getByRole("button", { name: "Saved", exact: true }).click();
  await expect(page.getByTestId("photo-backfill")).toHaveCount(0);

  network.open();
  await expect(page.getByTestId("nav-photo-tick")).toBeVisible();
  await expect(ring).toHaveCount(0);
  await expect(page.getByTestId("photo-backfill-announcer")).toHaveText("All photos saved");
  await expect(page.getByTestId("nav-photo-tick")).toHaveCount(0, { timeout: 9_000 });
  expectNoErrors(errors);
});

test("the message stops asking to keep the app open once all photos are saved", async ({ page }) => {
  const network = await mockPhotoStories(page);
  network.open();
  await gotoApp(page);
  await waitForBoardingCard(page);
  await download(page);
  await expect(page.getByTestId("photo-backfill")).toHaveText("All photos saved");
  await expect(page.getByTestId("ready-toast")).toHaveText("Ready offline · 2 stories");
});

test("a weak connection is called that, and Try now carries on at once", async ({ page }) => {
  const network = await mockPhotoStories(page);
  network.weak = true;
  network.open();
  await gotoApp(page);
  await waitForBoardingCard(page);
  await download(page);
  const line = page.getByTestId("photo-backfill");
  await expect(line).toHaveText(`Weak connection, will retry · ${LATER} left`);
  await expect(page.getByTestId("nav-photo-ring")).toHaveAttribute("data-phase", "waiting");
  await page.getByTestId("open-cover-story").click();
  await expect(page.getByTestId("reader-photos-left")).toHaveText(
    `${PHOTOS - FIRST} photos still to come, will retry`
  );
  await page.goBack();
  await expectNoHorizontalOverflow(page);

  const retry = page.getByTestId("photo-backfill-retry");
  // The page may still be settling after Back, so measure until it is.
  await expect(async () => {
    const button = (await retry.boundingBox())!;
    const text = (await line.boundingBox())!;
    expect(button.height).toBeGreaterThanOrEqual(44);
    // Beside the text, so the list below does not move when it comes and goes.
    expect(button.x).toBeGreaterThanOrEqual(text.x + text.width);
  }).toPass({ timeout: 5_000 });
  network.weak = false;
  await retry.click();
  await expect(line).toHaveText("All photos saved");
  await expect(retry).toHaveCount(0);
  expect(await cached(page)).toHaveLength(2 * PHOTOS);
});

test("a story says when one of its photos could not be saved", async ({ page }) => {
  await page.clock.install();
  const network = await mockPhotoStories(page);
  network.gone.add("tech-1-p9.webp");
  network.open();
  await gotoApp(page);
  await waitForBoardingCard(page);
  await download(page);
  const line = page.getByTestId("photo-backfill");
  await expect(line).toHaveText("1 photo didn’t load, will retry");
  await page.getByTestId("open-cover-story").click();
  await expect(page.getByTestId("reader-body")).toContainText("#9 Item");
  await page.clock.fastForward(31_000);
  await expect
    .poll(() => network.requested.filter((path) => path.endsWith("tech-1-p9.webp")).length)
    .toBe(2);
  await expect(line).toHaveAttribute("data-phase", "waiting");
  await page.clock.fastForward(61_000);
  await expect(page.getByTestId("reader-photos-left")).toHaveText(
    "1 photo in this story couldn’t be saved"
  );
});

for (const mode of ["Text only", "Fewer photos"]) {
  test(`${mode} downloads nothing in the background`, async ({ page }) => {
    const network = await mockPhotoStories(page);
    network.open();
    await gotoApp(page);
    await waitForBoardingCard(page);
    await expandMoreOptions(page);
    await page.getByRole("switch", { name: mode }).click();
    await download(page);
    await page.waitForTimeout(1_000);
    expect(await pendingCount(page)).toBe(0);
    expect(network.requested.filter(isLater)).toEqual([]);
    await expect(page.getByTestId("photo-backfill")).toHaveCount(0);
  });
}

test("a reading time tapped before the topics load is kept", async ({ page }) => {
  await mockPhotoStories(page);
  await page.route("**/data/index.json", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await route.fallback();
  });
  await gotoApp(page);
  await page.getByTestId("flight-length-360").click();
  await waitForBoardingCard(page);
  await expect(page.getByTestId("flight-length-360")).toHaveAttribute("aria-pressed", "true");
});

test("a reading time tapped at the very moment the saved one is read is kept", async ({ page }) => {
  await mockPhotoStories(page);
  // Taps right after the read has left, so the read still answers with the old one.
  await page.addInitScript(() => {
    for (const name of ["getAll", "openCursor"] as const) {
      const read = IDBObjectStore.prototype[name] as (...args: unknown[]) => IDBRequest;
      (IDBObjectStore.prototype as unknown as Record<string, unknown>)[name] = function (
        this: IDBObjectStore,
        ...args: unknown[]
      ) {
        const request = read.apply(this, args);
        const button = document.querySelector<HTMLElement>("[data-testid=flight-length-360]");
        if (this.name === "preferences" && button && !document.body.dataset.tapped) {
          document.body.dataset.tapped = "yes";
          button.click();
        }
        return request;
      };
    }
  });
  await gotoApp(page);
  await waitForBoardingCard(page);
  await expect(page.locator("body")).toHaveAttribute("data-tapped", "yes");
  await expect(page.getByTestId("flight-length-360")).toHaveAttribute("aria-pressed", "true");
});

test("a quick connection saves more than six photos at once", async ({ page }) => {
  await mockPhotoStories(page).then((network) => network.open());
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started = 0;
  let waiting = 0;
  await page.route("**/data/images/**", async (route) => {
    if (isLater(new URL(route.request().url()).pathname)) {
      started += 1;
      if (started > 6) {
        waiting += 1;
        await held;
      }
    }
    await route.fallback();
  });
  await gotoApp(page);
  await waitForBoardingCard(page);
  await download(page);
  await expect.poll(() => waiting).toBe(LATER - 6);
  expect(LATER - 6).toBeGreaterThan(6);
  release();
  await expect(page.getByTestId("photo-backfill")).toHaveText("All photos saved");
  expect(await cached(page)).toHaveLength(2 * PHOTOS);
  expect(await pendingCount(page)).toBe(0);
});

test("a thumbnail that fails during the download still arrives in the list", async ({ page }) => {
  await page.clock.install();
  const errors = watchForErrors(page);
  const network = await mockPhotoStories(page);
  network.gone.add("tech-2-p1.webp");
  network.gone.add("tech-1-p1.webp");
  await gotoApp(page);
  await waitForBoardingCard(page);
  await download(page);
  const thumb = page.getByTestId("thumb-tech-2");
  const hero = async (id: string) =>
    (await readTable<{ id: string; heroImage: string | null }>(page, "articleContent"))!.find(
      (row) => row.id === id
    )!.heroImage;
  // The next photo stands in until the real one is here.
  expect(await hero("tech-1")).toContain("p2.webp");

  // The open story keeps its place and is not reloaded by its own thumbnail.
  await page.getByTestId("open-cover-story").click();
  const body = page.getByTestId("reader-body");
  await body.evaluate((node) => node.setAttribute("data-same", "yes"));
  network.open();
  await expect(page.getByTestId("nav-photo-ring")).toHaveAttribute("data-phase", "waiting");
  network.gone.clear();
  await page.clock.fastForward(31_000);
  await expect.poll(() => pendingCount(page)).toBe(0);
  await expect(body).toHaveAttribute("data-same", "yes");
  await page.goBack();

  await expect(page.getByTestId("photo-backfill")).toHaveText("All photos saved");
  expect(await hero("tech-1")).toContain("p1.webp");
  expect(await hero("tech-2")).toContain("p1.webp");
  await expect(thumb).toHaveAttribute("src", /p1\.webp/);
  await expect(page.getByTestId("cover-story").locator("img")).toHaveAttribute("src", /p1\.webp/);
  expect(await cached(page)).toHaveLength(2 * PHOTOS);
  expect(await edition(page)).toMatchObject({ status: "ready" });
  expect(errors.pageErrors).toEqual([]);
});

test("a story left without any photo gets its thumbnail back", async ({ page }) => {
  await page.clock.install();
  const network = await mockPhotoStories(page);
  network.gone.add(".webp");
  network.open();
  await gotoApp(page);
  await waitForBoardingCard(page);
  await download(page);
  await expect(page.getByTestId("photo-backfill")).toHaveAttribute("data-phase", "waiting");
  await expect(page.getByTestId("thumb-tech-2")).toHaveCount(0);

  network.gone.clear();
  await page.clock.fastForward(31_000);
  await expect(page.getByTestId("thumb-tech-2")).toHaveAttribute("src", /p1\.webp/);
  await expect(page.getByTestId("photo-backfill")).toHaveText("All photos saved");
});

test("a saved photo the browser fails to load is shown from the stored copy", async ({ page }) => {
  const network = await mockPhotoStories(page);
  network.open();
  await page.route("**/data/images/**", async (route) => {
    // What an <img> asks for fails; what the download itself fetches arrives.
    if (route.request().resourceType() === "image") await route.abort();
    else await route.fallback();
  });
  await gotoApp(page);
  await waitForBoardingCard(page);
  await download(page);
  // The card, not the picture: that one is swapped while it scrolls into view.
  await page.getByTestId("story-tech-2").scrollIntoViewIfNeeded();
  for (const image of [page.getByTestId("thumb-tech-2"), page.getByTestId("cover-image")]) {
    await expect(image).toHaveAttribute("src", /^blob:/);
    await expect
      .poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth))
      .toBeGreaterThan(0);
  }
});

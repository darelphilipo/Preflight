import { expect, test, type Page } from "@playwright/test";
import {
  CATALOG_INDEX,
  CATALOG_TOPICS,
  GENERATED_AT,
  IMAGE_BYTES,
  closeSettingsSheet,
  expandMoreOptions,
  openSettingsSheet,
  type TestTopicPayload,
} from "./support/catalogFixture";
import {
  DB_NAME,
  IMAGE_CACHE,
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  readCachePaths,
  readTable,
  waitForAnalyticsEvent,
  watchForErrors,
  type AnalyticsEventRow,
} from "./support/harness";

/**
 * T3c — Offline packer edge cases.
 *
 * Four real-world failure modes that the happy-path specs cannot reach:
 *
 *  1. **Base path.** The app is served from `/preflight/`. A page URL without a
 *     trailing slash (or a nested route) used to make `document.baseURI` point
 *     at the wrong directory, so `./data/index.json` 404'd. `resolveUrl()` now
 *     anchors on the build-time `import.meta.env.BASE_URL` instead.
 *  2. **Captive portals.** Airport Wi-Fi answers *everything* with its own HTML
 *     login page and HTTP 200. Images and JSON must be validated, never cached,
 *     and never crash the pack.
 *  3. **Cache Storage creep.** Only one edition lives on the device, so the
 *     previous flight's images must be pruned after every pack (including a
 *     switch to image-lite).
 *  4. **Honest failure copy.** A pack with nothing in it must say so, not
 *     "Edition saved".
 *
 * Service workers stay blocked so `page.route` can serve every byte itself.
 */

test.use({ serviceWorkers: "block" });

type TestEdition = {
  id: string;
  status: string;
  articleCount: number;
  verifiedImageCount: number;
  imageUrls?: string[];
};

const PORTAL_HTML = "<html><body>Sign in to Airport Wi-Fi to continue</body></html>";

/** A topic payload whose images carry a per-flight suffix (pruning proof). */
function topicWithSuffix(topicId: "tech" | "science", suffix: string): TestTopicPayload {
  const base = CATALOG_TOPICS[topicId];

  return {
    ...base,
    articles: base.articles.map((article) => ({
      ...article,
      imageUrls: article.imageUrls.map((url) => url.replace(/\.webp$/, `-${suffix}.webp`)),
    })),
  };
}

/** Serve the catalog fixture, with a per-image suffix the test can rotate. */
async function mockSuffixedCatalog(
  page: Page,
  suffix: () => string
): Promise<void> {
  await page.route("**/data/index.json", (route) => route.fulfill({ json: CATALOG_INDEX }));
  await page.route("**/data/topics/*.json", (route) => {
    const id = route.request().url().endsWith("/science.json") ? "science" : "tech";
    return route.fulfill({ json: topicWithSuffix(id, suffix()) });
  });
  await page.route("**/data/images/**", (route) =>
    route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES })
  );
}

/** Insert raw rows into `analyticsQueue` (auto-increment ids are left to Dexie). */
async function seedAnalyticsRows(
  page: Page,
  rows: Omit<AnalyticsEventRow, "id">[]
): Promise<void> {
  await page.evaluate(
    async ({ dbName, events }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(dbName);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });

      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction("analyticsQueue", "readwrite");
          const store = tx.objectStore("analyticsQueue");
          for (const event of events) store.add(event);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        });
      } finally {
        db.close();
      }
    },
    { dbName: DB_NAME, events: rows }
  );
}

const DAY_MS = 24 * 60 * 60 * 1000;

test.describe("packer hardening", () => {
  test("resolves the catalog from the configured base on a nested route", async ({ page }) => {
    const errors = watchForErrors(page);
    const requested: string[] = [];

    page.on("request", (request) => requested.push(new URL(request.url()).pathname));

    // Anything asked for under the nested route is a base-resolution bug.
    await page.route("**/data/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.includes("/nested/")) return route.fulfill({ status: 404, body: "wrong base" });

      if (path.endsWith("/index.json")) return route.fulfill({ json: CATALOG_INDEX });
      if (path.endsWith("/science.json")) {
        return route.fulfill({ json: CATALOG_TOPICS.science });
      }
      if (path.endsWith("/tech.json")) return route.fulfill({ json: CATALOG_TOPICS.tech });

      return route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES });
    });

    // Establish the real origin + base path, then load the app one level deeper.
    await gotoApp(page);
    const basePath = new URL(page.url()).pathname;
    const nested = new URL("nested/route/", page.url()).toString();
    await page.goto(nested, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();

    // `document.baseURI` is now the nested route; the packer must ignore it.
    expect(await page.evaluate(() => document.baseURI)).toContain("/nested/route/");

    await expect(page.getByTestId("catalog-summary")).toContainText("4 stories");

    await page.getByRole("button", { name: "Pack for flight" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline", {
      timeout: 20_000,
    });

    // The document itself legitimately lives on the nested route; no *data*
    // request may, or the base resolution regressed to `document.baseURI`.
    const nestedDataRequests = requested.filter(
      (path) => path.includes("/nested/") && path.includes("/data/")
    );
    expect(nestedDataRequests).toEqual([]);
    expect(requested.some((path) => path.endsWith("/data/index.json"))).toBe(true);

    const editions = (await readTable<TestEdition>(page, "editions")) ?? [];
    expect(editions).toHaveLength(1);
    expect(editions[0].status).toBe("ready");

    const cached = await readCachePaths(page);
    expect(cached.images.filter((path) => path.endsWith(".webp"))).toHaveLength(4);
    expect(cached.images.every((path) => path.startsWith(`${basePath}data/images/`))).toBe(true);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("rejects captive-portal HTML images and caches none of them", async ({ page }) => {
    const errors = watchForErrors(page);

    await page.route("**/data/index.json", (route) => route.fulfill({ json: CATALOG_INDEX }));
    await page.route("**/data/topics/*.json", (route) => {
      const id = route.request().url().endsWith("/science.json") ? "science" : "tech";
      return route.fulfill({ json: CATALOG_TOPICS[id] });
    });
    // The classic airport portal: HTTP 200, an HTML login page, no image.
    await page.route("**/data/images/**", (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: PORTAL_HTML })
    );

    await gotoApp(page);
    await expect(page.getByTestId("catalog-summary")).toContainText("4 stories");

    await page.getByRole("button", { name: "Pack for flight" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("4 photos missing", {
      timeout: 20_000,
    });

    const editions = (await readTable<TestEdition>(page, "editions")) ?? [];
    expect(editions).toHaveLength(1);
    expect(editions[0].status).toBe("partial");
    expect(editions[0].verifiedImageCount).toBe(0);

    // Nothing HTML was written into the image bucket.
    const cached = await readCachePaths(page);
    expect(cached.images.filter((path) => path.endsWith(".webp"))).toEqual([]);

    const completed = await waitForAnalyticsEvent(page, "pack_completed");
    expect(completed.props).toMatchObject({
      status: "partial",
      verifiedImageCount: 0,
      totalImages: 4,
    });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("rejects an HTML body already sitting in the image cache", async ({ page }) => {
    const errors = watchForErrors(page);

    await page.route("**/data/index.json", (route) => route.fulfill({ json: CATALOG_INDEX }));
    await page.route("**/data/topics/*.json", (route) => {
      const id = route.request().url().endsWith("/science.json") ? "science" : "tech";
      return route.fulfill({ json: CATALOG_TOPICS[id] });
    });
    await page.route("**/data/images/**", (route) =>
      route.fulfill({ status: 200, contentType: "image/webp", body: IMAGE_BYTES })
    );

    await gotoApp(page);
    await expect(page.getByTestId("catalog-summary")).toContainText("4 stories");

    // Poison the cache the way a previous portal visit would have: a cache HIT
    // must still be content-type validated, not trusted blindly.
    const poisoned = await page.evaluate(async (cacheName) => {
      const url = new URL("./data/images/tech-1.webp", document.baseURI).toString();
      const cache = await caches.open(cacheName);
      await cache.put(
        new Request(url),
        new Response("<html>portal</html>", { headers: { "content-type": "text/html" } })
      );
      return url;
    }, IMAGE_CACHE);

    await page.getByRole("button", { name: "Pack for flight" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("1 photo missing", {
      timeout: 20_000,
    });

    const editions = (await readTable<TestEdition>(page, "editions")) ?? [];
    expect(editions[0]).toMatchObject({ status: "partial", verifiedImageCount: 3 });

    const cached = await readCachePaths(page);
    expect(cached.images.some((path) => path === new URL(poisoned).pathname)).toBe(false);
    expect(cached.images.filter((path) => path.endsWith(".webp"))).toHaveLength(3);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("prunes the previous flight's images and clears them for image-lite", async ({ page }) => {
    const errors = watchForErrors(page);
    let suffix = "a";

    await mockSuffixedCatalog(page, () => suffix);
    await gotoApp(page);
    const basePath = new URL(page.url()).pathname;
    await expect(page.getByTestId("catalog-summary")).toContainText("4 stories");

    // Flight 1 — images `-a.webp`.
    await page.getByRole("button", { name: "Pack for flight" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline", {
      timeout: 20_000,
    });

    const first = await readCachePaths(page);
    expect(first.images.filter((path) => path.endsWith("-a.webp"))).toHaveLength(4);

    // Flight 2 — a different catalog generation, so every image is new.
    // T5e: after a verified pack the primary action reads "Open Edition →", so
    // repacking the same choices starts from the quiet new-edition control.
    suffix = "b";
    await page.getByTestId("repack").click();
    await page.getByRole("button", { name: "Replace edition" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline", {
      timeout: 20_000,
    });

    await expect
      .poll(async () => {
        const cached = await readCachePaths(page);
        return cached.images.filter((path) => path.endsWith(".webp")).sort();
      })
      .toEqual([
        `${basePath}data/images/science-1-b.webp`,
        `${basePath}data/images/science-2-b.webp`,
        `${basePath}data/images/tech-1-b.webp`,
        `${basePath}data/images/tech-2-b.webp`,
      ]);

    const editions = (await readTable<TestEdition>(page, "editions")) ?? [];
    expect(editions).toHaveLength(1);
    expect(editions[0].imageUrls?.every((url) => url.endsWith("-b.webp"))).toBe(true);

    const completed = (await waitForAnalyticsEvent(page, "pack_completed")).props;
    expect(completed.status).toBe("ready");

    // Flight 3 — image-lite owns no images at all, so the bucket is emptied.
    await expandMoreOptions(page);
    await page.getByRole("switch", { name: "Text only" }).click();
    await page.getByRole("button", { name: "Replace edition" }).click();
    await expect(page.getByTestId("flight-ready")).toContainText("Ready offline", {
      timeout: 20_000,
    });
    await expect(page.getByTestId("flight-ready")).not.toContainText("missing");
    await expect
      .poll(async () => (await readCachePaths(page)).images.filter((path) => path.endsWith(".webp")))
      .toEqual([]);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("never caches a captive-portal catalog and fails cleanly", async ({ page }) => {
    const errors = watchForErrors(page);

    await page.route("**/data/index.json", (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: PORTAL_HTML })
    );

    await gotoApp(page);
    await expect(page.getByTestId("catalog-summary")).toContainText(
      "Catalog unavailable — reconnect to pack."
    );

    // A `SyntaxError` escaping here would surface as a page error / broken card.
    expect(errors.pageErrors).toEqual([]);

    const cached = await readCachePaths(page);
    expect(cached.catalog.some((path) => path.endsWith("/data/index.json"))).toBe(false);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("wraps an invalid topic payload in a clean PackError", async ({ page }) => {
    const errors = watchForErrors(page);

    await page.route("**/data/index.json", (route) => route.fulfill({ json: CATALOG_INDEX }));
    await page.route("**/data/topics/*.json", (route) =>
      route.fulfill({ status: 200, contentType: "text/html", body: PORTAL_HTML })
    );

    await gotoApp(page);
    await expect(page.getByTestId("catalog-summary")).toContainText("4 stories");

    await page.getByRole("button", { name: "Pack for flight" }).click();

    await expect(page.getByTestId("pack-status")).toContainText(
      "No topic data could be loaded. Try again on Wi-Fi.",
      { timeout: 20_000 }
    );
    await expect(page.getByTestId("flight-ready")).toHaveCount(0);

    const failed = await waitForAnalyticsEvent(page, "pack_failed");
    expect(failed.props).toMatchObject({ reason: "invalid" });

    // The portal's HTML was never written to the catalog bucket.
    const cached = await readCachePaths(page);
    expect(cached.catalog.filter((path) => path.endsWith(".json") && path.includes("/topics/"))).toEqual(
      []
    );

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("shows honest copy when nothing could be packed", async ({ page }) => {
    const errors = watchForErrors(page);

    await page.route("**/data/index.json", (route) => route.fulfill({ json: CATALOG_INDEX }));
    await page.route("**/data/topics/*.json", (route) => {
      const id = route.request().url().endsWith("/science.json") ? "science" : "tech";
      return route.fulfill({
        json: { generatedAt: GENERATED_AT, topic: { id, name: id }, articles: [] },
      });
    });

    await gotoApp(page);
    await expect(page.getByTestId("catalog-summary")).toContainText("4 stories");

    await page.getByRole("button", { name: "Pack for flight" }).click();

    const status = page.getByTestId("pack-status");
    await expect(status).toContainText("Nothing could be packed", { timeout: 20_000 });
    await expect(status).not.toContainText("Edition saved");
    await expect(page.getByTestId("flight-ready")).toHaveCount(0);

    const completed = await waitForAnalyticsEvent(page, "pack_completed");
    expect(completed.props).toMatchObject({ status: "failed", articleCount: 0 });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("flushes once under concurrent triggers and prunes old synced rows", async ({ page }) => {
    const errors = watchForErrors(page);
    const posts: { body: { events: Record<string, unknown>[] }; at: number }[] = [];

    await page.route("**/__analytics", async (route) => {
      const body = route.request().postDataJSON() as { events: Record<string, unknown>[] };
      posts.push({ body, at: Date.now() });
      // A slow collector is exactly what makes the in-flight lock matter.
      await new Promise((resolve) => setTimeout(resolve, 250));
      await route.fulfill({ status: 204, body: "" });
    });

    await gotoApp(page);
    await expect
      .poll(async () => (await readTable(page, "analyticsQueue")) !== null, {
        message: "Dexie should exist before seeding analytics rows",
      })
      .toBe(true);

    // Configured at runtime: the boot flush (no endpoint) stays a no-op.
    await page.evaluate(() => {
      (window as unknown as Record<string, unknown>).__PREFLIGHT_ANALYTICS_URL__ =
        "./__analytics";
    });

    const now = Date.now();
    await seedAnalyticsRows(page, [
      {
        name: "seeded_pending",
        viewport: "mobile",
        isOffline: false,
        props: { count: 1 },
        createdAt: now,
        synced: 0,
      },
      {
        name: "old_synced",
        viewport: "mobile",
        isOffline: false,
        props: {},
        createdAt: now - 60 * DAY_MS,
        synced: 1,
      },
      {
        name: "recent_synced",
        viewport: "mobile",
        isOffline: false,
        props: {},
        createdAt: now - DAY_MS,
        synced: 1,
      },
    ]);

    // Two triggers in the same tick: without the lock both would POST the same
    // still-unsynced batch.
    await page.evaluate(() => {
      window.dispatchEvent(new Event("online"));
      window.dispatchEvent(new Event("online"));
    });

    await expect
      .poll(() => posts.filter((post) => JSON.stringify(post.body).includes("seeded_pending")).length, {
        message: "the seeded pending event should be flushed exactly once",
      })
      .toBe(1);

    const payload = posts.find((post) => JSON.stringify(post.body).includes("seeded_pending"));
    expect(payload?.body.events.every((event) => !("id" in event))).toBe(true);

    // Pruned: 30-day retention keeps local stats useful but bounded.
    await expect
      .poll(async () => {
        const rows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
        return rows.find((row) => row.name === "seeded_pending")?.synced;
      })
      .toBe(1);

    await expect
      .poll(async () => {
        const rows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
        return {
          oldSynced: rows.some((row) => row.name === "old_synced"),
          recentSynced: rows.some((row) => row.name === "recent_synced"),
        };
      })
      .toEqual({ oldSynced: false, recentSynced: true });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("keeps the app usable when IndexedDB is blocked", async ({ page }) => {
    const errors = watchForErrors(page);

    // Safari private mode / a storage lockdown: every open() throws.
    await page.addInitScript(() => {
      const blocked = () => {
        throw new DOMException("IndexedDB is blocked", "SecurityError");
      };

      Object.defineProperty(IDBFactory.prototype, "open", {
        value: blocked,
        configurable: true,
        writable: true,
      });
    });

    await page.route("**/data/index.json", (route) => route.fulfill({ json: CATALOG_INDEX }));

    await gotoApp(page);

    // The boarding card still renders on documented defaults.
    await expect(page.getByTestId("catalog-summary")).toContainText("4 stories");
    await expect(page.getByTestId("topic-pill-tech")).toHaveAttribute("aria-pressed", "true");
    // T17b: the length lives in the `1h | 3h | 6h+` segment only.
    await expect(page.getByTestId("flight-length-60")).toHaveAttribute("aria-pressed", "true");
    // T18c-b: the meter lives in the ⚙ sheet's Storage section.
    await openSettingsSheet(page);
    await expect(page.getByTestId("storage-meter")).toContainText("of 45 MB");
    await closeSettingsSheet(page);

    // Preferences are unreadable, yet a choice still applies to this session.
    await page.getByTestId("flight-length-180").click();
    await expect(page.getByTestId("flight-length-180")).toHaveAttribute("aria-pressed", "true");

    await expectNoHorizontalOverflow(page);
    // Dexie logs its own storage errors; the app itself must not throw.
    expectNoErrors(errors, { allowConsole: [/IndexedDB/i, /Dexie/i, /SecurityError/i] });
  });
});

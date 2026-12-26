import { expect, type Page } from "@playwright/test";

/**
 * Shared E2E helpers.
 *
 * Every Preflight spec must run on BOTH the `mobile` (390x844) and `desktop`
 * (1280x800) Playwright projects, so anything viewport-agnostic belongs here
 * instead of being copy-pasted per spec.
 */

export type ShellErrors = {
  consoleErrors: string[];
  pageErrors: string[];
};

/** Start capturing console + uncaught errors. Attach BEFORE the first navigation. */
export function watchForErrors(page: Page): ShellErrors {
  const captured: ShellErrors = { consoleErrors: [], pageErrors: [] };

  page.on("console", (message) => {
    if (message.type() === "error") captured.consoleErrors.push(message.text());
  });

  page.on("pageerror", (error) => {
    captured.pageErrors.push(error.message);
  });

  return captured;
}

/**
 * Navigate to the app root.
 *
 * `baseURL` already includes the GitHub Pages sub-path (e.g. `/preflight/`), so
 * the relative `"./"` is required — an absolute `"/"` would silently drop the
 * base path and 404.
 */
export async function gotoApp(page: Page): Promise<void> {
  await page.goto("./", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
}

/**
 * Assert the page did not throw: no uncaught exceptions and no console errors.
 *
 * `allowConsole` exists only for specs that inject a failure on purpose (for
 * example a 500 image response proving per-image fault isolation). Never use it
 * to paper over an error the app itself produced.
 */
export function expectNoErrors(
  errors: ShellErrors,
  options: { allowConsole?: RegExp[] } = {}
): void {
  const allowed = options.allowConsole ?? [];
  const unexpected = errors.consoleErrors.filter(
    (message) => !allowed.some((pattern) => pattern.test(message))
  );

  expect(errors.pageErrors, "uncaught page errors").toEqual([]);
  expect(unexpected, "console errors").toEqual([]);
}

/**
 * Assert the document is not wider than the viewport.
 *
 * Preflight is mobile-first and must never require horizontal panning. The
 * topic-chapter rail scrolls internally via `overflow-x-auto`, which must not
 * widen the document itself.
 */
export async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => ({
    viewport: window.innerWidth,
    widest: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
  }));

  expect(
    metrics.widest - metrics.viewport,
    `horizontal overflow: content is ${metrics.widest}px wide inside a ${metrics.viewport}px viewport`
  ).toBeLessThanOrEqual(1);
}

/**
 * The bottom tab bar.
 *
 * Always click tabs through this: view content can contain the same words
 * (the Edition cover has a "Search downloaded stories" control), so an unscoped
 * `getByRole("button", { name: "Read" })` is ambiguous.
 */
export function primaryNav(page: Page) {
  return page.getByRole("navigation", { name: "Primary" });
}

/** The three primary tabs, keyed by the label rendered in the bottom bar. */
export const TABS = [
  { label: "Preflight", heading: "Good stories, ready when the signal isn’t." },
  { label: "Read", heading: "Your magazine lands here." },
  { label: "Saved", heading: "Keep what stays with you." },
] as const;

/** Reading themes, keyed by the accessible name of the switcher button. */
export const THEMES = [
  { label: "Light", id: "light" },
  { label: "Sepia", id: "sepia" },
  { label: "Dark", id: "oled" },
] as const;

/* -------------------------------------------------------------------------- */
/*  Cache Storage helpers (T2c / T3c)                                          */
/* -------------------------------------------------------------------------- */

/** Cache Storage buckets the packer owns (must match `src/lib/flightPacker.ts`). */
export const IMAGE_CACHE = "preflight-images-v1";
export const CATALOG_CACHE = "preflight-catalog-v1";

/** Paths of every entry in the packer's two Cache Storage buckets. */
export async function readCachePaths(
  page: Page
): Promise<{ images: string[]; catalog: string[] }> {
  return page.evaluate(async ({ imageCache, catalogCache }) => {
    const toPath = (request: Request) => new URL(request.url).pathname;
    const images = await caches.open(imageCache);
    const catalog = await caches.open(catalogCache);

    return {
      images: (await images.keys()).map(toPath),
      catalog: (await catalog.keys()).map(toPath),
    };
  }, { imageCache: IMAGE_CACHE, catalogCache: CATALOG_CACHE });
}

/* -------------------------------------------------------------------------- */
/*  IndexedDB helpers (T2b)                                                    */
/* -------------------------------------------------------------------------- */

/** Must match `DB_NAME` in `src/db/preflightDb.ts`. */
export const DB_NAME = "preflight-db";

/** Every table the Dexie schema must create on first open. */
export const DB_TABLES = [
  "preferences",
  "editions",
  "articles",
  "articleContent",
  "highlights",
  "queuedLinks",
  "analyticsQueue",
  "puzzles",
] as const;

export type AnalyticsEventRow = {
  id?: number;
  name: string;
  viewport: string;
  isOffline: boolean;
  props: Record<string, string | number | boolean | null>;
  createdAt: number;
  synced: 0 | 1;
};

/**
 * Read every row of one Dexie table straight from IndexedDB.
 *
 * Returns `null` when the database has not been created yet — deliberately NOT
 * opening it, because a raw `indexedDB.open(name)` on a missing database would
 * create an empty v1 database and poison Dexie's later upgrade.
 */
export async function readTable<T>(page: Page, store: string): Promise<T[] | null> {
  return page.evaluate(
    async ({ dbName, storeName }) => {
      const existing = await indexedDB.databases?.();
      if (!existing?.some((entry) => entry.name === dbName)) return null;

      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(dbName);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });

      try {
        if (!db.objectStoreNames.contains(storeName)) return [];
        return await new Promise<unknown[]>((resolve, reject) => {
          const request = db.transaction(storeName, "readonly").objectStore(storeName).getAll();
          request.onsuccess = () => resolve(request.result as unknown[]);
          request.onerror = () => reject(request.error);
        });
      } finally {
        db.close();
      }
    },
    { dbName: DB_NAME, storeName: store }
  ) as Promise<T[] | null>;
}

/** Where content stops being visible: the tab bar on a phone, the window's edge on a desktop. */
export async function contentFloor(page: Page): Promise<number> {
  const box = await page.getByRole("navigation", { name: "Primary" }).boundingBox();
  const height = await page.evaluate(() => window.innerHeight);
  return box && box.y > height / 2 ? box.y : height;
}

/**
 * Write one `preferences` row straight into Dexie (the key-value store the app
 * reads), so a spec can prove a calibrated pace without waiting for a story.
 */
export async function seedPreference(
  page: Page,
  key: string,
  value: unknown
): Promise<void> {
  await page.evaluate(
    async ({ dbName, rowKey, rowValue }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(dbName);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });

      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction("preferences", "readwrite");
          tx.objectStore("preferences").put({
            key: rowKey,
            value: rowValue,
            updatedAt: Date.now(),
          });
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        });
      } finally {
        db.close();
      }
    },
    { dbName: DB_NAME, rowKey: key, rowValue: value }
  );
}

/**
 * Write rows straight into one Dexie store.
 *
 * Some specs need history the UI cannot produce quickly (weeks of reading, a
 * calibrated pace). Seeding the store is honest: it is exactly the shape the app
 * itself writes, and the assertions then prove the real read path.
 */
export async function seedTable(
  page: Page,
  store: string,
  rows: Record<string, unknown>[]
): Promise<void> {
  await page.evaluate(
    async ({ dbName, storeName, seedRows }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(dbName);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });

      try {
        await new Promise<void>((resolve, reject) => {
          const transaction = db.transaction(storeName, "readwrite");
          const objectStore = transaction.objectStore(storeName);
          for (const row of seedRows) objectStore.put(row);
          transaction.oncomplete = () => resolve();
          transaction.onerror = () => reject(transaction.error);
          transaction.onabort = () => reject(transaction.error);
        });
      } finally {
        db.close();
      }
    },
    { dbName: DB_NAME, storeName: store, seedRows: rows }
  );
}

/** List the object stores of the Preflight database, or `null` if it is missing. */
export async function readStoreNames(page: Page): Promise<string[] | null> {
  return page.evaluate(async (dbName) => {
    const existing = await indexedDB.databases?.();
    if (!existing?.some((entry) => entry.name === dbName)) return null;

    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(dbName);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });

    try {
      return [...db.objectStoreNames];
    } finally {
      db.close();
    }
  }, DB_NAME);
}

/* -------------------------------------------------------------------------- */
/*  Install-prompt helper (Issue)                                              */
/* -------------------------------------------------------------------------- */

export type InstallPromptHarness = {
  /** Dispatch a `beforeinstallprompt` shaped like the browser's own. */
  fireInstallPrompt: () => Promise<void>;
  /** How many times the app replayed the deferred prompt. */
  installCalls: () => Promise<number>;
};

/**
 * A synthetic `beforeinstallprompt` stand-in.
 *
 * Playwright's Chromium never fires the real event (the test server is not a
 * qualifying installable origin), so a spec dispatches the same shape the
 * browser does and records how often the app replays it. Accepting also fires
 * `appinstalled`, exactly like a real install.
 */
export async function armInstallPrompt(page: Page): Promise<InstallPromptHarness> {
  await page.addInitScript(() => {
    const scope = window as unknown as {
      __firePreflightInstall?: () => void;
      __preflightInstallCalls?: number;
    };
    scope.__preflightInstallCalls = 0;
    scope.__firePreflightInstall = () => {
      const event = new Event("beforeinstallprompt");
      Object.assign(event, {
        prompt: async () => {
          scope.__preflightInstallCalls = (scope.__preflightInstallCalls ?? 0) + 1;
          window.dispatchEvent(new Event("appinstalled"));
        },
        userChoice: Promise.resolve({ outcome: "accepted", platform: "web" }),
      });
      window.dispatchEvent(event);
    };
  });

  return {
    fireInstallPrompt: async () => {
      await page.evaluate(() =>
        (window as unknown as { __firePreflightInstall?: () => void }).__firePreflightInstall?.()
      );
    },
    installCalls: () =>
      page.evaluate(
        () => (window as unknown as { __preflightInstallCalls?: number }).__preflightInstallCalls ?? 0
      ),
  };
}

/** Poll until an event with `name` is queued, then return the newest one. */export async function waitForAnalyticsEvent(
  page: Page,
  name: string
): Promise<AnalyticsEventRow> {
  let match: AnalyticsEventRow | undefined;

  await expect
    .poll(
      async () => {
        const rows = (await readTable<AnalyticsEventRow>(page, "analyticsQueue")) ?? [];
        match = rows.filter((row) => row.name === name).at(-1);
        return Boolean(match);
      },
      { message: `the "${name}" analytics event should be queued in IndexedDB` }
    )
    .toBe(true);

  if (!match) throw new Error(`analytics event "${name}" never reached IndexedDB`);
  return match;
}


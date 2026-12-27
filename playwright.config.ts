import { defineConfig, devices } from "@playwright/test";

/**
 * Dual-viewport regression gate.
 *
 * Preflight is a mobile-first product, so every feature must be proven at BOTH a
 * phone viewport (390x844) and a laptop viewport (1280x800). The suite always
 * runs against the *production* build served by `vite preview`, never the dev
 * server — that keeps the PWA/service-worker and hashed asset paths in the test
 * loop, which is exactly what ships to GitHub Pages.
 */

/** GitHub Pages serves from a sub-path; mirror the app's own base resolution. */
const BASE = process.env.VITE_BASE || "/preflight/";
const PORT = Number(process.env.PREFLIGHT_E2E_PORT || 4173);

const baseURL = `http://127.0.0.1:${PORT}${BASE}`;

/**
 * Viewport-independent, pure-Node specs.
 *
 * These files assert on build scripts, feed adapters and pure engine helpers —
 * they never request Playwright's `page`/`context` fixture, so a phone run and a
 * laptop run would execute the exact same code twice. They get their own `unit`
 * project (one pass) and are excluded from `mobile`/`desktop` so no coverage is
 * lost, only the duplicate work. Add a file here **only** when it has zero
 * `page` fixture usage — anything touching IndexedDB, Chromium or a viewport
 * stays in the dual-viewport browser projects.
 */
const UNIT_SPEC_FILES = [
  "analytics-worker.spec.ts",
  "content-filters.spec.ts",
  "cover-photo.spec.ts",
  "custom-feed-fetcher.spec.ts",
  "custom-feed-formats.spec.ts",
  "custom-feeds.spec.ts",
  "my-feeds-plan.spec.ts",
  "discover.spec.ts",
  "e2e-projects.spec.ts",
  "feed-adapters.spec.ts",
  "feed-concurrency.spec.ts",
  "feed-stats.spec.ts",
  "freshness.spec.ts",
  "image-budget.spec.ts",
  "image-retry.spec.ts",
  "pack-abort.spec.ts",
  "picture-lists.spec.ts",
  "promo-filter.spec.ts",
  "region.spec.ts",
  "session-exited.spec.ts",
  "share.spec.ts",
  "static-pages.spec.ts",
  "story-pages.spec.ts",
  "story-skips.spec.ts",
  "story-links.spec.ts",
  "support-url.spec.ts",
  "t21-flight-buffer.spec.ts",
  "triage.spec.ts",
  "try-story.spec.ts",
];

/** `testMatch` for `unit`, and the matching `testIgnore` for both browser projects. */
const UNIT_SPEC_GLOBS = UNIT_SPEC_FILES.map((file) => `**/${file}`);

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // `ubuntu-latest` runners have 4 vCPUs, so let CI use all of them. Local runs
  // keep Playwright's own default (half the cores) so a dev laptop stays usable.
  workers: process.env.CI ? 4 : undefined,
  timeout: 30_000,
  expect: { timeout: 7_000 },
  reporter: process.env.CI
    ? [["github"], ["html", { open: "never" }], ["list"]]
    : [["list"], ["html", { open: "never" }]],

  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    // Offline-first is the whole point: let the app shell precache normally.
    serviceWorkers: "allow",
  },

  projects: [
    {
      // Pure Node logic: runs once, in parallel, with no browser project.
      name: "unit",
      testMatch: UNIT_SPEC_GLOBS,
    },
    {
      name: "mobile",
      testIgnore: UNIT_SPEC_GLOBS,
      use: {
        ...devices["Pixel 7"],
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
      },
    },
    {
      name: "desktop",
      testIgnore: UNIT_SPEC_GLOBS,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 1,
        isMobile: false,
        hasTouch: false,
      },
    },
  ],

  webServer: {
    // Rebuild so the gate always tests the current source tree, then serve it.
    // `--host 127.0.0.1` is required: Vite's default `localhost` can bind IPv6
    // only, while Playwright health-checks the IPv4 loopback address.
    // `seed-e2e-catalog` guarantees `data/index.json` exists in `dist/` so the
    // boarding card never 404s in CI, where `public/data/` was never generated.
    command: `node scripts/seed-e2e-catalog.mjs && npm run build && npm run preview -- --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: baseURL,
    timeout: 180_000,
    reuseExistingServer: !process.env.CI,
    stdout: "ignore",
    stderr: "pipe",
    env: { VITE_BASE: BASE },
  },
});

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

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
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
      name: "mobile",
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

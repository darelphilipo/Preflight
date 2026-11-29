# Preflight — Living Engineering Context

> **Self-Improving Memory:** Every OpenCode run must read this file at start and update it before finishing. Keep entries concise, factual, and pruned of obsolete details.

## 1. Current App State (Updated: 2026-11-29, after T2c)
- **Live URL:** `https://darelphilipo.github.io/Preflight/`
- **Completed Milestones:** `T0` (Repo Bootstrap & CI), `T1` (Mobile-First Vite PWA Shell, commit `c9ca2f5`), `T2a` (Dual-Viewport Playwright Regression Harness), `T2b` (Dexie DB + Anonymous Offline Analytics), `T2c` (Per-Topic Flight Packer & Offline Verifier).
- **Feed Pipeline Status (v2 Ephemeral Pages-Only):** `deploy-pages.yml` runs `npm run sync:feeds` every 6 hours and on every push to `main`, generating `public/data/index.json`, `public/data/topics/<id>.json`, and `public/data/images/*.webp` directly into the GitHub Pages build (`dist/data/`) without committing images into `.git` history (`public/data/` is gitignored).
- **Existing Source Files (`src/`):**
  - `src/App.tsx`, `src/main.tsx`, `src/index.css` (Light / Sepia / OLED CSS theme tokens), `src/vite-env.d.ts` (types `VITE_ANALYTICS_URL`)
  - `src/components/PreflightSetup.tsx` (functional boarding card: catalog summary, live pack status, pack button — T3 replaces this with the full 3-tap UX)
  - `src/components/EditionHome.tsx` (T1 placeholder)
  - `src/components/SavedLibrary.tsx` (T1 placeholder — reuse this name for T6)
  - `src/components/ThemeSwitcher.tsx` (emits `theme_changed`)
  - `src/db/preflightDb.ts` — Dexie `preflight-db`: 6 tables, typed rows, `getPreference` / `setPreference` / `getPreferences` + `DEFAULT_PREFERENCES`
  - `src/lib/analytics.ts` — `trackEvent`, `flushAnalytics`, `getLocalStats`, `setAnalyticsOptOut`, `viewportClass`, `sanitizeAnalyticsProps`
  - `src/lib/flightPacker.ts` — `fetchCatalogIndex`, `planPack`, `packEdition`, `getActiveEdition`, `PackError`, `IMAGE_CACHE_NAME`, `CATALOG_CACHE_NAME`, `MAX_PACK_BYTES`, `WORDS_PER_FLIGHT_HOUR`, catalog types
  - `src/lib/theme.ts`, `src/lib/useTheme.ts`
  - `src/lib/useOnlineStatus.ts` (extend this for T3's "Simulate Offline" toggle)
- **Test Harness (T2a/T2c):**
  - `playwright.config.ts` — projects `mobile` (390x844, Pixel 7 UA, touch) + `desktop` (1280x800); `webServer` seeds `public/data/index.json` (`scripts/seed-e2e-catalog.mjs`), then runs `npm run build && vite preview --host 127.0.0.1 --port 4173`.
  - `e2e/support/harness.ts` — `watchForErrors`, `gotoApp`, `expectNoErrors(errors, { allowConsole })`, `expectNoHorizontalOverflow`, `TABS`, `THEMES`, plus the IndexedDB readers `readTable`, `readStoreNames`, `waitForAnalyticsEvent`, `DB_NAME`, `DB_TABLES`. **Reuse these in every new spec.**
  - `e2e/regression.spec.ts` — 7 tests × 2 projects (shell, themes, nav, overflow, Dexie schema, offline queueing).
  - `e2e/flight-packer.spec.ts` — 2 tests × 2 projects (selected-topic packing → Dexie + Cache Storage + analytics; per-image fault isolation → `partial`). Runs with `test.use({ serviceWorkers: "block" })`.
  - `tsconfig.e2e.json` — typechecks `e2e/**` + `playwright.config.ts` (kept OUT of `tsc -b` so `npm run build` stays app-only).
  - Scripts: `test:e2e` (= typecheck + run all), `test:e2e:mobile`, `test:e2e:desktop`, `typecheck:e2e`.
- **Not Yet Created:** `src/components/ArticleReader.tsx`, `src/components/PhotoGallery.tsx`, `src/components/PuzzleSection.tsx`.

## 2. Architecture & Key Decisions Log (ADRs)
- **ADR-001 (Ephemeral Zero-Bloat Static RSS):** Build `public/data/` on the fly inside `deploy-pages.yml` (every 6h + on push) so images never bloat `.git` history while still serving same-origin from GitHub Pages with zero CORS issues.
- **ADR-002 (Per-Topic JSON Split):** Serve tiny `public/data/index.json` + per-topic `public/data/topics/<id>.json` so mobile users on slow airport Wi-Fi only download the topics they actually pick.
- **ADR-003 (iOS Safari 45 MB Budget):** Cap flight packs at 45 MB and call `navigator.storage.persist()` to stay safely below iOS Safari's ~50 MB Cache API limit.
- **ADR-004 (2-Mode Distraction-Free Mobile UI):** Keep the UX ruthlessly focused on Mode 1 (Boarding Card: 3 taps to pack) and Mode 2 (In-Flight Magazine + zero-chrome Reader with auto-hiding 4-icon bottom bar).
- **ADR-005 (Offline-First Anonymous Analytics):** Queue zero-PII events in Dexie (`analyticsQueue`) for local Reading Stats and optional cookieless flush when online (`VITE_ANALYTICS_URL`).
- **ADR-006 (Dual-Viewport E2E Gate):** Every feature PR/run must pass Playwright regression tests at both `390x844` (mobile) and `1280x800` (desktop).
- **ADR-007 (Test the Production Build, Not the Dev Server):** Playwright runs against `vite preview` serving `dist/`, so the PWA/service worker, hashed asset paths, and GitHub Pages base path are all inside the test loop. The `webServer` command rebuilds first, so the gate can never test stale code. Specs are typechecked separately (`tsconfig.e2e.json`) and kept out of `tsc -b` so `npm run build` stays app-only.
- **ADR-008 (One Verified Edition, Explicitly Cached):** `packEdition()` replaces the previous edition in a single Dexie transaction, so repeated packs can never stack past the 45 MB ceiling. Article JSON is cached in `preflight-catalog-v1` and images in `preflight-images-v1` (the same names the Workbox runtime rules use), so "verified offline" means the bytes are already in Cache Storage — not merely that the network was up.
- **ADR-009 (E2E Seeds an Empty Catalog):** `public/data/` is generated and absent in the E2E job, so `scripts/seed-e2e-catalog.mjs` writes an empty-but-valid `public/data/index.json` before the Playwright build. Feature specs still mock their own `index.json`/topic payloads with `page.route`, so fixtures stay deterministic.

## 3. Data Contracts
### `public/data/index.json`
`{ version: 2, generatedAt, totalArticles, totalImagesBytes, topics: [{ id, name, articleCount, estimatedBytes, file: "./data/topics/<id>.json" }] }`

### `public/data/topics/<id>.json`
`{ generatedAt, topic: { id, name }, articles: [{ id, topicId, sourceId, sourceName, title, byline, publishedAt, url, excerpt, html, heroImage, imageUrls, wordCount, readMinutes, estimatedBytes }] }`

### Dexie.js Schema (`src/db/preflightDb.ts` — `preflight-db`, version 1)
IndexedDB keys may only be number / string / Date / ArrayBuffer / array, so booleans and objects are **stored but never indexed** (`synced` is `0 | 1` so it *can* be indexed).
- `preferences` → `key`; rows are `{ key, value, updatedAt }`; typed via `Preferences` (selectedTopics, flightMinutes `60|180|360`, theme `light|sepia|oled`, fontFamily `serif|sans`, fontSize `16..22`, imageMode `full|lite`, analyticsOptOut `boolean`) with `DEFAULT_PREFERENCES` + `getPreference` / `setPreference` / `getPreferences`.
- `editions` → `id, packedAt, flightMinutes, status` (+ `totalBytes, articleCount, verifiedImageCount`)
- `articles` → `id, editionId, topicId, packedAt` (+ `readMinutes, isRead, scrollProgress, isBookmarked, verifiedOffline, verifiedImageCount`)
- `highlights` → `++id, articleId, createdAt` (+ `text, note`)
- `queuedLinks` → `++id, fromArticleId, savedAt` (+ `url, title`)
- `analyticsQueue` → `++id, name, viewport, createdAt, synced` (+ `isOffline`, `props`)

### `src/lib/analytics.ts` contract
`trackEvent(name, props?) → Promise<boolean>` queues `{ name, viewport: mobile|tablet|desktop, isOffline, props, createdAt, synced: 0 }` in `analyticsQueue`; returns `false` when opted out or on any failure (never throws). `flushAnalytics()` POSTs one batch of ≤50 unsent rows to `VITE_ANALYTICS_URL` only when online + configured + not opted out (local row ids are stripped from the payload); it is a no-op in the default build, which has no collector URL. `getLocalStats()` derives on-device stats (totals, active days, offline count, per-event counts). `setAnalyticsOptOut(boolean)` writes the `analyticsOptOut` preference and is honoured by both queueing and flushing. Props are sanitised to primitives ≤120 chars. Events shipped so far: `app_opened` (`{ theme, standalone }`), `theme_changed` (`{ theme, previousTheme }`), `pack_started` (`{ topics, topicIds, flightMinutes, imageMode }`), `pack_completed` (`{ status, articleCount, verifiedImageCount, totalImages, totalBytes, wordCount, flightMinutes, imageMode, durationMs }`), `pack_failed` (`{ reason: network|http|empty|unknown }`).

### `src/lib/flightPacker.ts` contract
`packEdition({ topicIds?, flightMinutes?, imageMode?, onProgress?, maxBytes? })` reads `./data/index.json`, fetches only the chosen `topics/<id>.json` payloads (`Promise.allSettled`, so one dead topic cannot sink the pack), sizes the edition with `planPack` (round-robin newest-first across topics to `flightMinutes/60 × 11,000` words), caches each referenced image in `preflight-images-v1` (per-image try/catch + 45 MB budget), caches catalog JSON in `preflight-catalog-v1`, calls `navigator.storage.persist()`, then replaces the previous edition in one Dexie transaction (`editions` + `articles`, `verifiedOffline: true`, per-article `verifiedImageCount`). Returns `{ editionId, status, articleCount, wordCount, totalBytes, verifiedImageCount, totalImages, topics, persisted, durationMs }`. `status` is `ready` (all images verified), `partial` (some image failed but every article is readable) or `failed` (nothing selected/loaded — then it throws `PackError`). `getActiveEdition()` returns the current edition + article rows for T4.

## 4. Incremental Feature Builds
- **T2c:** `src/lib/flightPacker.ts` + `e2e/flight-packer.spec.ts` + `scripts/seed-e2e-catalog.mjs`. `PreflightSetup.tsx` gained a minimal boarding card (catalog summary, live pack status, one **Pack for flight** button) purely to make packing reachable and testable; T3 replaces that UI with the real 3-tap flow but must keep calling `packEdition()`. `vite.config.ts` runtime caching now matches `/data/index.json` + `/data/topics/*.json` (the old `/data/catalog.json` pattern was dead).
- **T2b:** `src/db/preflightDb.ts` (Dexie `preflight-db` v1, 6 tables, typed rows, preference helpers) + `src/lib/analytics.ts` (`trackEvent`, `flushAnalytics`, `getLocalStats`, `setAnalyticsOptOut`). `App.tsx` emits one `app_opened` per launch (ref-guarded against StrictMode's dev double-mount) and flushes on mount + on the `online` event; `ThemeSwitcher` emits `theme_changed` only on a real change. E2E proves the schema, on-device queueing, offline queueing, and reload durability on both viewports.
- **T1 (`c9ca2f5`):** Vite + React 19 + Tailwind v4 + `vite-plugin-pwa` shell, Light/Sepia/OLED themes, icon generator (`npm run icons`), and mobile shell views.

## 5. Known Roadblocks, Gotchas & Fixes
- **GitHub Pages Base Path:** Repo name is capitalized (`Preflight`), so `VITE_BASE` in CI resolves to `/Preflight/`. Always use relative paths (`./data/index.json`, `./data/topics/<id>.json`, `./data/images/...`).
- **E2E Fixture Data:** Since `public/data/` is gitignored, Playwright tests must either run `npm run sync:feeds` or mock `./data/index.json` and `./data/topics/*.json` deterministically via `page.route(...)` so CI E2E tests are fast and never flaky on third-party RSS downtime.
- **`vite preview` binds IPv6 only (E2E webServer hang):** Vite's default host `localhost` resolved to `::1` here, so Playwright's IPv4 health-check on `127.0.0.1` never connected and the run died with "Timed out waiting 180000ms from config.webServer". Fix: always pass `--host 127.0.0.1` to `vite preview` (already in `playwright.config.ts`). Symptom to recognise: `curl 127.0.0.1:4173` → `000` while `curl localhost:4173` → `200`.
- **Playwright `baseURL` + sub-path:** `baseURL` ends in `/preflight/`, so `page.goto("/")` resolves to the *origin root* and 404s. Use the relative `page.goto("./")` — wrapped in `gotoApp()` from `e2e/support/harness.ts`, so specs never get this wrong.
- **Horizontal-overflow checks need non-zero-height offenders:** Chromium excludes a zero-height, over-wide element from the scrollable overflow area, so `documentElement.scrollWidth` stays at the viewport width. When validating the overflow gate, inject `{ width: 2400, height: 40 }` — a bare `{ width: 2400 }` silently passes and makes the gate look broken.
- **CI installs Chromium only:** both Playwright projects are Chromium-based (`Pixel 7` + `Desktop Chrome`). Adding a WebKit/Firefox project would require updating the `npx playwright install` step, which lives in `.github/workflows/` and must NOT be edited by the agent.
- **Never raw-open a missing IndexedDB from a spec:** `indexedDB.open("preflight-db")` on a fresh browser *creates* an empty v1 database, which then makes Dexie's version-1 upgrade fail with a missing-store error. `readTable` / `readStoreNames` in `e2e/support/harness.ts` first check `indexedDB.databases()` and return `null` when the DB is absent; poll with `waitForAnalyticsEvent` instead of asserting immediately after load.
- **IndexedDB cannot index booleans or objects:** an index on `isOffline` / `isRead` / `props` silently drops the record from that index. Store them, don't index them; use `0 | 1` when a flag must be queryable (`synced`).
- **React StrictMode double-mounts effects in dev:** analytics boot uses a `useRef` guard so a launch is counted once. Production builds (`vite preview`, GitHub Pages) do not double-invoke, but specs should still assert on the newest matching event, not on an exact row count.
- **Missing `public/data/` 404s the boarding card:** the E2E job never runs `sync:feeds`, so `data/index.json` used to 404 and Chromium logged it as a console error, failing every regression test. Fix: `playwright.config.ts` runs `node scripts/seed-e2e-catalog.mjs` before the build (writes an empty valid catalog only when none exists). Any future spec that wants a real catalog must mock `**/data/index.json` itself.
- **Chromium logs every non-2xx fetch as a console error:** a deliberately broken image (500) or aborted route (`net::ERR_FAILED`) shows up as a console error even when the app handles it correctly. `expectNoErrors(errors, { allowConsole: [/status of 500/] })` exists for exactly these injected-failure specs — never widen it for errors the app produced.
- **`page.route` cannot intercept service-worker requests:** the SW's CacheFirst/NetworkFirst rules bypass Playwright routing, so mocked images would hit the real server. `e2e/flight-packer.spec.ts` sets `test.use({ serviceWorkers: "block" })`; Cache Storage still works from the page context. Regression specs keep the SW enabled and rely on the seeded catalog file instead.

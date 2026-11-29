# Preflight — Living Engineering Context

> **Self-Improving Memory:** Every OpenCode run must read this file at start and update it before finishing. Keep entries concise, factual, and pruned of obsolete details.

## 1. Current App State (Updated: 2026-11-29)
- **Live URL:** `https://darelphilipo.github.io/Preflight/`
- **Completed Milestones:** `T0` (Repo Bootstrap & CI), `T1` (Mobile-First Vite PWA Shell, commit `c9ca2f5`).
- **Feed Pipeline Status:** `sync-feeds.yml` is live and has populated `public/data/catalog.json` and compressed `.webp` images in `public/data/images/`.
- **Existing Source Files (`src/`):**
  - `src/App.tsx`, `src/main.tsx`, `src/index.css` (Light / Sepia / OLED CSS theme tokens), `src/vite-env.d.ts`
  - `src/components/PreflightSetup.tsx` (T1 placeholder)
  - `src/components/EditionHome.tsx` (T1 placeholder)
  - `src/components/SavedLibrary.tsx` (T1 placeholder — reuse this name for T6, do not create `SavedView.tsx`)
  - `src/components/ThemeSwitcher.tsx`
  - `src/lib/theme.ts`
  - `src/lib/useOnlineStatus.ts` (extend this for T3's "Simulate Offline" toggle)
- **Not Yet Created:** `playwright.config.ts`, `e2e/`, `src/db/preflightDb.ts`, `src/lib/analytics.ts`, `src/lib/flightPacker.ts`, `src/components/ArticleReader.tsx`.

## 2. Architecture & Key Decisions Log (ADRs)
- **ADR-001 (Zero-Backend Static RSS):** Fetch/extract/compress RSS feeds in GitHub Actions (`scripts/build-feeds.mjs`) into `public/data/catalog.json` + `public/data/images/*.webp` so the browser never hits third-party CORS walls.
- **ADR-002 (iOS Safari 45 MB Budget):** Cap flight packs at 45 MB and call `navigator.storage.persist()` to stay safely below iOS Safari's ~50 MB Cache API limit.
- **ADR-003 (Shell-Only Precache):** `vite.config.ts` precaches app shell only; `public/data/**` is excluded from precache and runtime-cached in `preflight-images-v1` (CacheFirst, 300 entries, 90 days) and `preflight-catalog-v1`.
- **ADR-004 (Offline-First Anonymous Analytics):** Queue zero-PII events in Dexie (`analyticsQueue`) for local Reading Stats and optional cookieless flush when online (`VITE_ANALYTICS_URL`).
- **ADR-005 (Dual-Viewport E2E Gate):** Every feature PR/run must pass Playwright regression tests at both `390x844` (mobile) and `1280x800` (desktop).

## 3. Data Contracts
### `public/data/catalog.json`
`{ generatedAt, totalImagesBytes, topics: [{ id, name, articleCount }], articles: [{ id, topicId, sourceId, sourceName, title, byline, publishedAt, url, excerpt, html, heroImage, imageUrls, wordCount, readMinutes, estimatedBytes }] }`

### Dexie.js Schema (`src/db/preflightDb.ts` — `preflight-db`)
- `preferences`: `key` (selectedTopics, flightMinutes `60|180|360`, theme `light|sepia|oled`, fontFamily `serif|sans`, fontSize `16..22`, imageMode `full|lite`, analyticsOptOut `boolean`)
- `editions`: `id, packedAt, flightMinutes, totalBytes, articleCount, verifiedImageCount, status`
- `articles`: `id, editionId, topicId, readMinutes, isRead, scrollProgress, isBookmarked, verifiedOffline, verifiedImageCount, packedAt`
- `highlights`: `++id, articleId, text, note, createdAt`
- `queuedLinks`: `++id, url, title, fromArticleId, savedAt` (populated when tapping external links offline)
- `analyticsQueue`: `++id, name, viewport, isOffline, props, createdAt, synced`

## 4. Incremental Feature Builds
- **T1 (`c9ca2f5`):** Vite + React 19 + Tailwind v4 + `vite-plugin-pwa` shell, Light/Sepia/OLED themes, icon generator (`npm run icons`), and bottom-tab mobile navigation.

## 5. Known Roadblocks, Gotchas & Fixes
- **GitHub Pages Base Path:** Repo name is capitalized (`Preflight`), so `VITE_BASE` in CI resolves to `/Preflight/`. Always use relative paths (`./data/catalog.json`, `./data/images/...`) or `import.meta.env.BASE_URL` for asset fetches.
- **Lockfile / npm cache:** `package-lock.json` is now committed; keep CI fast and deterministic.
- **OpenCode CLI:** Always install `@opencode/cli@latest` (never legacy `opencode-ai` v1).

## 6. Next-Run Optimization Notes
- Watch `RUN_LOG.md` durations: if any task exceeds 12 minutes, split upcoming tasks into smaller sub-tasks (`a`/`b`) in `TASKS.md`.

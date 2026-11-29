# Preflight — Living Engineering Context

> **Self-Improving Memory:** Every OpenCode run must read this file at start and update it before finishing. Keep entries concise, factual, and pruned of obsolete details.

## 1. Current App State (Updated: 2026-11-29)
- **Live URL:** `https://darelphilipo.github.io/Preflight/`
- **Completed Milestones:** `T0` (Repo Bootstrap & CI), `T1` (Mobile-First Vite PWA Shell, commit `c9ca2f5`).
- **Feed Pipeline Status (v2 Ephemeral Pages-Only):** `deploy-pages.yml` runs `npm run sync:feeds` every 6 hours and on every push to `main`, generating `public/data/index.json`, `public/data/topics/<id>.json`, and `public/data/images/*.webp` directly into the GitHub Pages build (`dist/data/`) without committing images into `.git` history (`public/data/` is gitignored).
- **Existing Source Files (`src/`):**
  - `src/App.tsx`, `src/main.tsx`, `src/index.css` (Light / Sepia / OLED CSS theme tokens), `src/vite-env.d.ts`
  - `src/components/PreflightSetup.tsx` (T1 placeholder)
  - `src/components/EditionHome.tsx` (T1 placeholder)
  - `src/components/SavedLibrary.tsx` (T1 placeholder — reuse this name for T6)
  - `src/components/ThemeSwitcher.tsx`
  - `src/lib/theme.ts`
  - `src/lib/useOnlineStatus.ts` (extend this for T3's "Simulate Offline" toggle)
- **Not Yet Created:** `playwright.config.ts`, `e2e/`, `src/db/preflightDb.ts`, `src/lib/analytics.ts`, `src/lib/flightPacker.ts`, `src/components/ArticleReader.tsx`.

## 2. Architecture & Key Decisions Log (ADRs)
- **ADR-001 (Ephemeral Zero-Bloat Static RSS):** Build `public/data/` on the fly inside `deploy-pages.yml` (every 6h + on push) so images never bloat `.git` history while still serving same-origin from GitHub Pages with zero CORS issues.
- **ADR-002 (Per-Topic JSON Split):** Serve tiny `public/data/index.json` + per-topic `public/data/topics/<id>.json` so mobile users on slow airport Wi-Fi only download the topics they actually pick.
- **ADR-003 (iOS Safari 45 MB Budget):** Cap flight packs at 45 MB and call `navigator.storage.persist()` to stay safely below iOS Safari's ~50 MB Cache API limit.
- **ADR-004 (2-Mode Distraction-Free Mobile UI):** Keep the UX ruthlessly focused on Mode 1 (Boarding Card: 3 taps to pack) and Mode 2 (In-Flight Magazine + zero-chrome Reader with auto-hiding 4-icon bottom bar).
- **ADR-005 (Offline-First Anonymous Analytics):** Queue zero-PII events in Dexie (`analyticsQueue`) for local Reading Stats and optional cookieless flush when online (`VITE_ANALYTICS_URL`).
- **ADR-006 (Dual-Viewport E2E Gate):** Every feature PR/run must pass Playwright regression tests at both `390x844` (mobile) and `1280x800` (desktop).

## 3. Data Contracts
### `public/data/index.json`
`{ version: 2, generatedAt, totalArticles, totalImagesBytes, topics: [{ id, name, articleCount, estimatedBytes, file: "./data/topics/<id>.json" }] }`

### `public/data/topics/<id>.json`
`{ generatedAt, topic: { id, name }, articles: [{ id, topicId, sourceId, sourceName, title, byline, publishedAt, url, excerpt, html, heroImage, imageUrls, wordCount, readMinutes, estimatedBytes }] }`

### Dexie.js Schema (`src/db/preflightDb.ts` — `preflight-db`)
- `preferences`: `key` (selectedTopics, flightMinutes `60|180|360`, theme `light|sepia|oled`, fontFamily `serif|sans`, fontSize `16..22`, imageMode `full|lite`, analyticsOptOut `boolean`)
- `editions`: `id, packedAt, flightMinutes, totalBytes, articleCount, verifiedImageCount, status`
- `articles`: `id, editionId, topicId, readMinutes, isRead, scrollProgress, isBookmarked, verifiedOffline, verifiedImageCount, packedAt`
- `highlights`: `++id, articleId, text, note, createdAt`
- `queuedLinks`: `++id, url, title, fromArticleId, savedAt`
- `analyticsQueue`: `++id, name, viewport, isOffline, props, createdAt, synced`

## 4. Incremental Feature Builds
- **T1 (`c9ca2f5`):** Vite + React 19 + Tailwind v4 + `vite-plugin-pwa` shell, Light/Sepia/OLED themes, icon generator (`npm run icons`), and mobile shell views.

## 5. Known Roadblocks, Gotchas & Fixes
- **GitHub Pages Base Path:** Repo name is capitalized (`Preflight`), so `VITE_BASE` in CI resolves to `/Preflight/`. Always use relative paths (`./data/index.json`, `./data/topics/<id>.json`, `./data/images/...`).
- **E2E Fixture Data:** Since `public/data/` is gitignored, Playwright tests must either run `npm run sync:feeds` or mock `./data/index.json` and `./data/topics/*.json` deterministically via `page.route(...)` so CI E2E tests are fast and never flaky on third-party RSS downtime.

# Preflight — Autonomous Task Queue

## Inbox
- Add optional OPML export of enabled topics and post-flight Markdown export of all saved highlights.
- Add horizontal swipe gesture between articles within a Topic Chapter.

## In Progress
_(none yet — pick T2 next)_

## Queue
- [ ] **T2 — Dexie.js Database & Offline Flight Packer Engine:** Implement `src/db/preflightDb.ts` (Dexie tables per `CONTEXT.md`) and `src/lib/flightPacker.ts`: fetches `./data/catalog.json`, filters by selected topics, caps articles to match flight duration (`1h ≈ 11,000 words`, `3h ≈ 33,000 words`, `6h+ ≈ 65,000 words`) and a hard **45 MB** storage ceiling, caches image URLs into `Cache Storage` (`preflight-images-v1`), calls `navigator.storage.persist()`, and emits live progress callbacks (`current / total`, MB used).
- [ ] **T3 — Pre-Flight Setup & Packing Screen:** Build mobile-first Pre-Flight view (`src/components/PreflightSetup.tsx`): topic selection pills, flight duration selector (`1h`, `3h`, `6h+`), image-lite toggle for slow airport Wi-Fi, one-tap **Pack for Flight** CTA with live progress bar, live storage meter (MB used vs. 45 MB safe cap), **Clear Past Edition** button, and verified green **Flight Ready** timestamp banner.
- [ ] **T4 — Magazine Edition Home View:** Build editorial home screen (`src/components/EditionHome.tsx`): full-width **Edition Cover Story** hero (auto-selected highest-value story with hero image), remaining edition reading time header, horizontal swipeable/scrollable **Topic Chapter** tabs, editorial story cards with source, reading-time badge, and subtle read/unread state dimming.
- [ ] **T5 — Distraction-Free Article Reader:** Build `src/components/ArticleReader.tsx`: clean serif/sans toggle, font-size stepper (`16px`–`22px`), Light / Sepia / Cabin-Dim OLED Black theme switcher, top sticky reading-progress hairline, automatic scroll-position save/resume in Dexie, offline bookmark toggle, and click interception on external links when offline (`!navigator.onLine`) showing a polite toast instead of a browser error page.
- [ ] **T6 — Highlights, Bookmarks & iOS Install Guardrail:** Add a Saved/Bookmarks tab, local text highlight & note capture with one-tap Markdown export after landing, and a dismissible iOS Safari detection banner guiding users to **Share → Add to Home Screen** to protect cached editions from 7-day storage eviction.
- [ ] **T7 — Mobile Airplane-Mode E2E Verification Gate:** Add `playwright.config.ts` and `e2e/offline-flight.spec.ts` testing `390x844` viewport: packs a sample `catalog.json`, verifies Cache Storage + IndexedDB population, toggles `context.setOffline(true)`, reloads the page, opens the cover story, and verifies zero console errors and rendered images.

## Done
- [x] **T0 — Repository Bootstrap:** Created `feeds.json`, `scripts/build-feeds.mjs`, OpenCode v2 config (`opencode.json`, `AGENTS.md`, `CONTEXT.md`, `TASKS.md`), and GitHub Actions workflows (`sync-feeds.yml`, `deploy-pages.yml`, `opencode-autopilot.yml`, `opencode-bot.yml`).
- [x] **T1 — Scaffold Mobile-First Vite PWA Shell:** Added `index.html`, base-aware `vite.config.ts` (VitePWA manifest + shell-only Workbox precache, `preflight-images-v1` / `preflight-catalog-v1` runtime caches), TS project refs, `src/index.css` Light/Sepia/OLED token themes, generated icon set (`npm run icons`), and a safe-area mobile shell with header, theme switcher, bottom tabs and offline strip. `npm run build` passes; verified precache + airplane-mode reload in headless Chromium.

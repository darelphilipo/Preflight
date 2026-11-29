# Preflight — Autonomous Task Queue

> **Operating Rule:** Pick ONE small, completable chunk per run. Always check `In Progress` first. Every feature task must add/update Playwright tests for both **mobile (`390x844`)** and **desktop (`1280x800`)**, emit anonymous analytics events via `src/lib/analytics.ts`, and update `CONTEXT.md` + `README.md`.

## Inbox
- Add optional offline mini-puzzles or trivia card breaks between longreads for flights.
- Add horizontal swipe gesture between articles inside a Topic Chapter.
- Add OPML export of enabled topics.

## In Progress
_(none — start with T2a)_

## Queue

- [ ] **T2a — Dual-Viewport Playwright Regression Harness (Mobile + Desktop)**
  - **Goal:** Establish the permanent regression gate before feature work scales.
  - **Scope:** Add `playwright.config.ts` with two projects (`mobile` at `390x844` and `desktop` at `1280x800`) serving the built app via `vite preview`, plus `e2e/regression.spec.ts` verifying initial shell load, zero console/page errors, theme switcher (Light/Sepia/OLED), bottom/desktop nav switching, and no horizontal overflow on both viewports.
  - **Acceptance:** `npm run build` and `npm run test:e2e` pass on both `mobile` and `desktop`.

- [ ] **T2b — Dexie.js Database & Anonymous Offline-Safe Analytics (`src/db/preflightDb.ts`, `src/lib/analytics.ts`)**
  - **Goal:** Bake in local persistence and zero-PII anonymous usage analytics from the start.
  - **Scope:** Implement `preflight-db` in `src/db/preflightDb.ts` (all 6 tables from `CONTEXT.md`: `preferences`, `editions`, `articles`, `highlights`, `queuedLinks`, `analyticsQueue`). Implement `src/lib/analytics.ts` with `trackEvent(name, props)` (records viewport class + online/offline state to `analyticsQueue`, respects `analyticsOptOut`, flushes anonymously via `navigator.sendBeacon`/`fetch` only when online and `VITE_ANALYTICS_URL` is set) and `getLocalStats()` for on-device reading stats. Add unit/E2E verification in `e2e/regression.spec.ts`.
  - **Acceptance:** `app_opened` and `theme_changed` events persist in IndexedDB offline; `npm run build` and `npm run test:e2e` pass.

- [ ] **T2c — Deterministic Flight Packer & Per-Item Offline Verifier (`src/lib/flightPacker.ts`)**
  - **Goal:** Solve silent cache failures and missing images before takeoff.
  - **Scope:** Fetch `./data/catalog.json`, filter by selected topics, size to flight duration (`1h ≈ 11k words`, `3h ≈ 33k words`, `6h+ ≈ 65k words`), enforce a hard **45 MB** ceiling, explicitly fetch and verify each article's `imageUrls` into `Cache Storage` (`preflight-images-v1`) with per-image fault isolation, set `verifiedOffline: true` + `verifiedImageCount` in Dexie, request `navigator.storage.persist()`, and track `pack_started` / `pack_completed` analytics events.
  - **Acceptance:** Packer unit/E2E test verifies Dexie + Cache Storage population against `./data/catalog.json`; `npm run build` and `npm run test:e2e` pass.

- [ ] **T3 — Pre-Flight Boarding Gate Setup & "Simulate Offline" Check (`src/components/PreflightSetup.tsx`)**
  - **Goal:** Eliminate boarding-gate anxiety and invisible offline caps.
  - **Scope:** Replace placeholder `PreflightSetup.tsx` with topic pills, flight duration selector (`1h`, `3h`, `6h+`), **Image-Lite / Text-Only** toggle for slow airport Wi-Fi, one-tap **Pack for Flight** CTA with live progress bar, transparent storage meter (`MB / 45 MB`), **Clear Past Edition** button, verified **Flight Ready** summary (`X articles · Y images verified offline`), and a 1-tap **"Simulate Offline"** toggle wired into `src/lib/useOnlineStatus.ts`.
  - **Acceptance:** Mobile & desktop Playwright tests verify packing flow, storage meter, and simulated offline toggle; `README.md` updated.

- [ ] **T4 — Magazine Edition Home & Instant Offline Search (`src/components/EditionHome.tsx`)**
  - **Goal:** Replace utilitarian RSS lists with a calm, searchable offline magazine.
  - **Scope:** Replace placeholder `EditionHome.tsx` with an auto-promoted **Edition Cover Story** hero (typographic fallback if no image), remaining edition reading time header, horizontal **Topic Chapter** tabs, editorial story cards with source + reading-time badge + read/unread dimming, and instant client-side offline search across cached titles, excerpts, and sources (`offline_search` analytics event).
  - **Acceptance:** Mobile & desktop Playwright tests verify cover story, chapter filtering, and offline search; `README.md` updated.

- [ ] **T5 — Cabin-Friendly Article Reader & Scroll Resume (`src/components/ArticleReader.tsx`)**
  - **Goal:** Solve dark-cabin eye strain, lost reading position, and broken external links offline.
  - **Scope:** Build `ArticleReader.tsx` with serif/sans toggle, font-size stepper (`16px–22px`), Light / Paper Sepia / OLED Black controls, top sticky reading-progress hairline, debounced `scrollProgress` save & auto-resume in Dexie, offline bookmark toggle, and click interception on external `<a>` links when offline that saves the URL to `queuedLinks` with a non-destructive toast ("Saved to Read After Landing"). Track `article_opened` / `article_completed`.
  - **Acceptance:** Mobile & desktop Playwright tests verify reader open, scroll resume across reload, and offline external-link interception; `README.md` updated.

- [ ] **T6 — Saved Library, Highlights, Markdown Export & iOS Guardrail (`src/components/SavedLibrary.tsx`)**
  - **Goal:** Solve post-Pocket lock-in anxiety and iOS Safari 7-day storage eviction.
  - **Scope:** Upgrade `SavedLibrary.tsx` with Bookmarks, Highlights + notes, the **Read After Landing** queued-links list, on-device anonymous **Reading Stats** card (from `analytics.ts`), an **Analytics Opt-Out** toggle, one-tap **Export to Markdown / Copy**, and a dismissible iOS Safari **Share → Add to Home Screen** persistence tip.
  - **Acceptance:** Mobile & desktop Playwright tests verify bookmarks, queued links, Markdown export, and privacy toggle; `README.md` updated.

- [ ] **T7 — Full Airplane-Mode End-to-End Regression Pack (`e2e/airplane-mode.spec.ts`)**
  - **Goal:** Guarantee real browser airplane-mode survival across both viewports.
  - **Scope:** Add `e2e/airplane-mode.spec.ts` that packs live `catalog.json`, verifies Dexie + Cache Storage, switches `context.setOffline(true)`, reloads the page, searches offline, opens the Cover Story, verifies rendered images and scroll resume, taps an external link to confirm toast queuing, and asserts zero console/page errors on both `mobile` (`390x844`) and `desktop` (`1280x800`).
  - **Acceptance:** Full `npm run test:e2e` suite passes green on both viewports.

## Done
- [x] **T0 — Repository Bootstrap:** Created `feeds.json`, `scripts/build-feeds.mjs`, OpenCode v2 config (`opencode.json`, `AGENTS.md`, `CONTEXT.md`, `TASKS.md`), and GitHub Actions workflows (`sync-feeds.yml`, `deploy-pages.yml`, `opencode-autopilot.yml`, `opencode-bot.yml`).
- [x] **T1 — Scaffold Mobile-First Vite PWA Shell (`c9ca2f5`):** Created `index.html`, base-aware `vite.config.ts` (VitePWA manifest + shell-only Workbox precache + `preflight-images-v1`/`preflight-catalog-v1` runtime caches), `src/index.css` Light/Sepia/OLED themes, icon set (`npm run icons`), `src/lib/useOnlineStatus.ts`, and mobile/desktop shell views.

# Preflight — Autonomous Task Queue

> **Operating Rule:** Pick ONE small, completable chunk per run. Always check `In Progress` first. Every feature task must add/update Playwright tests for both **mobile (`390x844`)** and **desktop (`1280x800`)**, emit anonymous analytics events via `src/lib/analytics.ts`, and update `CONTEXT.md` + `README.md`.

## Inbox
- Add optional offline mini-puzzles or trivia card breaks between longreads for flights.
- Add horizontal swipe gesture between articles inside a Topic Chapter.
- Add OPML export of enabled topics.

## In Progress
_(none — next up is T2b)_

## Queue

- [ ] **T2b — Dexie.js Database & Anonymous Offline-Safe Analytics (`src/db/preflightDb.ts`, `src/lib/analytics.ts`)**
  - **Goal:** Bake in local persistence and zero-PII anonymous usage analytics from the start.
  - **Scope:** Implement `preflight-db` in `src/db/preflightDb.ts` (all 6 tables from `CONTEXT.md`). Implement `src/lib/analytics.ts` with `trackEvent(name, props)` (records viewport class + online/offline state to `analyticsQueue`, respects `analyticsOptOut`, flushes anonymously only when online and `VITE_ANALYTICS_URL` is set) and `getLocalStats()`. Add E2E verification in `e2e/regression.spec.ts`.
  - **Acceptance:** `app_opened` and `theme_changed` events persist in IndexedDB offline; `npm run build` and `npm run test:e2e` pass.

- [ ] **T2c — Per-Topic Flight Packer & Offline Verifier (`src/lib/flightPacker.ts`)**
  - **Goal:** Fetch only selected topics (`./data/index.json` + `./data/topics/<id>.json`) and verify every cached image before takeoff.
  - **Scope:** Fetch `./data/index.json` for topic list/counts; on pack, fetch only selected `./data/topics/<id>.json` files, size to flight duration (`1h ≈ 11k words`, `3h ≈ 33k words`, `6h+ ≈ 65k words`), enforce a hard **45 MB** ceiling, explicitly fetch and verify each article's `imageUrls` into `Cache Storage` (`preflight-images-v1`) with per-image fault isolation, set `verifiedOffline: true` + `verifiedImageCount` in Dexie, call `navigator.storage.persist()`, and emit `pack_started` / `pack_completed` analytics.
  - **Acceptance:** Playwright test using mocked `./data/index.json` + `./data/topics/tech.json` verifies Dexie + Cache Storage population; `npm run build` and `npm run test:e2e` pass.

- [ ] **T3 — Distraction-Free Boarding Card Setup (`src/components/PreflightSetup.tsx`)**
  - **Goal:** Implement Mode 1 (3-tap pre-flight setup with zero settings clutter).
  - **Scope:** Replace placeholder `PreflightSetup.tsx` with a single calm Boarding Card: pre-curated interest pills (with live article counts from `./data/index.json`), flight length selector (`1h`, `3h`, `6h+`), subtle **Image-Lite** toggle for slow airport Wi-Fi, one primary **Pack for Flight** button with live progress bar, transparent storage meter (`MB / 45 MB`), verified green **Flight Ready** summary (`X stories · Y images verified offline`) with **Open Magazine →**, and a quiet **"Simulate Offline"** toggle wired into `src/lib/useOnlineStatus.ts`.
  - **Acceptance:** Mobile & desktop Playwright tests verify 3-tap packing flow, storage meter, and simulated offline toggle; `README.md` updated.

- [ ] **T4 — Calm In-Flight Magazine Cover & Instant Offline Search (`src/components/EditionHome.tsx`)**
  - **Goal:** Implement Mode 2 Cover (editorial magazine hierarchy, zero noisy chrome, fast offline search).
  - **Scope:** Replace placeholder `EditionHome.tsx` with a minimal masthead showing remaining edition reading time (`2h 40m left`), one bold **Cover Story** hero (typographic fallback if no image), horizontal **Topic Chapter** pills, clean story cards with source + reading-time badge + subtle read dimming, and an expandable instant client-side offline search bar querying Dexie (`offline_search` analytics event). Add a 1-tap **Hide read** toggle so the edition visibly shrinks as stories are finished, preserve the Edition list scroll position when returning from an article or toggling a bookmark, and use open editorial whitespace/hairlines (no cramped nested boxes).
  - **Acceptance:** Mobile & desktop Playwright tests verify cover story, chapter filtering, and offline search; `README.md` updated.

- [ ] **T5 — Zero-Chrome Cabin Reader & Scroll Resume (`src/components/ArticleReader.tsx`)**
  - **Goal:** Solve dark-cabin eye strain, lost reading position, and broken external links offline.
  - **Scope:** Build `ArticleReader.tsx` with edge-to-edge typography, top 2px sticky reading-progress hairline, auto-hiding bottom bar on scroll with only 4 controls (Back, Light/Sepia/OLED Theme, Font `A-/A+`, Bookmark), debounced `scrollProgress` save/resume in Dexie, and offline external `<a>` click interception saving to `queuedLinks` with a calm toast ("Saved to Read After Landing"). Track `article_opened` / `article_completed`. Stick to smooth single-column vertical scroll (no page-curl gimmicks) with a quiet **Next story →** link at the bottom of each article.
  - **Acceptance:** Mobile & desktop Playwright tests verify reader open, scroll resume across reload, and offline external-link interception; `README.md` updated.

- [ ] **T6 — Saved Library, Highlights, Markdown Export & iOS Guardrail (`src/components/SavedLibrary.tsx`)**
  - **Goal:** Solve post-Pocket lock-in anxiety and iOS Safari 7-day storage eviction.
  - **Scope:** Upgrade `SavedLibrary.tsx` with Bookmarks, Highlights + notes, **Read After Landing** queued links, on-device anonymous **Reading Stats** card (from `analytics.ts`), an **Analytics Opt-Out** toggle, one-tap **Export to Markdown / Copy**, and a dismissible iOS Safari **Share → Add to Home Screen** persistence tip.
  - **Acceptance:** Mobile & desktop Playwright tests verify bookmarks, queued links, Markdown export, and privacy toggle; `README.md` updated.

- [ ] **T7 — Full Airplane-Mode End-to-End Regression Pack (`e2e/airplane-mode.spec.ts`)**
  - **Goal:** Guarantee real browser airplane-mode survival across both viewports.
  - **Scope:** Add `e2e/airplane-mode.spec.ts` that packs mocked `index.json` + topic JSONs + test WebP image, verifies Dexie + Cache Storage, switches `context.setOffline(true)`, reloads the page, searches offline, opens the Cover Story, verifies rendered image and scroll resume, taps an external link to confirm toast queuing, and asserts zero console/page errors on both `mobile` (`390x844`) and `desktop` (`1280x800`).
  - **Acceptance:** Full `npm run test:e2e` suite passes green on both viewports.

- [ ] **T8 — Flight-Vibe Presets on Boarding Card (`src/components/PreflightSetup.tsx`)**
  - **Goal:** Let travelers pack in 2 taps using curated mood presets instead of picking topics one by one.
  - **Scope:** Add three 1-tap mood pills above the topic list (**Deep Focus**: Longreads + Science; **Light & Visual**: Light Breaks + Design + Photo Gallery; **World Briefing**: World News + Tech) that toggle the matching topics while still allowing manual tweaks. Track `vibe_selected` via `src/lib/analytics.ts`.
  - **Acceptance:** Mobile (`390x844`) & desktop (`1280x800`) Playwright tests verify preset selection updates topics and packs cleanly; `npm run build` and `npm run test:e2e` pass.

- [ ] **T9 — Wikipedia Rabbit Hole & Visual Photo Gallery (`scripts/build-feeds.mjs`, `src/components/PhotoGallery.tsx`)**
  - **Goal:** Add evergreen curiosity reads and a calm visual break without hitting Reddit 403 blocks.
  - **Scope:** Extend `scripts/build-feeds.mjs` to fetch Wikipedia's free daily Featured Article + "On This Day" (`curiosity.json`) and Wikimedia Commons Picture of the Day (`gallery.json`) via the public Wikimedia REST API (WebP compressed <= 800px). Render a distraction-free swipeable/tappable Photo Gallery spread inside the Edition view that works 100% offline from Cache Storage.
  - **Acceptance:** Mocked gallery + curiosity fixtures pass mobile & desktop Playwright tests (including offline reload); `README.md` updated.

- [ ] **T10 — Back-of-Magazine Offline Puzzles (`src/components/PuzzleSection.tsx`)**
  - **Goal:** Give flyers calm 5-minute mental breaks between articles, just like a print in-flight magazine.
  - **Scope:** Add a zero-sound, zero-timer, Light/Sepia/OLED-compatible **Puzzles** section at the end of the edition featuring two deterministic, date-seeded client-side games (< 50 KB total): **Mini Sudoku (6x6 / 9x9)** and a **5-Letter Daily Word Puzzle**, with in-progress board state saved in Dexie so switching back to articles never loses progress. Track `puzzle_started` / `puzzle_completed`.
  - **Acceptance:** Mobile & desktop Playwright tests verify puzzle rendering, input, reload persistence, and zero horizontal overflow; `README.md` updated.

## Done
- [x] **T2a — Dual-Viewport Playwright Regression Harness:** Added `playwright.config.ts` (`mobile` 390x844 + `desktop` 1280x800 against the production `vite preview` build), `e2e/regression.spec.ts` (shell, zero console/page errors, 3 themes + persistence, tab navigation, no horizontal overflow), and `e2e/support/harness.ts`; `npm run test:e2e` now typechecks specs via `tsconfig.e2e.json` first — 10/10 green.
- [x] **T0 — Repository Bootstrap:** Created `feeds.json`, `scripts/build-feeds.mjs`, OpenCode v2 config, and GitHub Actions workflows.
- [x] **T1 — Scaffold Mobile-First Vite PWA Shell (`c9ca2f5`):** Created `index.html`, base-aware `vite.config.ts`, `src/index.css` Light/Sepia/OLED themes, icon set, `src/lib/useOnlineStatus.ts`, and mobile/desktop shell views.

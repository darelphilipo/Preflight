# Preflight — Autonomous Task Queue

> **Operating Rule:** Pick ONE small, completable chunk per run. Always check `In Progress` first. Every feature task must add/update Playwright tests for both **mobile (`390x844`)** and **desktop (`1280x800`)**, emit anonymous analytics events via `src/lib/analytics.ts`, and update `CONTEXT.md` + `README.md`.

## Inbox
- Add horizontal swipe gesture between articles inside a Topic Chapter.
- Add OPML export of enabled topics.

## In Progress

_(none — **T18b-a** shipped this run; next up is **T18b-b**, moving the Privacy section into the ⚙ sheet)_

## Queue

- [ ] **T18b-b — ⚙ Sheet Part 2b: Move Privacy into the sheet (`src/components/SettingsModal.tsx`, `src/components/SavedLibrary.tsx`, `e2e/saved-library.spec.ts`, `e2e/analytics-privacy.spec.ts`, `e2e/cache-clearing.spec.ts`, `e2e/touch-targets.spec.ts`)**
  - **Goal:** Move the `Anonymous analytics` toggle + the "Counted, never quoted" / "Never recorded" explainer out of `#saved` into a Privacy section of the ⚙ sheet.
  - **Gotcha:** `saved-library`, `analytics-privacy` and `cache-clearing` currently reach `analytics-optout` on the Saved tab; they must open the sheet first. The opt-out must still survive reload and queue nothing while off.
  - **Acceptance:** build + those specs pass on both viewports; Saved tab keeps Bookmarks, Passages, Read After Landing, Reading Moments, iOS tip and Markdown export.

- [ ] **T18b-c — ⚙ Sheet Part 2c: Move Diagnostics (`Simulate offline`) into the sheet (`src/components/SettingsModal.tsx`, `src/components/PreflightSetup.tsx`, 10 e2e specs)**
  - **Goal:** Move `Simulate offline` out of `#preflight`'s "More options & storage" into a Diagnostics section of the ⚙ sheet, leaving only Image-lite behind the disclosure.
  - **Gotcha:** 12 call sites across `offline-simulation`, `boarding-card`, `reader`, `edition-cover`, `a11y-resilience`, `saved-library`, `saved-highlights`, `analytics-privacy`, `cache-clearing`, `touch-targets` must open the sheet first and close it before packing.
  - **Acceptance:** the switch stays in-memory only, emits `offline_simulated`, and the airplane banner still appears; build + those specs pass.

- [ ] **T18b — ⚙ Sheet Part 2: Compact Header + Privacy & Diagnostics Move (`src/App.tsx`, `src/components/SettingsModal.tsx`, `src/components/ThemeSwitcher.tsx`, `src/components/PreflightSetup.tsx`, `src/components/SavedLibrary.tsx`)**
  - **Goal:** Umbrella for the header cycler (**T18b-a**) plus moving `Anonymous analytics` (**T18b-b**) and `Simulate offline` (**T18b-c**) into the shipped `⚙` sheet.
  - **Scope:** 44x44px cycler + gear only in the header; the full 3-way selector lives in the sheet's Appearance section; keep the analytics explainer beside the toggle; `#preflight` keeps only Image-lite.
  - **Acceptance:** the sheet asserts the cycler order and both moved controls on mobile and desktop; `CONTEXT.md` + `README.md` updated.

- [ ] **T18c — ⚙ Sheet Part 3: Storage Controls + Colophon Tip (`src/components/SettingsModal.tsx`, `src/components/PreflightSetup.tsx`, `src/components/SavedLibrary.tsx`, `src/components/EditionHome.tsx`)**
  - **Goal:** Move the `used / 45 MB` meter, two-tap `Clear cached edition` and two-tap `Reset all local data` into a Storage section of the sheet, and add one quiet End of Edition footer line when `VITE_SUPPORT_URL` is set.
  - **Gotcha:** the same "open the sheet first" rule applies to `boarding-card`, `cache-clearing`, `ui-audit-bugs`, `sticky-pack-dock`, `packer-hardening` and the contrast specs.
  - **Acceptance:** the colophon support line queues to Read After Landing offline; build + targeted specs pass.

- [ ] **T18 — Umbrella: Global Header `⚙` Settings & About Sheet + Consolidated Storage/Privacy Controls (`src/App.tsx`, `src/components/SettingsModal.tsx`, `src/components/PreflightSetup.tsx`, `src/components/SavedLibrary.tsx`, `src/components/EditionHome.tsx`)**
  - **Remaining after T18a (shipped):** header compaction, Privacy, Diagnostics, Storage and the colophon tip — tracked as T18b + T18c above.
  - **Goal:** Give Preflight one clean, discoverable home for Appearance, Privacy, Storage, Offline Simulation, About, and optional Support—without adding a 4th bottom tab or cluttering `#preflight` and `#saved`.
  - **Scope:**
    1. **Compact Header (`src/App.tsx`):** Replace the 3-button theme strip in the top-right header with two `44x44px` (`min-h-11 min-w-11`, `aria-label`) icon buttons: a **1-tap Theme Cycler** (`Light → Sepia → Cabin Dim`) and a **Settings & About (`⚙`)** trigger.
    2. **Settings & About Sheet (`src/components/SettingsModal.tsx`):** Accessible `role="dialog"` + `aria-modal="true"` sheet wired to `useOverlayHistory` (Escape + Browser Back close it cleanly) consolidating:
       - **Appearance:** Full 3-way Light / Sepia / Cabin Dim selector.
       - **Privacy:** `Anonymous analytics` toggle + plain-language explainer (moved from `#saved`).
       - **Storage:** `used / 45 MB` meter + two-tap `Clear cached edition` (moved from `#preflight`) + two-tap `Reset all local data` (moved from `#saved`).
       - **Diagnostics:** `Simulate offline` toggle (moved from `#preflight`).
       - **About & Support:** Concise 2-line mission ("100% free, ad-free, browser-only offline magazine for flights") + optional Support link driven by `import.meta.env.VITE_SUPPORT_URL` (hidden when unset; queues to **Read After Landing** if tapped offline).
    3. **Keep `#preflight` & `#saved` Focused:**
       - `#preflight`: Keep only the quiet `Image-lite` toggle (remove storage meter, `Clear cached edition`, and `Simulate offline` now that they live in `⚙`).
       - `#saved`: Keep Bookmarks, Kept Passages, Read After Landing, Reading Moments, iOS install tip, and **Markdown Export (`Export file` / `Copy`)**.
    4. **End of Edition Colophon Tip (`src/components/EditionHome.tsx`):** When `VITE_SUPPORT_URL` is set, show one quiet footer line (*"Enjoyed the flight? Buy me an airport coffee ↗"*) that queues to Read After Landing if tapped offline.
  - **Acceptance:** Update affected E2E selectors (header theme cycler, opening `⚙` for storage/reset/analytics/offline-simulation) and add a targeted Playwright spec on `mobile` (`390x844`) and `desktop` (`1280x800`) verifying the header buttons (≥44px), Settings modal open/Escape/Browser Back, consolidated storage/privacy controls, and optional `VITE_SUPPORT_URL` online/offline behavior; `npm run build` + targeted Playwright specs pass; `CONTEXT.md` + `README.md` updated.

- [ ] **T19 — Magazine Pacing: `Photos (N)` Chapter Pill & Interleaved Visual Interludes (`src/components/EditionHome.tsx`, `src/components/PhotoGallery.tsx`)**
  - **Goal:** Make packed photography, memes, and comics immediately discoverable on long 6h+ editions instead of burying them at the bottom after 40+ story cards.
  - **Scope:**
    1. **`Photos (N)` Chapter Pill (`EditionHome.tsx`):** When the edition has >= 1 verified gallery photo, add a `Photos` pill (with photo count badge, `min-h-11`) inside the top Chapters rail right after `All stories`. Selecting `Photos` renders the full vertical Pinterest-style masonry `PhotoGallery` right at the top of `#edition` (no scrolling required). Hide the pill on Image-lite / 0-photo editions.
    2. **Interleaved Visual Interludes (`EditionHome.tsx`):** On `All stories` (when no search query, specific topic chapter, or length filter is active) and when gallery photos exist, weave a calm **2-photo Visual Interlude** after every **6 story cards** (natural aspect ratios, compact 2-line title + source, tapping opens the existing full-screen lightbox at that photo's exact index, plus a quiet `All N photos →` link that switches to the `Photos` chapter). Cycle cleanly through available gallery photos without duplicating the same pair back-to-back.
    3. **Back-of-Magazine Polish:** Keep the full masonry gallery reachable via `Photos` (and keep `Wind Down` cleanly at the bottom of the Edition without forcing users to scroll past all stories to find photos).
  - **Acceptance:** Update/add targeted Playwright E2E tests on `mobile` (`390x844`) and `desktop` (`1280x800`) verifying: (a) `Photos` pill appears in the chapter rail and shows the vertical masonry wall at the top when tapped (and hides on 0-photo/Image-lite packs), (b) Visual Interludes appear every ~6 cards on `All stories` and disappear when filtering by topic/length/search, and (c) tapping an interlude photo opens the full-screen lightbox at the matching photo index; `npm run build` + targeted specs pass; `CONTEXT.md` + `README.md` updated.

- [ ] **T19b — News Freshness Caps (`maxAgeDays`) & Clean Date Labels (`feeds.json`, `scripts/build-feeds.mjs`, `src/components/EditionHome.tsx`, `src/components/PhotoGallery.tsx`)**
  - **Goal:** Keep breaking news, business, and sports genuinely fresh while letting evergreen essays and photography feel timeless.
  - **Scope:**
    1. **Per-topic `maxAgeDays` in `feeds.json` & `scripts/build-feeds.mjs`:** Add an optional `maxAgeDays` field per topic in `feeds.json` and filter out stale items during feed ingestion (dropping items older than `maxAgeDays` relative to build time):
       - `world`, `sports`, `business`: **`maxAgeDays: 2`**
       - `tech`, `visuals`: **`maxAgeDays: 7`**
       - Evergreen (`longreads`, `science`, `culture`, `breaks`, `indie`, `curiosity`): **`maxAgeDays: 60`** (or unset).
       - If an item has a missing/invalid date, handle safely without crashing (never let a 2-week-old dated news item slip into `world`/`sports`/`business`).
    2. **Freshness timestamp on story cards (`EditionHome.tsx`):** Show a subtle, honest date/age beside the source label on story cards (e.g. `BBC WORLD · 4h ago` or `2 DEC`, formatted from `publishedAt` cleanly offline).
    3. **Timeless Photo Gallery tiles (`PhotoGallery.tsx`):** Show the source (`WIKIMEDIA COMMONS` / `LEMMY`) on masonry tiles instead of the POTD date (`29 NOV 2026`), keeping the full date & credit inside the lightbox viewer.
  - **Acceptance:** Add/update targeted Playwright/Node tests verifying `maxAgeDays` drops >2-day-old `world`/`sports`/`business` items while keeping evergreen longreads, story cards render clean relative/short dates, and Photo Gallery tiles show source without stale date headers on `390x844` and `1280x800`; `npm run build` + targeted specs pass; `CONTEXT.md` + `README.md` updated.

## Done
_(Older completed tasks archived in `docs/TASKS_ARCHIVE.md`; keep new Done entries to 1 short sentence.)_

- [x] **T18b-a — Header 1-tap theme cycler:** the header's three theme lights became one 44px `Light → Sepia → Cabin Dim` cycler beside the ⚙, with the full selector still in the sheet.

- [x] **T17b — Fit the boarding card on a real mobile browser (`390x720`):** short chapter chips (3 rows), no duplicate length pill, and **Pack for flight** 63px above the tab bar.

- [x] **T18a — Settings & About sheet (part 1/3 of T18):** a 44px `⚙` in the header opens a dialog with the 3-way reading theme and an About section, closing cleanly on Escape, backdrop, ✕ or Back.

- [x] **T13b-b — Zero-server collector blueprint:** an optional free Worker that drops IP/UA, rejects unknown events/PII-shaped props, and keeps aggregate counts only.

- [x] **T17 — Single-screen pre-flight landing:** literal hero, six topics + `+ N more`, and **Pack for flight** above the tab bar on a 390x844 phone; the iOS tip now waits for a pack.

- [x] **T13b-a — Reading Insights card:** the Saved tab now shows the measured pace, favourite chapter, stories finished, minutes read and offline minutes, all on-device.

- [x] **T13a-c — Zero-PII analytics enrichment & an honest opt-out explainer:** Pack/open/bookmark/highlight/filter/text-size/link receipts now carry primitive counts and feed ids only, and the Saved tab names exactly what is and is never counted.

- [x] **T13a-b-b — Price the edition at the measured pace (part 2/2 of T13a-b):** Masthead, cards, chapters and the Length filter now share one honest `readMinutes`, re-priced live on calibration.
- [x] **T13a-b-a — Measure real reading time in the cabin reader (part 1/2 of T13a-b):** The reader now measures instead of assuming.
- [x] **T15c-c — Strip Raw Markdown Links from Excerpts (part 4/4 of T15c):** No card shows `[#TextureTuesday](https://…)` or `**bold**` any more.
- [x] **T15c-b — Pre-Pack Estimate Accuracy (per-chapter bytes per story):** The boarding card's `≈ N stories · X MB` now prices each chapter at its own `estimatedBytes ÷ articleCount` instead of applying one selectio.
- [x] **T15c-d — Wind Down Full-Viewport Coverage (part 3/4 of T15c):** The OLED night surface now really reaches every edge — no more cream strip down the right side on desktop in Light theme.
- [x] **T15c-a — Parallel image verification (part 1/4 of T15c):** A 20-photo edition no longer waits for one airport-Wi-Fi request after another.

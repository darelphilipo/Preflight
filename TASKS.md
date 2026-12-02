# Preflight — Autonomous Task Queue

> **Operating Rule:** Pick ONE small, completable chunk per run. Always check `In Progress` first. Every feature task must add/update Playwright tests for both **mobile (`390x844`)** and **desktop (`1280x800`)**, emit anonymous analytics events via `src/lib/analytics.ts`, and update `CONTEXT.md` + `README.md`.

## Inbox
- Add horizontal swipe gesture between articles inside a Topic Chapter.
- Add OPML export of enabled topics.

## In Progress

_(none — **T17** shipped this run; next up is **T13b-b**, the $0 collector blueprint)_

## Queue

- [ ] **T13b-b — Zero-Server Collector Blueprint (`scripts/analytics-worker.example.js`, `README.md`)**
  - **Goal:** Give the repo owner a ready-to-deploy, free Cloudflare Worker receiver for the anonymous batches `VITE_ANALYTICS_URL` already sends.
  - **Scope:** A ~50-line `scripts/analytics-worker.example.js` that accepts batched POSTs, **discards `CF-Connecting-IP` and `User-Agent`**, validates the zero-PII event schema (known event names, primitive props only, size caps), and keeps aggregate counters; plus concise "Point it at your own collector" setup steps in `README.md`.
  - **Acceptance:** No app behaviour change (collector stays optional and off by default); `npm run build` passes; `CONTEXT.md` + `README.md` updated.

- [ ] **T18 — Global Header `⚙` Settings & About Sheet + Consolidated Storage/Privacy Controls (`src/App.tsx`, `src/components/SettingsModal.tsx`, `src/components/PreflightSetup.tsx`, `src/components/SavedLibrary.tsx`, `src/components/EditionHome.tsx`)**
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

## Done
_(Older completed tasks archived in `docs/TASKS_ARCHIVE.md`; keep new Done entries to 1 short sentence.)_

- [x] **T17 — Single-screen pre-flight landing:** literal hero, six topics + `+ N more`, and **Pack for flight** above the tab bar on a 390x844 phone; the iOS tip now waits for a pack.

- [x] **T13b-a — Reading Insights card:** the Saved tab now shows the measured pace, favourite chapter, stories finished, minutes read and offline minutes, all on-device.

- [x] **T13a-c — Zero-PII analytics enrichment & an honest opt-out explainer:** Pack/open/bookmark/highlight/filter/text-size/link receipts now carry primitive counts and feed ids only, and the Saved tab names exactly what is and is never counted.

- [x] **T13a-b-b — Price the edition at the measured pace (part 2/2 of T13a-b):** Masthead, cards, chapters and the Length filter now share one honest `readMinutes`, re-priced live on calibration.
- [x] **T13a-b-a — Measure real reading time in the cabin reader (part 1/2 of T13a-b):** The reader now measures instead of assuming.
- [x] **T15c-c — Strip Raw Markdown Links from Excerpts (part 4/4 of T15c):** No card shows `[#TextureTuesday](https://…)` or `**bold**` any more.
- [x] **T15c-b — Pre-Pack Estimate Accuracy (per-chapter bytes per story):** The boarding card's `≈ N stories · X MB` now prices each chapter at its own `estimatedBytes ÷ articleCount` instead of applying one selectio.
- [x] **T15c-d — Wind Down Full-Viewport Coverage (part 3/4 of T15c):** The OLED night surface now really reaches every edge — no more cream strip down the right side on desktop in Light theme.
- [x] **T15c-a — Parallel image verification (part 1/4 of T15c):** A 20-photo edition no longer waits for one airport-Wi-Fi request after another.

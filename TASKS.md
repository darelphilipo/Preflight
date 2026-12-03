# Preflight — Autonomous Task Queue

> **Operating Rule:** Pick ONE small, completable chunk per run. Always check `In Progress` first. Every feature task must add/update Playwright tests for both **mobile (`390x844`)** and **desktop (`1280x800`)**, emit anonymous analytics events via `src/lib/analytics.ts`, and update `CONTEXT.md` + `README.md`.

## Inbox
- Add horizontal swipe gesture between articles inside a Topic Chapter.
- Add OPML export of enabled topics.

## In Progress

_(none — **T18a** shipped this run; next up is **T18b**, moving privacy and diagnostics into the ⚙ sheet)_

## Queue

- [ ] **T17b — Tighten Boarding Card for Real Mobile Browser Viewports (`390x720`) (`src/components/PreflightSetup.tsx`)**
  - **Goal:** Pull the `Pack for flight` button completely above the bottom nav even on mobile browsers with a bottom address bar (such as Android Firefox and iOS Safari, ~700–740px usable height).
  - **Scope:**
    1. **Fit core topics into 3 compact rows:** Tighten topic pill horizontal padding/gap slightly (while keeping `min-h-11` 44px tap height) and use concise chip display labels on the boarding card where helpful (e.g. `Business`, `Science`, `Culture`) so the 6 core topics + `+ 5 more` pack cleanly into **3 rows** instead of 4 on a 390px phone.
    2. **Trim redundant card chrome:** Remove the duplicate `3 HOURS` pill in the Boarding card header (the active `1h / 3h / 6h+` segment already shows it) and fold/tighten the `Boarding card` + `6 of 11 topics selected` vertical spacing + hero margins so ~100px of vertical height is reclaimed without losing legibility or 12px text floors.
  - **Acceptance:** Update `e2e/landing-fold.spec.ts` to assert that at **`390x720`** (simulating real mobile browser chrome) the hero, core topics (≤3 rows), `1h/3h/6h+` bar, and the full **`Pack for flight`** CTA all fit above the bottom nav with zero scrolling and zero horizontal overflow; `npm run build` + targeted Playwright specs pass; `CONTEXT.md` updated.


- [ ] **T18b — ⚙ Sheet Part 2: Compact Header + Privacy & Diagnostics Move (`src/App.tsx`, `src/components/SettingsModal.tsx`, `src/components/ThemeSwitcher.tsx`, `src/components/PreflightSetup.tsx`, `src/components/SavedLibrary.tsx`)**
  - **Goal:** Replace the header's 3-button theme strip with a 1-tap Theme Cycler (`Light → Sepia → Cabin Dim`), and move `Anonymous analytics` (from `#saved`) plus `Simulate offline` (from `#preflight`) into the shipped `⚙` sheet.
  - **Scope:** 44x44px cycler + gear only in the header; the full 3-way selector lives in the sheet's Appearance section; keep the analytics explainer ("Counted, never quoted" / "Never recorded") beside the toggle; `#preflight` keeps only Image-lite.
  - **Gotcha:** specs that reach the theme group must open the sheet first *and close it before measuring painted contrast* (`regression`, `theme-accent`, `theme-contrast`, `helper-contrast`, `cache-clearing`, `saved-library`, `analytics-privacy`, `touch-targets`).
  - **Acceptance:** `npm run build` + targeted specs pass; the sheet asserts the cycler order and both moved controls on mobile and desktop; `CONTEXT.md` + `README.md` updated.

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

## Done
_(Older completed tasks archived in `docs/TASKS_ARCHIVE.md`; keep new Done entries to 1 short sentence.)_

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

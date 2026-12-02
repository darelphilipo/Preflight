# Preflight — Autonomous Task Queue

> **Operating Rule:** Pick ONE small, completable chunk per run. Always check `In Progress` first. Every feature task must add/update Playwright tests for both **mobile (`390x844`)** and **desktop (`1280x800`)**, emit anonymous analytics events via `src/lib/analytics.ts`, and update `CONTEXT.md` + `README.md`.

## Inbox
- Add horizontal swipe gesture between articles inside a Topic Chapter.
- Add OPML export of enabled topics.

## In Progress

_(none — **T13b-a** shipped this run; next up is **T13b-b**, the $0 collector blueprint)_

## Queue

- [ ] **T17 — Single-Screen Mobile-First Pre-Flight Landing (`src/components/PreflightSetup.tsx`, `src/components/IosInstallTip.tsx`)**
  - **Goal:** Make `#preflight` fit cleanly on one `390x844` mobile screen with zero scrolling on first visit, communicating Preflight's exact purpose in 2 seconds and keeping focus squarely on **Topics → Flight length → Pack for flight**.
  - **Scope:**
    1. **Clear 2-second value prop:** Update the `#preflight` hero to literal, concise copy (e.g. `Offline reading for your flight.` + 1 short line: `Pick topics, tap Pack once, and read full articles & photos in airplane mode—free, no login.`) and remove decorative `45 MB` / `MAX READING` / `STORAGE CAP` stat tiles from the main landing view (keep the storage meter inside `More options & storage`).
    2. **Compact topics (`6 core + "+ N more"`):** Show the first **6 primary topics** (plus any currently selected topic outside the top 6 so active choices are never hidden) with a `min-h-11` **`+ N more`** / **`Fewer topics`** toggle chip to reveal the rest inline.
    3. **Defer iOS install tip on first visit:** On `#preflight`, show `IosInstallTip` only *after* an edition is packed (keep it in `#saved` as before), so first-time iPhone Safari visitors aren't pushed below the fold before trying the app.
    4. **Single-viewport fit:** Keep the compact `1h | 3h | 6h+` bar, `Pack for flight` button, and 1-line `≈ N stories · X MB` estimate tight enough that on initial load at `390x844` the entire hero, 6 topics, flight length bar, and `Pack for flight` CTA sit **above the bottom nav with zero scrolling**.
  - **Acceptance:** Update affected boarding-card/iOS-tip specs and add a targeted `mobile` (`390x844`) bounding-box assertion proving the hero, topic chips, flight length, and `Pack for flight` button all fit inside the initial viewport above the bottom nav, `+ N more` expands all topics, and `IosInstallTip` stays hidden until packed; `npm run build` + targeted Playwright specs pass; `CONTEXT.md` + `README.md` updated.


- [ ] **T13b-b — Zero-Server Collector Blueprint (`scripts/analytics-worker.example.js`, `README.md`)**
  - **Goal:** Give the repo owner a ready-to-deploy, free Cloudflare Worker receiver for the anonymous batches `VITE_ANALYTICS_URL` already sends.
  - **Scope:** A ~50-line `scripts/analytics-worker.example.js` that accepts batched POSTs, **discards `CF-Connecting-IP` and `User-Agent`**, validates the zero-PII event schema (known event names, primitive props only, size caps), and keeps aggregate counters; plus concise "Point it at your own collector" setup steps in `README.md`.
  - **Acceptance:** No app behaviour change (collector stays optional and off by default); `npm run build` passes; `CONTEXT.md` + `README.md` updated.

## Done
_(Older completed tasks archived in `docs/TASKS_ARCHIVE.md`; keep new Done entries to 1 short sentence.)_

- [x] **T13b-a — Reading Insights card:** the Saved tab now shows the measured pace, favourite chapter, stories finished, minutes read and offline minutes, all on-device.

- [x] **T13a-c — Zero-PII analytics enrichment & an honest opt-out explainer:** Pack/open/bookmark/highlight/filter/text-size/link receipts now carry primitive counts and feed ids only, and the Saved tab names exactly what is and is never counted.

- [x] **T13a-b-b — Price the edition at the measured pace (part 2/2 of T13a-b):** Masthead, cards, chapters and the Length filter now share one honest `readMinutes`, re-priced live on calibration.
- [x] **T13a-b-a — Measure real reading time in the cabin reader (part 1/2 of T13a-b):** The reader now measures instead of assuming.
- [x] **T15c-c — Strip Raw Markdown Links from Excerpts (part 4/4 of T15c):** No card shows `[#TextureTuesday](https://…)` or `**bold**` any more.
- [x] **T15c-b — Pre-Pack Estimate Accuracy (per-chapter bytes per story):** The boarding card's `≈ N stories · X MB` now prices each chapter at its own `estimatedBytes ÷ articleCount` instead of applying one selectio.
- [x] **T15c-d — Wind Down Full-Viewport Coverage (part 3/4 of T15c):** The OLED night surface now really reaches every edge — no more cream strip down the right side on desktop in Light theme.
- [x] **T15c-a — Parallel image verification (part 1/4 of T15c):** A 20-photo edition no longer waits for one airport-Wi-Fi request after another.

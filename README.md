# Preflight — Your Offline Reading Companion for Flights

**Live App:** https://darelphilipo.github.io/Preflight/

Preflight is a free, zero-login, mobile-first browser app that packs curated news and longreads into a calm, magazine-style offline edition before you board—so you can read with images and zero dead links in airplane mode.

## What Preflight Does
*(Automatically kept up to date by OpenCode as features ship)*
- **Installable Mobile PWA Shell:** Runs directly in Chrome, Firefox, or Safari with Light, Paper Sepia, and Cabin-Dim OLED Dark themes plus offline status detection.
- **Local-First Storage:** Your data lives in your own browser's IndexedDB — no account, no cloud copy. The app opens instantly and keeps working with the radios off.
- **3-Tap Boarding Card:** Choose your interest pills (each showing how many stories are available), tap `1h`, `3h` or `6h+`, then **Pack for flight**. Every choice is remembered for next time, and an **Image-lite** switch packs text-only when the airport Wi-Fi is crawling.
- **Honest Pack Feedback:** A live progress bar tracks the download, a plain storage meter shows exactly how much of the 45 MB ceiling your edition uses, and a green **Flight ready** panel confirms how many stories and images were verified on the device before you leave the ground. If a pack truly cannot produce anything, the card says so instead of pretending the edition saved.
- **A Real Offline Magazine:** Once you pack, the Edition tab becomes a calm magazine cover instead of a list. A masthead tells you exactly how much reading is left (`42m left`), the newest story opens as a full-bleed **Cover story** (or a clean typographic cover when there is no photo), and topic chapters let you jump to just Tech, Science, Design and so on. Finished stories dim, a one-tap **Hide read** switch shrinks the edition as you go, and **Mark read** works with no connection at all.
- **Instant Offline Search:** Open the search bar on the cover and every story on the device is searched as you type — titles, sources and topics. It answers in a heartbeat with the radios off, and it never records what you searched for.
- **Real Offline Packing:** Tap **Pack for flight** and Preflight downloads only the topics you chose, picks the newest stories to fit your flight length (about 11,000 words per hour), and verifies every image into offline storage before you leave. It stays under a 45 MB ceiling, and if one image fails you still get every article, marked clearly as a partial pack.
- **Built for Bad Airport Wi-Fi:** Preflight assumes the airport network is lying to you. A sign-in page that answers every request with its own web page is rejected instead of being stored as a story or a photo, and packing never saves anything that has not been checked first. Each new edition also clears the previous flight's images, so repeated trips cannot slowly fill your phone.
- **Works From Any Address:** The app finds its catalog from the address it was built for, so it keeps working whether you open it from a bookmark, a home-screen icon, or a link with an extra path on the end.
- **Pre-Flight Check & One-Tap Handoff:** A quiet **Simulate offline** switch makes the whole app behave as if the radios were off — the airplane-mode banner appears, packing is paused with plain wording, and new activity is recorded as offline — without touching your real connection. It resets on reload, so you can never get stuck in it. Once a pack is verified, **Open Magazine →** takes you straight to the Edition tab, even while the simulation is still on.
- **Private by Design:** Usage tracking is anonymous and stays on your device: a handful of zero-personal-data events (like "app opened", "theme changed" or "pack completed") queue locally, and nothing is ever sent unless the app is configured with a collector. No article URLs, emails, or personal identifiers are ever recorded.
- **Automated Static RSS Catalog:** Refreshes curated Tech, Science, Design, World, and Longreads feeds every 6 hours with full-article extraction and compressed WebP images (no CORS issues, no backend servers).
- **Coming Next:** A distraction-free reader with scroll resume and a quiet **Next story →** link, plus a saved library with highlights and zero-lock-in Markdown export.

---

## Autonomous Build & Operations Setup
- **Feed Sync:** `.github/workflows/deploy-pages.yml` runs `npm run sync:feeds` (`scripts/build-feeds.mjs`) every 6 hours and on every push to `main`, emitting per-topic JSON plus compressed WebP images directly into the GitHub Pages build (nothing is committed to git).
- **Regression Gate:** `npm run test:e2e` typechecks the specs, rebuilds the app, serves the production build with `vite preview`, and runs Playwright on **both** viewports — `mobile` (`390x844`) and `desktop` (`1280x800`). Every test fails the build on console errors, uncaught exceptions, or horizontal overflow. Use `npm run test:e2e:mobile` / `npm run test:e2e:desktop` to run one viewport while iterating.
- **Autopilot:** `.github/workflows/opencode-autopilot.yml` runs `@opencode/cli@latest` (`opencode/deepseek-v4.1-flash-free`) every 6 hours against `TASKS.md`, enforces dual-viewport Playwright regression tests (`390x844` mobile + `1280x800` desktop), updates `CONTEXT.md` and `README.md`, and logs duration, timeouts, and token usage to `RUN_LOG.md`.
- **Interactive Bot:** Comment `/opencode <instruction>` on any GitHub Issue or PR to trigger `.github/workflows/opencode-bot.yml` from your phone.

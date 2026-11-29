# Preflight — Your Offline Reading Companion for Flights

**Live App:** https://darelphilipo.github.io/Preflight/

Preflight is a free, zero-login, mobile-first browser app that packs curated news and longreads into a calm, magazine-style offline edition before you board—so you can read with images and zero dead links in airplane mode.

## What Preflight Does
*(Automatically kept up to date by OpenCode as features ship)*
- **Installable Mobile PWA Shell:** Runs directly in Chrome, Firefox, or Safari with Light, Paper Sepia, and Cabin-Dim OLED Dark themes plus offline status detection.
- **Automated Static RSS Catalog:** Refreshes curated Tech, Science, Design, World, and Longreads feeds every 6 hours with full-article extraction and compressed WebP images (no CORS issues, no backend servers).
- **Coming Next:** One-tap flight-duration packing (`1h / 3h / 6h+`), verified offline image caching, magazine cover & chapter view, distraction-free reader with scroll resume, and zero-lock-in Markdown highlight export.

---

## Autonomous Build & Operations Setup
- **Feed Sync:** `.github/workflows/sync-feeds.yml` runs every 6 hours via `scripts/build-feeds.mjs` and deploys updated static feeds to GitHub Pages.
- **Autopilot:** `.github/workflows/opencode-autopilot.yml` runs `@opencode/cli@latest` (`opencode/deepseek-v4.1-flash-free`) every 6 hours against `TASKS.md`, enforces dual-viewport Playwright regression tests (`390x844` mobile + `1280x800` desktop), updates `CONTEXT.md` and `README.md`, and logs duration, timeouts, and token usage to `RUN_LOG.md`.
- **Interactive Bot:** Comment `/opencode <instruction>` on any GitHub Issue or PR to trigger `.github/workflows/opencode-bot.yml` from your phone.

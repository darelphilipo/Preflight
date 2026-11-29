# Preflight — Technical Context & Data Contracts

## Stack
- **Frontend:** Vite + React 19 + TypeScript + Tailwind CSS v4 + `lucide-react`
- **PWA / Offline Shell:** `vite-plugin-pwa` (Workbox precaching, `registerType: 'autoUpdate'`)
- **Local Storage:** Dexie.js (`preflight-db`) + Cache Storage (`preflight-images-v1`)
- **Static RSS Pipeline:** Node 22 ESM (`scripts/build-feeds.mjs`) using `fast-xml-parser`, `@mozilla/readability`, `jsdom`, `dompurify`, `sharp`
- **Hosting & CI:** GitHub Pages + GitHub Actions (`sync-feeds.yml`, `deploy-pages.yml`, `opencode-autopilot.yml`, `opencode-bot.yml`)

## PWA Shell, Caches & Theme Contract (`src/`)
- **Build base:** `vite.config.ts` uses `base = process.env.VITE_BASE || '/preflight/'`. CI passes `VITE_BASE=/${{ github.event.repository.name }}/`; manifest `id`/`start_url`/`scope` follow the same base.
- **Service worker:** `vite-plugin-pwa` (`registerType: 'autoUpdate'`, registration auto-injected) precaches the **app shell only** (`js, css, html, svg, png, ico, webmanifest, woff2`); `public/data/**` is excluded from precache and runtime-cached instead:
  - `/data/images/*.{webp,png,jpg,avif}` → `CacheFirst` in **`preflight-images-v1`** (300 entries, 90 days). The T2 packer writes to this same cache directly.
  - `/data/catalog.json` → `NetworkFirst` in **`preflight-catalog-v1`** (6 s network timeout, 14 days).
- **Icons:** `scripts/generate-icons.mjs` (`npm run icons`) renders the paper-plane mark to `public/favicon.svg`, `public/apple-touch-icon.png` (180), `public/icons/icon-192.png`, `public/icons/icon-512.png`, and `public/icons/icon-maskable-512.png` (glyph kept inside Android's 80% safe zone).
- **Theme tokens:** `<html data-theme="light|sepia|oled">` selects the token set declared in `src/index.css` — `--pf-canvas`, `--pf-surface`, `--pf-surface-2`, `--pf-ink`, `--pf-muted`, `--pf-line`, `--pf-accent`, `--pf-accent-ink`, `--pf-chip`. These are mapped into Tailwind v4 via `@theme inline`, so components use `bg-canvas`, `bg-surface`, `text-ink`, `text-muted`, `border-line`, `bg-accent`, `text-accent-ink`, `bg-chip`, `rounded-card`. Never hard-code hex colours in components.
- **Theme persistence (interim):** `src/lib/theme.ts` + `useTheme()` store the choice in `localStorage["preflight:theme"]`, apply it pre-paint via the inline script in `index.html`, and keep `<meta name="theme-color">` in sync. Once T2 lands the Dexie `preferences` table, this becomes the fallback for first paint only.
- **Shell:** `src/App.tsx` renders a sticky header (brand + `ThemeSwitcher`), the active tab view, a fixed bottom tab bar (`Pre-Flight`, `Edition`, `Saved`) with `env(safe-area-inset-*)` padding, and the airplane-mode strip driven by `src/lib/useOnlineStatus.ts`.

## Static Data Contract (`public/data/catalog.json`)
```json
{
  "generatedAt": "2026-11-29T10:00:00.000Z",
  "totalImagesBytes": 18450200,
  "topics": [
    { "id": "tech", "name": "Tech", "articleCount": 12 }
  ],
  "articles": [
    {
      "id": "sha256-short-id",
      "topicId": "tech",
      "sourceId": "ars-technica",
      "sourceName": "Ars Technica",
      "title": "Article Headline",
      "byline": "Author Name",
      "publishedAt": "2026-11-29T08:00:00.000Z",
      "url": "https://original.example.com/article",
      "excerpt": "Short plain-text deck...",
      "html": "<p>Sanitized article HTML with local ./data/images/... paths</p>",
      "heroImage": "./data/images/abc123.webp",
      "imageUrls": ["./data/images/abc123.webp"],
      "wordCount": 1320,
      "readMinutes": 6,
      "estimatedBytes": 420000
    }
  ]
}
```

## Dexie.js Schema (`src/db/preflightDb.ts`)
- `preferences`: `key` (selected topics, flight duration preset `60 | 180 | 360`, theme `light | sepia | oled`, fontFamily `serif | sans`, fontSize `16..22`, imageMode `full | lite`)
- `editions`: `id, packedAt, flightMinutes, totalBytes, articleCount, status`
- `articles`: `id, editionId, topicId, readMinutes, isRead, scrollProgress, isBookmarked, packedAt`
- `highlights`: `++id, articleId, text, note, createdAt`

## Repository Layout
- `feeds.json` — Curated RSS sources & image budget limits
- `scripts/build-feeds.mjs` — Static RSS ingestion + Readability + WebP compression
- `scripts/generate-icons.mjs` — Renders the PWA / apple-touch icon set from the vector mark
- `public/data/` — Generated `catalog.json` and `images/*.webp`
- `index.html` — App entry (pre-paint theme script, PWA meta tags)
- `vite.config.ts` — Base-aware Vite + Tailwind v4 + `vite-plugin-pwa` config
- `src/index.css` — Tailwind v4 entry + Light / Sepia / OLED token sets
- `src/App.tsx` — Mobile app shell (header, theme switcher, bottom tabs, offline strip)
- `src/components/` — `ThemeSwitcher.tsx`, `PreflightSetup.tsx` (T3), `EditionHome.tsx` (T4), `ArticleReader.tsx` (T5), `SavedLibrary.tsx` (T6)
- `src/lib/` — `theme.ts` / `useTheme.ts` (theme contract), `useOnlineStatus.ts`, `flightPacker.ts` (T2)
- `src/db/preflightDb.ts` — Dexie schema (T2)
- `.github/workflows/` — Feed sync, Pages deploy, OpenCode autopilot, and `/opencode` issue bot

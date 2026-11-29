# Preflight — Technical Context & Data Contracts

## Stack
- **Frontend:** Vite + React 19 + TypeScript + Tailwind CSS v4 + `lucide-react`
- **PWA / Offline Shell:** `vite-plugin-pwa` (Workbox precaching, `registerType: 'autoUpdate'`)
- **Local Storage:** Dexie.js (`preflight-db`) + Cache Storage (`preflight-images-v1`)
- **Static RSS Pipeline:** Node 22 ESM (`scripts/build-feeds.mjs`) using `fast-xml-parser`, `@mozilla/readability`, `jsdom`, `dompurify`, `sharp`
- **Hosting & CI:** GitHub Pages + GitHub Actions (`sync-feeds.yml`, `deploy-pages.yml`, `opencode-autopilot.yml`, `opencode-bot.yml`)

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
- `public/data/` — Generated `catalog.json` and `images/*.webp`
- `src/` — Vite React PWA source (to be scaffolded in T1)
- `.github/workflows/` — Feed sync, Pages deploy, OpenCode autopilot, and `/opencode` issue bot

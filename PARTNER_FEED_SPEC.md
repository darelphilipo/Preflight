# Preflight Partner Feed Spec — v1.1

Preflight is a browser-only offline magazine. Its build job turns publisher
content into static JSON at deploy time, so a traveller can read a whole issue in
airplane mode with no backend, no account and no runtime API call.

Historically that meant **RSS or Atom only**. A newsroom without a feed — or one
whose CMS cannot emit RSS — had no way in. This document is that way in: one
static JSON document, published anywhere (S3, Cloudflare Pages, GitHub Pages, a
plain file server), picked up six times a day.

You do not need to run a server. You do not need to register. You do not need an
API key.

---

## 1. How a source is declared

A source is one object inside a topic's `feeds` array in
[`feeds.json`](../feeds.json). The only new field is `type`:

```json
{
  "id": "coastal-courier",
  "name": "The Coastal Courier",
  "type": "jsonfeed",
  "url": "https://courier.example.org/feed.json",
  "maxItems": 4
}
```

| field      | required | meaning                                                        |
| ---------- | -------- | -------------------------------------------------------------- |
| `id`       | yes      | Stable slug. Used as `sourceId` and for per-source logging.     |
| `name`     | yes      | The credit a traveller sees on the card.                        |
| `url`      | yes      | Absolute `https://` URL of the document.                        |
| `type`     | no       | `"rss"` (default) or `"jsonfeed"`. Omitting it keeps RSS.       |
| `maxItems` | no       | Stories taken from this source per build. Default `5`.          |

`type` is matched case-insensitively. Anything else is a **loud** failure: that
one source is skipped with a warning naming the supported types, and the rest of
the issue still builds. A typo can never silently empty a chapter.

---

## 2. The document

A partner feed is a **[JSON Feed 1.1](https://www.jsonfeed.org/version/1.1/)**
document. Preflight uses these fields and ignores the rest:

```json
{
  "version": "https://jsonfeed.org/version/1.1",
  "title": "The Coastal Courier",
  "home_page_url": "https://courier.example.org/",
  "feed_url": "https://courier.example.org/feed.json",
  "_preflight": { "sourceName": "The Coastal Courier" },
  "items": [
    {
      "id": "harbour-lights",
      "url": "https://courier.example.org/dispatches/harbour-lights",
      "external_url": "https://courier.example.org/dispatches/harbour-lights",
      "title": "The harbour lights that guided a generation home",
      "summary": "For forty years the lamp at the end of the pier was kept by one family.",
      "content_html": "<p>Every evening at seven…</p>",
      "image": "https://courier.example.org/assets/harbour-lights.jpg",
      "date_published": "2026-11-28T07:15:00.000Z",
      "authors": [{ "name": "Ada Whitlock" }],
      "_preflight": {
        "dek": "A family kept a decommissioned lighthouse burning long after the coast guard stopped asking them to.",
        "heroImage": "./assets/harbour-lights.webp"
      }
    }
  ]
}
```

### 2.1 Required per item

| field                                 | notes                                                                 |
| ------------------------------------- | --------------------------------------------------------------------- |
| `title`                               | The headline. An item with no title is skipped.                       |
| `url` (or `external_url`)             | Must be absolute `http(s)`. `javascript:`, `data:` and relative-only items are skipped. |
| `content_html` **or** `content_text`  | At least one, and it must hold real prose. Plain text becomes paragraphs. |

### 2.2 Recommended

| field            | why                                                                                        |
| ---------------- | ------------------------------------------------------------------------------------------ |
| `summary`        | Becomes the card preview. A 40–300 character subtitle is used verbatim; otherwise the first 220 characters of the body are shown. |
| `date_published` | Drives newest-first ordering. ISO 8601 with a timezone. An unparseable date is treated as absent, so the story sinks rather than scrambles the issue. |
| `authors[].name` | Byline. `author.name` (JSON Feed 1.0) is also accepted.                                    |
| `image`          | Hero photo when the body has none. Re-encoded to 640px WebP by the build, never served as-is. |

### 2.3 The `_preflight` extension (optional)

Additive and optional — an item without it is still a perfectly valid entry, it
just gets a plainer card. Unknown keys inside `_preflight` are **ignored**, not
rejected, so the contract can grow without breaking an onboarded publisher.

| key             | level    | effect                                                                 |
| --------------- | -------- | ---------------------------------------------------------------------- |
| `dek`           | item     | Card subtitle. Overrides `summary` for the preview only.                |
| `heroImage`     | item     | Overrides `image`. May be relative to `feed_url`/`home_page_url`.       |
| `sourceName`    | document | Credit name for the whole feed (defaults to the source's `name`).       |

### 2.4 Explicitly not used

Preflight will not store, send or infer: reader identity, IP addresses, user
agents, reading history, search queries, highlight text or notes. Analytics are
counts only (`pack`, `open`, `complete`) — see `src/lib/analytics.ts`. Nothing in
a partner feed is forwarded to a third party.

---

## 3. What the build does to your story

Identical for RSS and JSON Feed, because both adapters return the same
`RawItem`:

1. **Parse** — `scripts/adapters/*.mjs` normalise the item.
2. **Readability** — if the feed body is under ~220 words, the article URL is
   fetched to find the full text. Ship a real `content_html` and this fetch never
   happens (fewer requests, faster builds).
3. **Clean** — boilerplate ("Skip to main content"), duplicated leads, frozen
   interactive embeds (`canvas`, `video`, `[role=progressbar]`…) removed.
4. **Sanitise** — DOMPurify drops scripts, styles, iframes, forms and event
   handlers.
5. **Localise images** — up to six body images, each re-encoded to 640px WebP
   (quality 62) and stored beside the issue. Respects a shared byte budget, so a
   heavy feed can never starve another chapter.
6. **Filter** — promotional, nav-dump and paywalled bodies are dropped;
   configured `minWords` per topic applies.

**Structure matters:** `<p>`, `<h2>`, `<blockquote>`, `<ul>`, `<figure>` and
`<a>` survive. Styling does not — the reader owns the typography in all three
cabin themes.

---

## 4. Validate before you onboard

```bash
npm run validate:feed scripts/fixtures/sample-jsonfeed.json
npm run validate:feed https://courier.example.org/feed.json
```

> Shipping in T11b — the adapters and the sample fixture already exist; the CLI
> wrapper lands next.

The validator resolves the adapter, parses the payload, prints one line per
story (title · date · word count) and exits non-zero with a specific error on a
malformed document. It fetches nothing beyond the URL you give it.

`scripts/fixtures/sample-jsonfeed.json` is a complete, working example with
`_preflight` on both levels, a `content_text` item, an `external_url` item and
an image attachment.

---

## 5. Common rejections

| symptom                              | cause                                                            |
| ------------------------------------ | ---------------------------------------------------------------- |
| `invalid-jsonfeed`                    | `version` is not `https://jsonfeed.org/version/1.1` (or `1.0`), or `items` is not an array. |
| `invalid-json`                        | The URL answered HTML — usually a captive portal, a login wall or a 404 page with `200`. |
| Chapter empty, no error               | Every item failed the title/link check, or every body fell under the topic's `minWords`. |
| No photos                            | Bodies had no `<img>`, no `image`, and the image budget was already spent. |
| Story text is only a teaser          | `content_html` was short, so the article URL was fetched and Readability found nothing. Ship the full body. |

---

## 6. Version policy

`version: "https://jsonfeed.org/version/1.1"` is the contract. `1.0` documents
are accepted (they only lack `authors`). Any future Preflight-specific change
will be additive under `_preflight` and documented here; a breaking change means
a new document version and a renamed adapter type, never a silent redefinition
of an existing one.

import crypto from "node:crypto";
import { readKnownStories, writePastStories } from "./story-pages.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import { JSDOM } from "jsdom";
import { Readability } from "@mozilla/readability";
import createDOMPurify from "dompurify";
import sharp from "sharp";
import {
  clampExcerpt,
  cleanArticleHtml,
  decodeEntities,
  normalizeBylineText,
  stripBoilerplateText,
  stripExcerptChrome,
  stripInlineSvg,
  stripTags,
  stripUnlocalizedImages,
} from "./feed-cleanup.mjs";
import { describeImagePipeline, IMAGE_MAX_WIDTH_PX } from "./image-budget.mjs";
import {
  MIN_IMAGE_WIDTH_PX,
  isAcceptableImageContentType,
  isImageWideEnough,
  pageImageUrlFromDocument,
  promoteImageSources,
  resolveImageSource,
  withWpImageWidth,
} from "./image-source.mjs";
import {
  FEED_CONCURRENCY,
  GALLERY_CONCURRENCY,
  collectTopicArticles,
  createBudgetState,
  flattenFeedJobs,
  releaseBudget,
  reserveBudget,
  runPool,
  sortNewestFirst,
} from "./feed-pool.mjs";
import {
  CURIOSITY_MIN_WORDS,
  CURIOSITY_SOURCE_NAME,
  CURIOSITY_TOPIC_ID,
  curiosityArticleHtmlUrl,
  curiosityDayKeys,
  curiosityExcerpt,
  curiosityFeedUrl,
  curiosityTitle,
  isCuriosityTooLong,
  isFeaturedPayload,
  pickCuriosityItems,
  resolveCuriosityLimit,
} from "./curiosity.mjs";
import {
  GALLERY_MAX_ENTRIES,
  GALLERY_SOURCE_NAME,
  galleryDayKeys,
  galleryRequestUrl,
  normalizeGalleryEntries,
  tagGalleryPayload,
} from "./gallery.mjs";
import { acceptHeaderForType, parseAdaptedFeed, resolveAdapterType } from "./adapters/index.mjs";
import { isRemoteTarget } from "./adapters/static.mjs";
import { comicHeroImage, isImageOnlyFeed, shouldDropImageOnlyStory } from "./comic-feeds.mjs";
import { localizeStoryPhotos } from "./picture-lists.mjs";
import { createPageFetcher, retryOnce } from "./article-page.mjs";
import {
  countSkip,
  createTally,
  readFeedStats,
  recordBuild,
  writeFeedStats,
} from "./feed-stats.mjs";
import { SPARE_FEED_ITEMS, headlineSkipReason, storySkipReason } from "./skip-rules.mjs";
import { isStaleArticle, resolveMaxAgeDays } from "./freshness.mjs";
import { REGION_CODES, regionFields, summariseTopicStats } from "./feed-regions.mjs";

const ROOT = process.cwd();
const FEEDS_FILE = path.join(ROOT, "feeds.json");
const DATA_DIR = path.join(ROOT, "public", "data");
const TOPICS_DIR = path.join(DATA_DIR, "topics");
const IMG_DIR = path.join(DATA_DIR, "images");
const INDEX_FILE = path.join(DATA_DIR, "index.json");
const GALLERY_FILE = path.join(DATA_DIR, "gallery.json");

const USER_AGENT = "PreflightRSSBot/2.0 (+https://github.com/darelphilipo/Preflight)";
const FETCH_TIMEOUT_MS = 12000;
/**
 * Pictures get a longer leash than a feed document.
 *
 * A NASA/JWST photo is a genuinely large file; the 12s document timeout used to
 * abort it and the story shipped with no thumbnail. A 25s budget (plus the
 * WordPress resize below, which asks for a web-sized copy first) lets the same
 * photo land inside the flight's byte budget.
 */
const IMAGE_FETCH_TIMEOUT_MS = 25000;
const IMAGE_RETRY_DELAY_MS = 400;
const IMAGE_ACCEPT_HEADER = "image/avif,image/webp,image/jpeg,image/png,image/*;q=0.8,*/*;q=0.5";
const WORDS_PER_MINUTE = 220;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One line per skipped story, so a missing one can be looked up in the log. */
function logSkip(feed, title, reason, { tally, words, pageFailed = false }) {
  const size = words === undefined ? "" : ` (${words} words)`;
  console.log(`  [story-skipped] ${feed.name}: ${reason}${size} | ${title}`);
  countSkip(tally, reason, pageFailed);
}

function looksLikeNavDump(html, plainText) {
  const dom = new JSDOM(`<!doctype html><body>${html || ""}</body>`);
  const linkWords = Array.from(dom.window.document.querySelectorAll("a"))
    .map((a) => (a.textContent || "").trim())
    .join(" ")
    .split(/\s+/)
    .filter(Boolean).length;
  const totalWords = (plainText || "").split(/\s+/).filter(Boolean).length || 1;
  if (linkWords / totalWords > 0.45) return true;
  if (/^(1\.\s*)?home\b/i.test((plainText || "").trim())) return true;
  return false;
}

function shortHash(input) {
  return crypto.createHash("sha256").update(String(input)).digest("hex").slice(0, 12);
}

async function fetchWithTimeout(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const res = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "text/html,application/xhtml+xml,application/xml,image/*;q=0.9,*/*;q=0.8",
      ...(options.headers || {}),
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}

/**
 * Download a picture, preferring a web-sized copy of a WordPress-hosted upload.
 *
 * NASA's Image of the Day links the full-resolution file. A `?w=1600` request
 * is a fraction of the bytes and arrives well inside the image timeout, so the
 * resized URL is tried first and the original remains the fallback. If both
 * fail, wait 400ms and try the preferred copy once more — a single dropped
 * connection or a redirect hiccup should not cost an image-only story its
 * only picture.
 */
async function fetchImageResponse(imgUrl) {
  const resizedUrl = withWpImageWidth(imgUrl);
  const candidates = [];
  for (const candidate of [resizedUrl, imgUrl]) {
    if (candidate && !candidates.includes(candidate)) candidates.push(candidate);
  }

  let lastError = null;
  for (const candidate of candidates) {
    try {
      return await fetchWithTimeout(
        candidate,
        { headers: { Accept: IMAGE_ACCEPT_HEADER } },
        IMAGE_FETCH_TIMEOUT_MS
      );
    } catch (err) {
      lastError = err;
      console.warn(`  [image-attempt-failed] ${candidate}: ${err.message}`);
    }
  }

  await wait(IMAGE_RETRY_DELAY_MS);
  try {
    return await fetchWithTimeout(
      candidates[0],
      { headers: { Accept: IMAGE_ACCEPT_HEADER } },
      IMAGE_FETCH_TIMEOUT_MS
    );
  } catch (err) {
    throw lastError || err;
  }
}

/**
 * Read an image-only article's own page and return its lead picture URL.
 *
 * Used only when the feed's declared enclosure could not be downloaded: NASA's
 * Image of the Day page still carries the exact same photo in `og:image`, so a
 * moving CDN or a full-resolution URL that stops resizing no longer empties the
 * chapter.
 */
async function extractPageHeroImage(url) {
  try {
    const res = await fetchWithTimeout(url, { headers: { Accept: "text/html" } });
    const pageHtml = await res.text();
    const dom = new JSDOM(pageHtml, { url });
    return pageImageUrlFromDocument(dom.window.document, url);
  } catch (err) {
    console.warn(`  [page-image-failed] ${url}: ${err.message}`);
    return "";
  }
}

/**
 * T11b: read one source's raw body. A `static` source may ship a story list in
 * the repository (`content/editor-picks.json`) instead of on a server, so it is
 * read from disk — every other source (and any absolute URL) still goes through
 * the network with the adapter's own Accept header.
 *
 * @param {{ id: string, url: string, type?: unknown }} feed
 * @param {string} adapterType
 */
async function readSourceBody(feed, adapterType) {
  if (adapterType === "static" && !isRemoteTarget(feed.url)) {
    return fs.readFile(path.resolve(ROOT, feed.url), "utf-8");
  }
  return retryOnce(
    async () => {
      const res = await fetchWithTimeout(feed.url, {
        headers: { Accept: acceptHeaderForType(adapterType) },
      });
      return res.text();
    },
    { wait }
  );
}

function sanitizeHtml(rawHtml, baseUrl) {
  const dom = new JSDOM(`<!doctype html><html><body>${rawHtml}</body></html>`, { url: baseUrl });
  const DOMPurify = createDOMPurify(dom.window);
  return DOMPurify.sanitize(dom.window.document.body.innerHTML, {
    FORBID_TAGS: ["script", "style", "iframe", "form", "input", "button", "noscript"],
    FORBID_ATTR: ["style", "onclick", "onerror", "onload"],
  });
}

const fetchArticlePage = createPageFetcher(async (url) => (await fetchWithTimeout(url)).text(), {
  wait,
});

/** A feed text this long is taken as the whole story, unless the chapter asks for more. */
const FULL_TEXT_WORDS = 220;

async function extractFullArticle(url, fallbackHtml, skipFullFetch, { minWords, tally }) {
  const fallbackWords = stripTags(fallbackHtml || "").split(/\s+/).filter(Boolean).length;
  if (skipFullFetch || fallbackWords >= Math.max(FULL_TEXT_WORDS, minWords)) {
    return { html: fallbackHtml || "", byline: "" };
  }
  try {
    const page = await fetchArticlePage(url);
    if (page.isBody) return { html: page.html, byline: "" };
    const pageHtml = page.html.replace(/<style[\s\S]*?<\/style>/gi, "");
    const dom = new JSDOM(pageHtml, { url });
    // Issue fix — lazy-loading publishers put a 1x1 / ~150px placeholder in
    // `src` and the real photograph in `data-src` or a responsive `srcset`.
    // Readability only reads `src`, so promote the sharpest URL first or the
    // extracted story keeps the blurry thumbnail.
    promoteImageSources(dom.window.document);
    const reader = new Readability(dom.window.document);
    const parsed = reader.parse();
    if (parsed?.content && stripTags(parsed.content).length > stripTags(fallbackHtml || "").length) {
      return { html: parsed.content, byline: normalizeBylineText(parsed.byline || "") };
    }
  } catch (err) {
    console.warn(`  [readability-fallback] ${url}: ${err.message}`);
    tally.pagesFailed += 1;
    return { html: fallbackHtml || "", byline: "", pageFailed: true };
  }
  return { html: fallbackHtml || "", byline: "" };
}

async function downloadAndCompressImage(imgUrl, maxWidthPx, budgetState, options = {}) {
  if (!imgUrl || imgUrl.startsWith("data:")) return null;

  // Issue fix — a source picture narrower than 280px cannot fill a phone
  // column without stretching into mush, so it never reaches an article.
  // Comics/visuals and the Commons gallery pass 0 to opt out.
  const minWidthPx =
    options.minWidthPx === undefined ? MIN_IMAGE_WIDTH_PX : Number(options.minWidthPx);

  const hash = shortHash(imgUrl);
  const filename = `${hash}.webp`;
  const diskPath = path.join(IMG_DIR, filename);
  const publicPath = `./data/images/${filename}`;

  if (budgetState.seen.has(hash)) {
    return { publicPath, bytes: budgetState.seen.get(hash) };
  }

  // T22 — another lane may already be downloading this exact picture. Await
  // that promise instead of spending a second request and a second slice of
  // the budget on the same file.
  const inFlight = budgetState.pending?.get(hash);
  if (inFlight) return inFlight;

  if (budgetState.usedBytes >= budgetState.maxBytes) return null;

  const job = (async () => {
    try {
      const res = await fetchImageResponse(imgUrl);
      const contentType = res.headers.get("content-type") || "";
      if (!isAcceptableImageContentType(contentType, res.url || imgUrl)) {
        console.warn(`  [image-skipped] ${imgUrl}: ${contentType || "no content-type"}`);
        return null;
      }

      const rawBuf = Buffer.from(await res.arrayBuffer());
      if (rawBuf.byteLength < 1024) {
        console.warn(`  [image-too-small] ${imgUrl}: ${rawBuf.byteLength} bytes`);
        return null;
      }

      // Issue fix — inspect real pixels before spending budget. A feed that
      // hands back a 150px thumbnail (or a decoded 1x1 spacer) is dropped here
      // instead of being stretched full-width in the reader.
      // `limitInputPixels: false` lets sharp open the huge originals NASA and
      // other science publishers link (its default guard rejects them).
      const meta = await sharp(rawBuf, { limitInputPixels: false })
        .metadata()
        .catch(() => null);
      if (!meta?.width || !isImageWideEnough(meta.width, minWidthPx)) {
        console.warn(`  [image-too-small] ${imgUrl}: ${meta?.width ?? 0}px wide`);
        return null;
      }

      // One shared clarity pipeline (840px / quality 74) so the builder and
      // `e2e/image-budget.spec.ts` can never disagree.
      const pipeline = describeImagePipeline(Math.min(maxWidthPx, options.width ?? maxWidthPx));
      const outBuf = await sharp(rawBuf, { limitInputPixels: false })
        .rotate()
        .resize(pipeline.resize)
        .webp({ ...pipeline.webp, ...(options.quality ? { quality: options.quality } : {}) })
        .toBuffer();

      // T22 — check-and-reserve synchronously. Nothing may `await` between the
      // test and the increment, or two concurrent lanes could both spend the
      // same remaining bytes and push the pack over its ceiling.
      if (!reserveBudget(budgetState, outBuf.byteLength)) return null;

      try {
        await fs.writeFile(diskPath, outBuf);
      } catch {
        releaseBudget(budgetState, outBuf.byteLength);
        return null;
      }

      budgetState.seen.set(hash, outBuf.byteLength);
      return { publicPath, bytes: outBuf.byteLength };
    } catch (err) {
      // Never silent: a dropped photo used to leave an image-only story with no
      // thumbnail at all, and the log is the only clue in CI.
      console.warn(`  [image-failed] ${imgUrl}: ${err.message}`);
      if (options.tally) options.tally.photosFailed += 1;
      return null;
    }
  })();

  budgetState.pending?.set(hash, job);
  try {
    return await job;
  } finally {
    budgetState.pending?.delete(hash);
  }
}

/**
 * The best picture URL an `<img>` advertises — `src` when it is real, otherwise
 * the sharpest lazy/responsive alternative (`data-src`, `data-original`,
 * `data-srcset`, `srcset`, `<picture><source>`). Shared with the unit spec.
 */
async function localizeImages(cleanHtml, articleUrl, maxWidthPx, budgetState, options = {}) {
  const dom = new JSDOM(`<!doctype html><html><body>${cleanHtml}</body></html>`, { url: articleUrl });
  const { imageUrls, imageBytes, extraBytes } = await localizeStoryPhotos(dom.window.document.body, {
    title: options.title,
    sourceName: options.sourceName,
    articleUrl,
    extraBudget: (budgetState.extraPhotos ??= { usedBytes: 0 }),
    sourceOf: (img) => resolveImageSource(img),
    save: (url, photo) =>
      downloadAndCompressImage(url, maxWidthPx, budgetState, { ...options, ...photo }),
  });

  // Issue #37 — belt-and-braces: whatever happened above, the returned HTML may
  // only reference a packed `./data/images/...` file. External/relative images
  // (The Public Domain Review) are dropped here instead of shipping a broken
  // frame into the offline edition.
  // Issue fix — inline `<svg>` player icons are stripped one last time, so a
  // player removed after `cleanArticleHtml()` cannot leave a giant icon behind.
  return {
    html: stripInlineSvg(stripUnlocalizedImages(dom.window.document.body.innerHTML)),
    heroImage: imageUrls[0] || null,
    imageUrls,
    imageBytes,
    extraBytes,
  };
}

/**
 * T9a — build the back-of-the-magazine photo gallery.
 *
 * Wikimedia's featured-content feed (English Wikipedia) is free, keyless and
 * archives every day, so six small requests give the flight a week of Commons
 * Picture of the Day photographs. Each one is re-encoded through the same 840px
 * WebP pipeline the stories use before it is written to `public/data/gallery.json`.
 *
 * Deliberately best-effort: a Commons outage (or one unreadable photo) must
 * never fail a deploy that still has stories to publish.
 */
async function buildGallery({ generatedAt, maxWidthPx, budgetState }) {
  // T22 — Wikimedia Commons is a single host, so the gallery keeps its own
  // two-lane pool. Both requests and image downloads stay at two at most, and
  // results are still collected in the requested day order.
  const payloads = (
    await runPool(
      galleryDayKeys(generatedAt, GALLERY_MAX_ENTRIES),
      async (day) => {
        try {
          console.log(`Fetching [gallery] Wikimedia Commons ${day}...`);
          const res = await fetchWithTimeout(galleryRequestUrl(day));
          const payload = await res.json();
          return tagGalleryPayload(payload, day);
        } catch (err) {
          console.warn(`  [gallery-skipped] ${day}: ${err.message}`);
          return null;
        }
      },
      GALLERY_CONCURRENCY
    )
  ).filter(Boolean);

  const normalized = normalizeGalleryEntries(payloads);
  const packed = await runPool(
    normalized,
    (entry) =>
      downloadAndCompressImage(entry.src, maxWidthPx, budgetState, { minWidthPx: 0 }),
    GALLERY_CONCURRENCY
  );

  const entries = [];
  normalized.forEach((entry, index) => {
    const saved = packed[index];
    if (!saved) {
      console.warn(`  [gallery-image-skipped] ${entry.title}`);
      return;
    }

    const width = entry.width > 0 ? Math.min(entry.width, maxWidthPx) : maxWidthPx;
    const height =
      entry.width > 0 && entry.height > 0
        ? Math.round(entry.height * (width / entry.width))
        : 0;

    entries.push({
      id: entry.id,
      date: entry.date,
      title: entry.title,
      caption: entry.caption,
      artist: entry.artist,
      credit: entry.credit,
      filePage: entry.filePage,
      src: saved.publicPath,
      width,
      height,
      bytes: saved.bytes,
    });
  });

  await fs.writeFile(
    GALLERY_FILE,
    JSON.stringify(
      { version: 1, generatedAt, source: GALLERY_SOURCE_NAME, entries },
      null,
      2
    ),
    "utf-8"
  );

  console.log(`Gallery: ${entries.length} photo(s), ${(budgetState.usedBytes / (1024 * 1024)).toFixed(2)} MB images total.`);
  return entries;
}

/**
 * T9c — build the evergreen Wikipedia "curiosity reads" chapter.
 *
 * Wikimedia's featured-content feed archives a Featured Article and the day's
 * On This Day entries, so a flight never runs dry when news is thin. Each item
 * is fetched as REST HTML, run through Readability + the same sanitize and
 * 840px WebP pipeline as every other story, and folded into the **Light & Fun**
 * chapter — which makes it an ordinary Topic Chapter for the boarding card,
 * packer, cover, reader and offline search.
 *
 * Deliberately best-effort: a Wikipedia outage must never fail a deploy that
 * still has news to publish, and a build without reads simply adds none.
 */
async function buildCuriosity({ generatedAt, settings, maxWidthPx, budgetState }) {
  if (settings?.enabled === false) return [];

  // Issue fix — `feeds.json` declares `curiosity.maxArticles` (10); reading
  // only `maxItems` silently fell back to the 5/6 default. `resolveCuriosityLimit`
  // honours both names, in that order, before the shared fallback.
  const maxArticles = resolveCuriosityLimit(settings);

  const items = [];
  const seen = new Set();
  for (const day of curiosityDayKeys(generatedAt, settings?.days)) {
    try {
      console.log(`Fetching [curiosity] Wikipedia ${day}...`);
      const res = await fetchWithTimeout(curiosityFeedUrl(day), {
        headers: { Accept: "application/json" },
      });
      const payload = await res.json();
      if (!isFeaturedPayload(payload)) throw new Error("unexpected featured payload");

      for (const item of pickCuriosityItems(payload, {
        day,
        maxItems: maxArticles,
      })) {
        const key = item.url.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        items.push(item);
      }
    } catch (err) {
      console.warn(`  [curiosity-skipped] ${day}: ${err.message}`);
    }
  }

  const articles = [];
  for (const item of items) {
    if (articles.length >= maxArticles) break;
    try {
      const res = await fetchWithTimeout(curiosityArticleHtmlUrl(item.title), {
        headers: { Accept: "text/html" },
      });
      const pageHtml = (await res.text()).replace(/<style[\s\S]*?<\/style>/gi, "");
      const dom = new JSDOM(pageHtml, { url: item.url });
      // Issue fix — promote lazy/responsive image URLs before extraction.
      promoteImageSources(dom.window.document);
      const parsed = new Readability(dom.window.document).parse();
      if (!parsed?.content) continue;

      const cleanHtml = sanitizeHtml(
        cleanArticleHtml(parsed.content, item.url, item.summary, item.title),
        item.url
      );
      const localized = await localizeImages(cleanHtml, item.url, maxWidthPx, budgetState);
      const plainText = stripExcerptChrome(
        stripBoilerplateText(decodeEntities(stripTags(localized.html)))
      );
      const wordCount = plainText.split(/\s+/).filter(Boolean).length;
      // A Wikipedia stub is not worth a chapter slot; a dead page is not a story.
      if (wordCount < CURIOSITY_MIN_WORDS) continue;
      // Issue fix — a 44-minute Featured Article used to swallow a whole short
      // flight. Anything past ~14 minutes is skipped, and the loop keeps
      // looking at the next item instead of ending the chapter early.
      if (isCuriosityTooLong(wordCount)) {
        console.warn(`  [curiosity-too-long] ${item.title}: ${wordCount} words skipped.`);
        continue;
      }

      const excerptSource = item.summary || plainText;
      articles.push({
        id: shortHash(item.url),
        topicId: CURIOSITY_TOPIC_ID,
        sourceId: "wikipedia",
        sourceName: CURIOSITY_SOURCE_NAME,
        title: item.title || curiosityTitle(parsed.title || ""),
        byline: "",
        publishedAt: item.publishedAt,
        url: item.url,
        excerpt: curiosityExcerpt(stripExcerptChrome(excerptSource)),
        html: localized.html,
        heroImage: localized.heroImage,
        imageUrls: localized.imageUrls,
        wordCount,
        readMinutes: Math.max(1, Math.round(wordCount / WORDS_PER_MINUTE)),
        estimatedBytes: Buffer.byteLength(localized.html, "utf-8") + localized.imageBytes,
        ...(localized.extraBytes ? { extraPhotoBytes: localized.extraBytes } : {}),
      });
    } catch (err) {
      console.warn(`  [curiosity-article-skipped] ${item.title}: ${err.message}`);
    }
  }

  if (articles.length === 0) {
    console.warn("Curiosity: no usable Wikipedia reads this build.");
    return [];
  }

  // Stable sort keeps the Featured Article ahead of On This Day entries that
  // share the same day timestamp.
  articles.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));

  console.log(`Curiosity: ${articles.length} Wikipedia read(s) folded into ${CURIOSITY_TOPIC_ID}.`);
  return articles;
}

/**
 * T22 — fetch, clean and pack one feed, returning its articles plus how many
 * items its freshness cap dropped.
 *
 * Deliberately self-contained: every article and every image inside this feed
 * is handled one after another, so a single publisher is never hit twice at the
 * same moment even though five *different* feeds are in flight.
 */
async function processFeed({ topic, feed }, { config, generatedAt, budgetState }) {
  const articles = [];
  const tally = createTally();
  let staleDropped = 0;
  const minWords = topic.minWords ?? 120;
  // T19b-a: news chapters declare a `maxAgeDays` cap so a quiet feed cannot
  // fill tomorrow's flight with last week's headlines. Evergreen topics
  // resolve to `null` and keep everything.
  const maxAgeDays = resolveMaxAgeDays(topic);
  const maxWidthPx = config.maxImageWidthPx || IMAGE_MAX_WIDTH_PX;
  // Comics and the meme/visuals wall legitimately ship narrow strips, so they
  // keep the old behaviour; every editorial story rejects stretched thumbnails.
  const imageOptions = {
    minWidthPx: isImageOnlyFeed(feed.id) || topic.id === "light" ? 0 : MIN_IMAGE_WIDTH_PX,
    tally,
  };

  console.log(`Fetching [${topic.id}] ${feed.name}...`);

  if (feed.type === "lemmy") {
    try {
      const apiUrl = `${feed.instance}/api/v3/post/list?community_name=${encodeURIComponent(feed.community)}&sort=TopDay&limit=${(feed.maxItems || 6) * 2}`;
      const res = await fetchWithTimeout(apiUrl, { headers: { Accept: "application/json" } });
      const data = await res.json();
      let added = 0;
      for (const entry of data?.posts || []) {
        if (added >= (feed.maxItems || 6)) break;
        const post = entry?.post;
        if (!post || post.nsfw || entry?.community?.nsfw || post.deleted || post.removed) continue;
        tally.dates.push(post.published);
        if (isStaleArticle(post.published, maxAgeDays, generatedAt)) {
          staleDropped += 1;
          logSkip(feed, post.name, `older than ${maxAgeDays}d`, { tally });
          continue;
        }
        const imgUrl = post.url || post.thumbnail_url || "";
        if (!/\.(jpe?g|png|webp|gif)(\?.*)?$/i.test(imgUrl)) continue;
        const saved = await downloadAndCompressImage(imgUrl, maxWidthPx, budgetState, imageOptions);
        if (!saved) continue;
        const cleanTitle = decodeEntities(post.name || "").replace(/\s+/g, " ").trim();
        if (!cleanTitle) continue;
        // A Lemmy post body is Markdown, so a card would otherwise show
        // `[#TextureTuesday](https://…)` verbatim. One pass through the
        // shared cleaner keeps the words and drops the syntax.
        const cleanBody = stripExcerptChrome(
          stripBoilerplateText(decodeEntities(post.body || ""))
        );
        const caption = cleanBody ? `<p>${cleanBody.slice(0, 300)}</p>` : "";
        const html = `<figure><img src="${saved.publicPath}" alt="" loading="lazy" /></figure>${caption}`;
        articles.push({
          id: shortHash(post.ap_id || imgUrl),
          topicId: topic.id,
          sourceId: feed.id,
          sourceName: feed.name,
          ...regionFields(feed),
          title: cleanTitle,
          byline: entry?.creator?.name ? `@${entry.creator.name}` : "",
          publishedAt: post.published || generatedAt,
          url: post.ap_id || imgUrl,
          excerpt: cleanBody ? cleanBody.slice(0, 180).trim() : `${feed.name} visual`,
          html,
          heroImage: saved.publicPath,
          imageUrls: [saved.publicPath],
          wordCount: 15,
          readMinutes: 1,
          estimatedBytes: Buffer.byteLength(html, "utf-8") + saved.bytes,
        });
        added += 1;
      }
    } catch (err) {
      console.warn(`  [feed-skipped] ${feed.name}: ${err.message}`);
      tally.failed = true;
    }
    return { articles, staleDropped, tally };
  }

  try {
    // T11a: every source is parsed by the adapter its `type` names (default
    // `rss`), so an RSS feed and a partner JSON Feed arrive here as the same
    // `RawItem[]` and share one cleaning/image/budget pipeline below.
    const adapterType = resolveAdapterType(feed.type);
    const body = await readSourceBody(feed, adapterType);
    const maxItems = feed.maxItems || 5;
    const items = parseAdaptedFeed(adapterType, body, { maxItems: maxItems + SPARE_FEED_ITEMS });
    tally.dates = items.map((item) => item.publishedAt).filter(Boolean);
    let taken = 0;

    for (const item of items) {
      const link = item.url;
      const title = item.title;
      if (!link || !title) continue;
      if (taken >= maxItems) break;
      // Costs no slot, so the feed's next story takes its place.
      const headlineReason = headlineSkipReason({ title, url: link });
      if (headlineReason) {
        logSkip(feed, title, headlineReason, { tally });
        continue;
      }
      taken += 1;
      // Checked before Readability/image work so a stale story costs nothing.
      if (isStaleArticle(item.publishedAt, maxAgeDays, generatedAt)) {
        staleDropped += 1;
        logSkip(feed, title, `older than ${maxAgeDays}d`, { tally });
        continue;
      }

      const fallbackHtml = item.html;

      // The feed's own subtitle. Kept only for de-duplication and the card
      // excerpt — a full-article description is not a subtitle. Entities are
      // decoded (twice when needed) and Aeon's "Read on Aeon" footer is
      // removed before it can become the preview a traveller sees.
      const dekText = stripExcerptChrome(stripBoilerplateText(decodeEntities(stripTags(item.summary))));

      const skipFullFetch = isImageOnlyFeed(feed.id);
      const { html: extractedHtml, byline, pageFailed } = await extractFullArticle(
        link,
        fallbackHtml,
        skipFullFetch,
        { minWords, tally }
      );
      // P0: strip boilerplate, duplicated leads and dead interactive embeds
      // before DOMPurify and image localization run.
      const cleanHtml = sanitizeHtml(
        cleanArticleHtml(extractedHtml, link, dekText, title),
        link
      );
      let localized = await localizeImages(cleanHtml, link, maxWidthPx, budgetState, {
        ...imageOptions,
        title,
        sourceName: feed.name,
      });
      // A partner that declares a hero (`_preflight.heroImage` or `image`) but
      // ships a text-only body still gets a photo — re-encoded, budgeted and
      // verified by the same pipeline, so nothing new reaches Cache Storage.
      if (localized.imageUrls.length === 0 && item.imageUrl) {
        const saved = await downloadAndCompressImage(
          item.imageUrl,
          maxWidthPx,
          budgetState,
          imageOptions
        );
        if (saved) {
          localized = {
            html: `<figure><img src="${saved.publicPath}" alt="" loading="lazy" /></figure>${localized.html}`,
            heroImage: saved.publicPath,
            imageUrls: [saved.publicPath],
            imageBytes: saved.bytes,
          };
        }
      }
      // An image-only feed whose declared enclosure failed (or changed shape)
      // still gets one more chance from its own page's `og:image`. So does a feed
      // marked `pagePhoto`: it names no photo, but its pages do. Not for every
      // feed, because many sites put their logo there.
      if (localized.imageUrls.length === 0 && (isImageOnlyFeed(feed.id) || feed.pagePhoto)) {
        const pageHeroUrl = await extractPageHeroImage(link);
        if (pageHeroUrl && pageHeroUrl !== item.imageUrl) {
          const saved = await downloadAndCompressImage(
            pageHeroUrl,
            maxWidthPx,
            budgetState,
            imageOptions
          );
          if (saved) {
            localized = {
              html: `<figure><img src="${saved.publicPath}" alt="" loading="lazy" /></figure>${localized.html}`,
              heroImage: saved.publicPath,
              imageUrls: [saved.publicPath],
              imageBytes: saved.bytes,
            };
          }
        }
      }

      const plainText = stripExcerptChrome(
        stripBoilerplateText(decodeEntities(stripTags(localized.html)))
      );
      const wordCount = plainText.split(/\s+/).filter(Boolean).length;
      // An image-only story with no picture is nothing at all: NASA's caption is
      // long enough to pass the word floor, so it used to publish as an empty
      // card. Dropped here, after every image path (body + declared hero) ran.
      if (shouldDropImageOnlyStory(feed.id, localized.imageUrls)) {
        console.warn(`  [image-only-drop] ${title}: no localized picture`);
        countSkip(tally, "no photo");
        continue;
      }
      const hasComicImage = isImageOnlyFeed(feed.id) && localized.imageUrls.length > 0;
      if (hasComicImage) {
        const caption = item.titleAttribute;
        if (caption) {
          localized.html += `<p class="xkcd-caption"><em>${caption}</em></p>`;
        }
      }
      const skipReason = storySkipReason({
        title,
        html: localized.html,
        text: plainText,
        wordCount,
        minWords,
        photoCount: localized.imageUrls.length,
        isNavDump: looksLikeNavDump(localized.html, plainText),
        isComic: hasComicImage,
      });
      if (skipReason) {
        logSkip(feed, title, skipReason, { tally, words: wordCount, pageFailed });
        continue;
      }

      // A short feed subtitle makes a better card preview than the first 220
      // characters of the body (which would repeat paragraph 1 verbatim).
      const excerptSource =
        dekText.length >= 40 && dekText.length <= 300 ? dekText : plainText;

      const readMinutes = Math.max(1, Math.round(wordCount / WORDS_PER_MINUTE));
      const publishedRaw = item.publishedAt || generatedAt;
      const publishedAt = Number.isNaN(Date.parse(publishedRaw))
        ? generatedAt
        : new Date(publishedRaw).toISOString();

      // A comic's strip *is* the story, so the first packed picture is always
      // its card thumbnail; every other feed keeps the verified hero.
      const heroImage = comicHeroImage(feed.id, localized.imageUrls, localized.heroImage);

      articles.push({
        id: shortHash(link),
        topicId: topic.id,
        sourceId: feed.id,
        sourceName: feed.name,
        ...regionFields(feed),
        title,
        byline: normalizeBylineText(byline || item.byline || ""),
        publishedAt,
        url: link,
        excerpt: clampExcerpt(excerptSource, 220),
        html: localized.html,
        heroImage,
        imageUrls: localized.imageUrls,
        wordCount,
        readMinutes,
        estimatedBytes: Buffer.byteLength(localized.html, "utf-8") + localized.imageBytes,
        ...(localized.extraBytes ? { extraPhotoBytes: localized.extraBytes } : {}),
      });
    }
  } catch (err) {
    console.warn(`  [feed-skipped] ${feed.name}: ${err.message}`);
    tally.failed = true;
  }

  return { articles, staleDropped, tally };
}

/**
 * Pick the chapter's index teasers.
 *
 * A chapter with no regional publishers keeps its two illustrated-newest
 * teasers. Once regional feeds are present, one teaser per distinct region
 * (plus one unscoped/global teaser) is emitted instead, so every traveller has a
 * valid peek on `#preflight`: a Global visitor can never be offered an India-only
 * story, while an India visitor still sees The Hindu beside global news. Within
 * each lane an illustrated story wins over a text-only one.
 */
function sampleArticlesOf(articles) {
  const illustrated = articles.filter((article) => Boolean(article.heroImage));
  const textOnly = articles.filter((article) => !article.heroImage);
  const preferred = [...illustrated, ...textOnly];

  const regionsPresent = new Set();
  for (const article of articles) {
    for (const code of article.regions ?? []) {
      if (code && code !== "global") regionsPresent.add(code);
    }
  }

  // No regional feeds: keep the pre-existing two illustrated-newest teasers.
  if (regionsPresent.size === 0) return preferred.slice(0, 2);

  const lanes = ["global", ...REGION_CODES.filter((code) => regionsPresent.has(code))];
  const picked = [];
  const seen = new Set();

  for (const lane of lanes) {
    const match = preferred.find((article) => {
      if (seen.has(article.id)) return false;

      const tags = Array.isArray(article.regions) ? article.regions : [];
      const isGlobal = tags.length === 0 || tags.includes("global");
      return lane === "global" ? isGlobal : tags.includes(lane);
    });

    if (!match) continue;
    picked.push(match);
    seen.add(match.id);
  }

  return picked;
}

async function main() {
  const config = JSON.parse(await fs.readFile(FEEDS_FILE, "utf-8"));
  // Read before the wipe: a shared link to a story that is about to leave the
  // catalog still needs its headline and the publisher's address.
  const previous = await readKnownStories(DATA_DIR);
  const feedStats = await readFeedStats(DATA_DIR);
  await fs.rm(DATA_DIR, { recursive: true, force: true });
  await fs.mkdir(TOPICS_DIR, { recursive: true });
  await fs.mkdir(IMG_DIR, { recursive: true });

  // T22 — one budget object, now safe for concurrent lanes: `pending` dedupes
  // an in-flight download and `reserveBudget()` moves bytes synchronously.
  const budgetState = createBudgetState((config.maxTotalImageMB || 38) * 1024 * 1024);

  const generatedAt = new Date().toISOString();

  // Issue fix — the photo gallery is built FIRST.
  //
  // It used to run after ~320 expanded feed stories, whose images could eat the
  // whole `maxTotalImageMB` budget, leaving Wikimedia's 18 Photo Gallery entries
  // with nothing to download (a silently empty gallery). The gallery is small
  // and finite, so it is paid for before the open-ended article budget starts.
  const galleryEntries = await buildGallery({
    generatedAt,
    maxWidthPx: config.maxImageWidthPx || IMAGE_MAX_WIDTH_PX,
    budgetState,
  });

  // T22 — every `(topic, feed)` pair goes into one 5-wide pool. Different
  // feeds run concurrently; the articles and images inside a single feed stay
  // sequential, so no publisher is ever hit twice at the same moment.
  const feedJobs = flattenFeedJobs(config.topics);
  const feedResults = await runPool(
    feedJobs,
    async (job) => {
      try {
        return await processFeed(job, { config, generatedAt, budgetState });
      } catch (err) {
        // One broken feed must never cost the whole edition.
        console.warn(`  [feed-skipped] ${job.feed.name}: ${err.message}`);
        return { articles: [], staleDropped: 0, tally: { ...createTally(), failed: true } };
      }
    },
    FEED_CONCURRENCY
  );

  // Deterministic output: bucket each feed's stories into its parent topic,
  // sort each chapter newest-first, and write `topicIndex` in the exact
  // `feeds.json` topic order.
  const { buckets, stale } = collectTopicArticles(config.topics, feedJobs, feedResults);

  // Issue — Wikipedia's evergreen reads are folded into **Light & Fun** instead
  // of advertising a twelfth "Curiosity" pill. They stay ordinary articles (same
  // extraction, sanitising, WebP and region metadata), so the reader, search and
  // offline storage need no special case; only the topic they belong to changes.
  const curiosityArticles = await buildCuriosity({
    generatedAt,
    settings: config.curiosity,
    maxWidthPx: config.maxImageWidthPx || IMAGE_MAX_WIDTH_PX,
    budgetState,
  });

  const topicIndex = [];
  /** Issue — one or two teaser stories per chapter, embedded in `index.json`. */
  const sampleIndex = [];
  let totalArticles = 0;
  for (const topic of config.topics) {
    let topicArticles = sortNewestFirst(buckets.get(topic.id) ?? []);
    if (topic.id === CURIOSITY_TOPIC_ID && curiosityArticles.length > 0) {
      topicArticles = sortNewestFirst([...topicArticles, ...curiosityArticles]);
    }
    const staleDropped = stale.get(topic.id) ?? 0;
    const maxAgeDays = resolveMaxAgeDays(topic);

    if (staleDropped > 0) {
      console.log(`  [stale] ${topic.id}: dropped ${staleDropped} item(s) older than ${maxAgeDays}d.`);
    }

    const topicPayload = {
      generatedAt,
      topic: { id: topic.id, name: topic.name },
      articles: topicArticles,
    };
    const topicFileRel = `./data/topics/${topic.id}.json`;
    await fs.writeFile(
      path.join(TOPICS_DIR, `${topic.id}.json`),
      JSON.stringify(topicPayload),
      "utf-8"
    );

    const stats = summariseTopicStats(topicArticles);
    topicIndex.push({
      id: topic.id,
      name: topic.name,
      articleCount: stats.articleCount,
      wordCount: stats.wordCount,
      estimatedBytes: stats.estimatedBytes,
      extraPhotoBytes: stats.extraPhotoBytes,
      regions: stats.regions,
      file: topicFileRel,
    });

    // The boarding card's preview paints these without reading the chapter file,
    // so a cold `#preflight` mount makes zero `/data/topics/*.json` requests.
    // A chapter with regional feeds ships one teaser per region plus one global
    // teaser (still illustrated-first), so every visitor has a matching peek.
    sampleIndex.push(
      ...sampleArticlesOf(topicArticles).map((article) => ({
        id: article.id,
        topicId: topic.id,
        sourceName: article.sourceName,
        title: article.title,
        excerpt: article.excerpt ?? "",
        readMinutes:
          Number.isFinite(article.readMinutes) && article.readMinutes > 0
            ? article.readMinutes
            : Math.max(1, Math.round((article.wordCount ?? 0) / 220)),
        // Issue — region-aware peek: carry the teaser's own feed regions so the
        // boarding card can filter it exactly like a packed story.
        ...(Array.isArray(article.regions) && article.regions.length > 0
          ? { regions: article.regions }
          : {}),
        // Issue — peek-card thumbnails: the photo path rides in the index so
        // `#preflight` paints a picture without reading the chapter file.
        ...(article.heroImage ? { heroImage: article.heroImage } : {}),
      }))
    );

    totalArticles += topicArticles.length;
  }

  const indexPayload = {
    version: 2,
    generatedAt,
    totalArticles,
    totalImagesBytes: budgetState.usedBytes,
    // T9a: advertised so the packer only asks for the gallery when a build
    // actually shipped one — an absent file must never 404 inside a pack.
    gallery: { file: "./data/gallery.json", count: galleryEntries.length },
    samples: sampleIndex,
    topics: topicIndex,
  };

  await fs.writeFile(INDEX_FILE, JSON.stringify(indexPayload, null, 2), "utf-8");
  await writePastStories(DATA_DIR, previous);
  try {
    const results = feedJobs.map(({ topic, feed }, index) => ({
      key: `${topic.id}/${feed.id}`,
      tally: feedResults[index].tally,
      articles: feedResults[index].articles,
    }));
    await writeFeedStats(DATA_DIR, recordBuild(feedStats, results));
  } catch (err) {
    // Statistics are only for the weekly report; the edition ships regardless.
    console.warn(`  [feed-stats] not saved: ${err.message}`);
  }
  console.log(
    `Done: ${totalArticles} articles across ${topicIndex.length} topics, ${(budgetState.usedBytes / (1024 * 1024)).toFixed(2)} MB images.`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

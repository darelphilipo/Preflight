import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { XMLParser } from "fast-xml-parser";
import { JSDOM } from "jsdom";
import { Readability } from "@mozilla/readability";
import createDOMPurify from "dompurify";
import sharp from "sharp";

const ROOT = process.cwd();
const FEEDS_FILE = path.join(ROOT, "feeds.json");
const DATA_DIR = path.join(ROOT, "public", "data");
const IMG_DIR = path.join(DATA_DIR, "images");
const CATALOG_FILE = path.join(DATA_DIR, "catalog.json");

const USER_AGENT = "PreflightRSSBot/1.0 (+https://github.com/darelphilipo/preflight)";
const FETCH_TIMEOUT_MS = 12000;
const WORDS_PER_MINUTE = 220;

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  trimValues: true,
});

function shortHash(input) {
  return crypto.createHash("sha256").update(String(input)).digest("hex").slice(0, 12);
}

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "text/html,application/xhtml+xml,application/xml,image/*;q=0.9,*/*;q=0.8",
        ...(options.headers || {}),
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res;
  } finally {
    clearTimeout(timer);
  }
}

function asArray(val) {
  if (!val) return [];
  return Array.isArray(val) ? val : [val];
}

function extractText(val) {
  if (!val) return "";
  if (typeof val === "string") return val;
  if (typeof val === "object") return val["#text"] || val["@_href"] || "";
  return String(val);
}

function extractLink(item) {
  if (typeof item.link === "string") return item.link;
  const links = asArray(item.link);
  const alt = links.find((l) => l?.["@_rel"] === "alternate" && l?.["@_href"]);
  if (alt) return alt["@_href"];
  const first = links.find((l) => l?.["@_href"]);
  return first ? first["@_href"] : "";
}

function stripTags(html) {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function sanitizeHtml(rawHtml, baseUrl) {
  const dom = new JSDOM(`<!doctype html><html><body>${rawHtml}</body></html>`, { url: baseUrl });
  const DOMPurify = createDOMPurify(dom.window);
  const clean = DOMPurify.sanitize(dom.window.document.body.innerHTML, {
    FORBID_TAGS: ["script", "style", "iframe", "form", "input", "button", "noscript"],
    FORBID_ATTR: ["style", "onclick", "onerror", "onload"],
  });
  return clean;
}

async function extractFullArticle(url, fallbackHtml) {
  const fallbackWords = stripTags(fallbackHtml || "").split(/\s+/).filter(Boolean).length;
  if (fallbackWords >= 200) {
    return { html: fallbackHtml, byline: "" };
  }
  try {
    const res = await fetchWithTimeout(url);
    const pageHtml = await res.text();
    const dom = new JSDOM(pageHtml, { url });
    const reader = new Readability(dom.window.document);
    const parsed = reader.parse();
    if (parsed?.content && stripTags(parsed.content).length > stripTags(fallbackHtml || "").length) {
      return { html: parsed.content, byline: parsed.byline || "" };
    }
  } catch (err) {
    console.warn(`  [readability-fallback] ${url}: ${err.message}`);
  }
  return { html: fallbackHtml || "", byline: "" };
}

async function downloadAndCompressImage(imgUrl, maxWidthPx, budgetState) {
  if (!imgUrl || imgUrl.startsWith("data:")) return null;
  if (budgetState.usedBytes >= budgetState.maxBytes) return null;

  const hash = shortHash(imgUrl);
  const filename = `${hash}.webp`;
  const diskPath = path.join(IMG_DIR, filename);
  const publicPath = `./data/images/${filename}`;

  if (budgetState.seen.has(hash)) {
    return { publicPath, bytes: budgetState.seen.get(hash) };
  }

  try {
    const res = await fetchWithTimeout(imgUrl);
    const contentType = res.headers.get("content-type") || "";
    if (!contentType.startsWith("image/") || contentType.includes("svg")) return null;

    const rawBuf = Buffer.from(await res.arrayBuffer());
    if (rawBuf.byteLength < 1024) return null; // skip 1x1 tracking pixels

    const outBuf = await sharp(rawBuf)
      .rotate()
      .resize({ width: maxWidthPx, withoutEnlargement: true })
      .webp({ quality: 75 })
      .toBuffer();

    if (budgetState.usedBytes + outBuf.byteLength > budgetState.maxBytes) return null;

    await fs.writeFile(diskPath, outBuf);
    budgetState.usedBytes += outBuf.byteLength;
    budgetState.seen.set(hash, outBuf.byteLength);
    return { publicPath, bytes: outBuf.byteLength };
  } catch {
    return null;
  }
}

async function localizeImages(cleanHtml, articleUrl, maxWidthPx, budgetState) {
  const dom = new JSDOM(`<!doctype html><html><body>${cleanHtml}</body></html>`, { url: articleUrl });
  const imgs = Array.from(dom.window.document.querySelectorAll("img"));
  const imageUrls = [];
  let imageBytes = 0;

  for (const img of imgs.slice(0, 6)) {
    const rawSrc = img.getAttribute("src") || img.getAttribute("data-src");
    if (!rawSrc) {
      img.remove();
      continue;
    }
    let resolved;
    try {
      resolved = new URL(rawSrc, articleUrl).toString();
    } catch {
      img.remove();
      continue;
    }
    const saved = await downloadAndCompressImage(resolved, maxWidthPx, budgetState);
    if (!saved) {
      img.remove();
      continue;
    }
    img.setAttribute("src", saved.publicPath);
    img.removeAttribute("srcset");
    img.removeAttribute("sizes");
    img.setAttribute("loading", "lazy");
    imageUrls.push(saved.publicPath);
    imageBytes += saved.bytes;
  }

  for (const extra of imgs.slice(6)) {
    extra.remove();
  }

  return {
    html: dom.window.document.body.innerHTML,
    heroImage: imageUrls[0] || null,
    imageUrls,
    imageBytes,
  };
}

async function main() {
  const config = JSON.parse(await fs.readFile(FEEDS_FILE, "utf-8"));
  await fs.rm(IMG_DIR, { recursive: true, force: true });
  await fs.mkdir(IMG_DIR, { recursive: true });

  const budgetState = {
    maxBytes: (config.maxTotalImageMB || 35) * 1024 * 1024,
    usedBytes: 0,
    seen: new Map(),
  };

  const articles = [];
  const topicSummaries = [];

  for (const topic of config.topics) {
    let topicCount = 0;
    for (const feed of topic.feeds) {
      console.log(`Fetching [${topic.id}] ${feed.name}...`);
      try {
        const res = await fetchWithTimeout(feed.url);
        const xml = await res.text();
        const parsed = xmlParser.parse(xml);
        const rawItems = parsed?.rss?.channel?.item || parsed?.feed?.entry || [];
        const items = asArray(rawItems).slice(0, feed.maxItems || 5);

        for (const item of items) {
          const link = extractLink(item);
          const title = extractText(item.title).trim();
          if (!link || !title) continue;

          const fallbackHtml =
            extractText(item["content:encoded"]) ||
            extractText(item.content) ||
            extractText(item.description) ||
            extractText(item.summary);

          const { html: extractedHtml, byline } = await extractFullArticle(link, fallbackHtml);
          const cleanHtml = sanitizeHtml(extractedHtml, link);
          const localized = await localizeImages(
            cleanHtml,
            link,
            config.maxImageWidthPx || 800,
            budgetState
          );

          const plainText = stripTags(localized.html);
          const wordCount = plainText.split(/\s+/).filter(Boolean).length;
          if (wordCount < 60) continue;

          const readMinutes = Math.max(1, Math.round(wordCount / WORDS_PER_MINUTE));
          const publishedRaw = item.pubDate || item.published || item.updated || new Date().toISOString();
          const publishedAt = Number.isNaN(Date.parse(publishedRaw))
            ? new Date().toISOString()
            : new Date(publishedRaw).toISOString();

          articles.push({
            id: shortHash(link),
            topicId: topic.id,
            sourceId: feed.id,
            sourceName: feed.name,
            title,
            byline: byline || extractText(item["dc:creator"]) || extractText(item.author?.name) || "",
            publishedAt,
            url: link,
            excerpt: plainText.slice(0, 220).trim() + (plainText.length > 220 ? "..." : ""),
            html: localized.html,
            heroImage: localized.heroImage,
            imageUrls: localized.imageUrls,
            wordCount,
            readMinutes,
            estimatedBytes: Buffer.byteLength(localized.html, "utf-8") + localized.imageBytes,
          });
          topicCount += 1;
        }
      } catch (err) {
        console.warn(`  [feed-skipped] ${feed.name}: ${err.message}`);
      }
    }
    topicSummaries.push({ id: topic.id, name: topic.name, articleCount: topicCount });
  }

  articles.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));

  const catalog = {
    generatedAt: new Date().toISOString(),
    totalImagesBytes: budgetState.usedBytes,
    topics: topicSummaries,
    articles,
  };

  await fs.writeFile(CATALOG_FILE, JSON.stringify(catalog, null, 2), "utf-8");
  console.log(
    `Done: ${articles.length} articles, ${(budgetState.usedBytes / (1024 * 1024)).toFixed(2)} MB images.`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

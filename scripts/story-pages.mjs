/**
 * One small page per story, so a shared link shows that story's headline and
 * photo in WhatsApp and opens it in the app.
 *
 * Runs after `vite build` (never before: Workbox must not precache the pages).
 * Each `dist/s/<id>/index.html` is the app shell with its own preview tags, and
 * `story.json` beside it holds the story the app opens. The pages are `noindex`,
 * because they repeat the publisher's article.
 *
 * Stories that left the catalog keep a page with the headline and the original
 * link for `PAST_STORY_DAYS`, remembered in `public/data/past-stories.json`.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SITE = "https://pre-flight.in";
export const PAST_STORY_DAYS = 30;
/** Two files each: stays far below Cloudflare Pages' 20,000 files per deploy. */
export const MAX_PAST_STORIES = 4000;

const DAY_MS = 24 * 60 * 60 * 1000;
const STORY_ID = /^[a-z0-9][a-z0-9-]{0,63}$/i;
/** 1.91:1, the shape chat apps crop to; no wider than the packed photos. */
const CARD = { width: 840, height: 440 };

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, "utf-8"));
  } catch {
    return null;
  }
}

/** Every current story as `{ article, topicName }`, one per id. */
export async function readCatalogStories(dataDir) {
  const dir = path.join(dataDir, "topics");
  const files = (await fs.readdir(dir).catch(() => [])).filter((f) => f.endsWith(".json"));
  const stories = new Map();
  for (const file of files.sort()) {
    const payload = await readJson(path.join(dir, file));
    for (const article of payload?.articles ?? []) {
      if (!STORY_ID.test(article?.id ?? "") || !article.title || stories.has(article.id)) continue;
      stories.set(article.id, { article, topicName: payload.topic?.name ?? "" });
    }
  }
  return stories;
}

async function readPastStories(dataDir) {
  const list = (await readJson(path.join(dataDir, "past-stories.json")))?.stories;
  return Array.isArray(list) ? list.filter((s) => STORY_ID.test(s?.id ?? "")) : [];
}

/** The stories a new catalog build has to remember: current ones and past ones. */
export async function readKnownStories(dataDir, now = Date.now()) {
  const current = [...(await readCatalogStories(dataDir)).values()].map(({ article }) => ({
    id: article.id,
    title: article.title,
    sourceName: article.sourceName ?? "",
    url: article.url ?? "",
    lastSeen: now,
  }));
  return [...current, ...(await readPastStories(dataDir))];
}

/** Known stories that are not in the new catalog, newest first and capped. */
export function selectPastStories(known, currentIds, now = Date.now()) {
  const past = new Map();
  for (const story of known) {
    if (currentIds.has(story.id) || past.has(story.id)) continue;
    if (!(now - story.lastSeen < PAST_STORY_DAYS * DAY_MS)) continue;
    past.set(story.id, story);
  }
  return [...past.values()].sort((a, b) => b.lastSeen - a.lastSeen).slice(0, MAX_PAST_STORIES);
}

export async function writePastStories(dataDir, known, now = Date.now()) {
  const current = new Set((await readCatalogStories(dataDir)).keys());
  const stories = selectPastStories(known, current, now);
  await fs.writeFile(path.join(dataDir, "past-stories.json"), JSON.stringify({ stories }), "utf-8");
  return stories.length;
}

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function shorten(text, max) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max).replace(/\s+\S*$/, "")}…`;
}

function webUrl(value) {
  return /^https?:\/\//i.test(value ?? "") ? value : null;
}

/** The app shell with this story's preview tags in place of the home page's. */
export function renderStoryPage(shell, story) {
  const title = escapeHtml(shorten(story.title, 200));
  const source = story.sourceName ? `From ${story.sourceName}. ` : "";
  const description = escapeHtml(
    shorten(`${source}${story.excerpt || "Read it free on Preflight, with no ads or sign-up."}`, 200)
  );
  const url = `${SITE}/s/${story.id}/`;
  const image = story.card ? `${url}card.jpg` : `${SITE}/og-image.png`;
  const size = story.card ? CARD : { width: 1200, height: 630 };
  const original = webUrl(story.url);
  const link = original
    ? `<p><a href="${escapeHtml(original)}">Read the original${story.sourceName ? ` at ${escapeHtml(story.sourceName)}` : ""}</a></p>`
    : "";

  const head = `<title>${title}</title>
    <meta name="description" content="${description}" />
    <meta name="robots" content="noindex" />
    <meta property="og:type" content="article" />
    <meta property="og:site_name" content="Preflight" />
    <meta property="og:title" content="${title}" />
    <meta property="og:description" content="${description}" />
    <meta property="og:url" content="${url}" />
    <meta property="og:image" content="${image}" />
    <meta property="og:image:width" content="${size.width}" />
    <meta property="og:image:height" content="${size.height}" />
    <meta property="og:image:alt" content="${title}" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${title}" />
    <meta name="twitter:description" content="${description}" />
    <meta name="twitter:image" content="${image}" />`;

  // Function replacements: a headline may contain `$&` and similar.
  return shell
    .replace(/\s*<meta\s+(?:name="(?:description|robots|twitter:[^"]*)"|property="og:[^"]*")[^>]*>/g, "")
    .replace(/\s*<link rel="canonical"[^>]*>/, "")
    .replace(/\s*<script type="application\/ld\+json">[\s\S]*?<\/script>/, "")
    .replace(/<title>[\s\S]*?<\/title>/, () => head)
    .replace(/<noscript>[\s\S]*?<\/noscript>/, () => `<noscript><h1>${title}</h1>${link}</noscript>`);
}

/** Chat apps are fussy about WebP, so the preview photo ships as a JPEG. */
async function writeCard(sharp, article, dataDir, outDir) {
  const photo = article.heroImage || article.imageUrls?.[0] || "";
  const name = /(?:^|\/)data\/images\/([^/?#]+)$/.exec(photo)?.[1];
  if (!name) return false;
  try {
    await sharp(path.join(dataDir, "images", name))
      .flatten({ background: "#ffffff" })
      .resize({ ...CARD, fit: "cover", position: "attention" })
      .jpeg({ quality: 74, mozjpeg: true })
      .toFile(path.join(outDir, "card.jpg"));
    return true;
  } catch {
    return false;
  }
}

export async function buildStoryPages({ distDir, dataDir }) {
  const shell = await fs.readFile(path.join(distDir, "index.html"), "utf-8");
  const root = path.join(distDir, "s");
  await fs.rm(root, { recursive: true, force: true });

  const current = await readCatalogStories(dataDir);
  const past = selectPastStories(await readPastStories(dataDir), new Set(current.keys()));
  const sharp = current.size > 0 ? (await import("sharp")).default : null;
  let cards = 0;

  const write = async (id, page, data) => {
    const dir = path.join(root, id);
    await fs.writeFile(path.join(dir, "index.html"), page, "utf-8");
    await fs.writeFile(path.join(dir, "story.json"), JSON.stringify(data), "utf-8");
  };

  const queue = [...current.values()];
  const worker = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { article, topicName } = next;
      const dir = path.join(root, article.id);
      await fs.mkdir(dir, { recursive: true });
      const card = await writeCard(sharp, article, dataDir, dir);
      if (card) cards += 1;
      await write(article.id, renderStoryPage(shell, { ...article, card }), { topicName, article });
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));

  for (const { id, title, sourceName, url } of past) {
    await fs.mkdir(path.join(root, id), { recursive: true });
    await write(id, renderStoryPage(shell, { id, title, sourceName, url }), {
      gone: true,
      title,
      sourceName,
      url,
    });
  }

  return { current: current.size, cards, past: past.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const counts = await buildStoryPages({
    distDir: path.join(root, "dist"),
    dataDir: path.join(root, "public", "data"),
  });
  console.log(
    `Story pages: ${counts.current} current (${counts.cards} with a photo), ${counts.past} past.`
  );
}

import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { readFeedStats, recordFilterDrops, writeFeedStats } from "./feed-stats.mjs";
import { findOfflineValueSignals, findPromoSignals, lastWords, toPlainText } from "./promo-patterns.mjs";

const DATA_DIR = path.resolve("public/data");
const TOPICS_DIR = path.join(DATA_DIR, "topics");
const INDEX_FILE = path.join(DATA_DIR, "index.json");

const MODEL = process.env.FILTER_MODEL || "opencode/deepseek-v4.1-flash-free";
/**
 * Feeds whose whole chapter is trusted already: Wikipedia's evergreen reads
 * (folded into Light & Fun) never carry the promos this filter hunts for.
 */
const SKIP_SOURCE_IDS = new Set(["wikipedia"]);
const COMIC_FEEDS = new Set([
  "xkcd",
  "smbc",
  "existential-comics",
  "poorly-drawn-lines",
  "war-and-peas",
]);
const OBVIOUS_PROMO_RE =
  /\b(store is back|end-of-year fundraiser|annual fundraiser|last order dates|holiday shipping|merch store|shirts,\s*stickers,\s*and posters)\b/i;

const MAX_DROP_SHARE_PER_TOPIC = 0.15;
const MAX_TOTAL_DROPS = 20;

async function readJson(file) {
  return JSON.parse(await fs.readFile(file, "utf-8"));
}

function extractJson(text) {
  const cleaned = String(text || "").replace(/\x1B\[[0-9;]*m/g, "").trim();
  const matches = cleaned.match(/\{[\s\S]*?"drops"\s*:\s*\[[\s\S]*?\][\s\S]*?\}/g);
  if (!matches || matches.length === 0) throw new Error("No drops JSON object in CLI output");
  return JSON.parse(matches[matches.length - 1]);
}

function callOpencodeCli(candidates) {
  const prompt =
    "Do NOT read or edit any files and do NOT run any tools. " +
    "You are an editorial quality filter for an offline reading magazine. " +
    "Review the JSON list of article metadata below (each item carries a `closing` field: the last ~60 words of the body) and identify ONLY unmistakable non-article junk: " +
    "publisher fundraisers, merch/shop/holiday shipping announcements, affiliate deal roundups, " +
    "closing sales or paid-coaching pitches appended to an otherwise normal post (paid academy, workshop or course funnels), " +
    "podcast-only promos with no written story, broken comic posts where hasImage is false, or garbled/broken stubs. " +
    "NEVER drop real news, essays, analysis, culture, science, or opinion articles. " +
    'Reply with strict JSON ONLY and nothing else: {"drops":[{"id":"...","reason":"3-5 word reason"}]}. ' +
    'If nothing should be dropped, reply: {"drops":[]}.\n\n' +
    JSON.stringify(candidates);

  const stdout = execFileSync("opencode", ["run", "--model", MODEL, prompt], {
    encoding: "utf-8",
    timeout: 75_000,
    maxBuffer: 4 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const parsed = extractJson(stdout);
  return Array.isArray(parsed?.drops) ? parsed.drops : [];
}

async function main() {
  const index = await readJson(INDEX_FILE);
  const candidates = [];
  const topicPayloads = new Map();
  const dropMap = new Map();

  for (const t of index.topics) {
    const file = path.join(TOPICS_DIR, `${t.id}.json`);
    const payload = await readJson(file);
    topicPayloads.set(t.id, { file, payload });
    for (const a of payload.articles ?? []) {
      if (SKIP_SOURCE_IDS.has(a.sourceId)) continue;
      const hasImage = Boolean(a.heroImage || (a.imageUrls && a.imageUrls.length));
      if (COMIC_FEEDS.has(a.sourceId) && !hasImage) {
        dropMap.set(a.id, "broken comic (no image)");
        continue;
      }
      if (OBVIOUS_PROMO_RE.test(`${a.title || ""} ${a.excerpt || ""}`)) {
        dropMap.set(a.id, "obvious store/fundraiser promo");
        continue;
      }

      // Issue fix — offline-useless shapes. A link-dump roundup is 14 dead
      // links in airplane mode, and a poll/trailer post asks for a connection
      // it will never have. Deterministic, so the unit gate can prove it.
      const offlineSignals = findOfflineValueSignals({
        title: a.title,
        html: a.html || a.excerpt || "",
        wordCount: a.wordCount,
      });
      if (offlineSignals.length > 0) {
        dropMap.set(a.id, `offline-useless: ${offlineSignals[0].label}`.slice(0, 60));
        continue;
      }

      // Tier 1 — the full stripped body, not just the card text. Flagship feeds
      // bury a paid-academy or workshop pitch in the closing paragraphs, where
      // the headline and excerpt never show it.
      const plainText = toPlainText(a.html || a.excerpt || "");
      const promoSignals = findPromoSignals(plainText);
      if (promoSignals.length > 0) {
        dropMap.set(a.id, `promo CTA: ${promoSignals[0].label}`.slice(0, 60));
        continue;
      }

      candidates.push({
        id: a.id,
        topic: t.id,
        source: a.sourceName || a.sourceId,
        title: (a.title || "").slice(0, 120),
        excerpt: (a.excerpt || "").slice(0, 140),
        // Tier 1 keeps the LLM pass lean: a closing sales pitch lives in the
        // last paragraph, so only the tail travels with the metadata.
        closing: lastWords(plainText),
        hasImage,
      });
    }
  }

  let usedModel = "deterministic-only";
  if (process.env.OPENCODE_KEY && candidates.length > 0) {
    try {
      const aiDrops = callOpencodeCli(candidates);
      usedModel = MODEL;
      if (aiDrops.length <= MAX_TOTAL_DROPS) {
        for (const d of aiDrops) {
          if (d && typeof d.id === "string" && !dropMap.has(d.id)) {
            dropMap.set(d.id, String(d.reason || "promo/junk").slice(0, 60));
          }
        }
      } else {
        console.warn(`[filter-promos] ${MODEL} tried to drop ${aiDrops.length} items (> ${MAX_TOTAL_DROPS}) — ignoring LLM drops.`);
      }
    } catch (err) {
      console.warn(`[filter-promos] OpenCode CLI failed (${err?.message || err}) — keeping deterministic drops only.`);
    }
  }

  const droppedLog = [];
  const statsDrops = [];
  for (const [topicId, { file, payload }] of topicPayloads.entries()) {
    const orig = payload.articles ?? [];
    const toDrop = orig.filter((a) => dropMap.has(a.id));
    if (toDrop.length === 0) continue;

    if (toDrop.length / Math.max(orig.length, 1) > MAX_DROP_SHARE_PER_TOPIC || orig.length - toDrop.length < 1) {
      console.warn(`[filter-promos] Skipping ${topicId}: ${toDrop.length}/${orig.length} exceeds 15% cap.`);
      continue;
    }

    payload.articles = orig.filter((a) => !dropMap.has(a.id));
    await fs.writeFile(file, JSON.stringify(payload), "utf-8");

    const idxTopic = index.topics.find((t) => t.id === topicId);
    if (idxTopic) {
      idxTopic.articleCount = payload.articles.length;
      idxTopic.estimatedBytes = payload.articles.reduce((s, a) => s + (a.estimatedBytes || 0), 0);
      idxTopic.extraPhotoBytes = payload.articles.reduce((s, a) => s + (a.extraPhotoBytes || 0), 0);
    }
    for (const a of toDrop) {
      droppedLog.push({ topicId, source: a.sourceName, title: a.title, reason: dropMap.get(a.id) });
      statsDrops.push({ key: `${topicId}/${a.sourceId}`, reason: dropMap.get(a.id), article: a });
    }
  }

  if (droppedLog.length > 0) {
    index.totalArticles = index.topics.reduce((s, t) => s + (t.articleCount || 0), 0);
    await fs.writeFile(INDEX_FILE, JSON.stringify(index, null, 2), "utf-8");
    try {
      await writeFeedStats(DATA_DIR, recordFilterDrops(await readFeedStats(DATA_DIR), statsDrops));
    } catch (err) {
      console.warn(`[filter-promos] feed statistics not saved: ${err.message}`);
    }
  }

  const summary = [
    `### Promo & Junk Filter (${usedModel})`,
    droppedLog.length === 0
      ? `- Dropped **0** articles (${candidates.length} checked).`
      : `- Dropped **${droppedLog.length}** article(s):\n` +
        droppedLog.map((d) => `  - \`${d.topicId}\` **${d.source}** — ${d.title} _(${d.reason})_`).join("\n"),
  ].join("\n");

  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, "\n" + summary + "\n", "utf-8");
  }
}

main().catch((err) => {
  console.warn(`[filter-promos] Failing open after error: ${err?.message || err}`);
});

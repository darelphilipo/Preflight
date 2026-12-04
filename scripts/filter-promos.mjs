import fs from "node:fs/promises";
import path from "node:path";

const DATA_DIR = path.resolve("public/data");
const TOPICS_DIR = path.join(DATA_DIR, "topics");
const INDEX_FILE = path.join(DATA_DIR, "index.json");

const API_URL = process.env.OPENCODE_ZEN_URL || "https://opencode.ai/zen/v1/chat/completions";
const MODEL = process.env.FILTER_MODEL || "deepseek-v4.1-flash-free";
const SKIP_TOPICS = new Set(["curiosity"]);
const MAX_DROP_SHARE_PER_TOPIC = 0.15;
const MAX_TOTAL_DROPS = 20;

async function readJson(file) {
  return JSON.parse(await fs.readFile(file, "utf-8"));
}

function extractJson(text) {
  const cleaned = String(text || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("No JSON object in model response");
  return JSON.parse(cleaned.slice(start, end + 1));
}

async function main() {
  const apiKey = process.env.OPENCODE_KEY;
  if (!apiKey) {
    console.log("[filter-promos] OPENCODE_KEY unset — skipping LLM filter.");
    return;
  }

  const index = await readJson(INDEX_FILE);
  const candidates = [];
  const topicPayloads = new Map();

  for (const t of index.topics) {
    if (SKIP_TOPICS.has(t.id)) continue;
    const file = path.join(TOPICS_DIR, `${t.id}.json`);
    const payload = await readJson(file);
    topicPayloads.set(t.id, { file, payload });
    for (const a of payload.articles ?? []) {
      candidates.push({
        id: a.id,
        topic: t.id,
        source: a.sourceName || a.sourceId,
        title: (a.title || "").slice(0, 120),
        excerpt: (a.excerpt || "").slice(0, 140),
        hasImage: Boolean(a.heroImage || (a.imageUrls && a.imageUrls.length)),
      });
    }
  }

  if (candidates.length === 0) return;

  const systemPrompt =
    "You are an editorial quality filter for an offline reading magazine. " +
    "Review the article metadata list and identify ONLY unmistakable non-article junk: " +
    "publisher fundraisers, merch/shop/holiday shipping announcements, affiliate deal roundups, " +
    "podcast-only promos with no written story, broken comic posts (xkcd/SMBC/etc.) where hasImage is false, or garbled/broken stubs. " +
    "NEVER drop real news, essays, analysis, culture, science, or opinion articles. " +
    'Return strict JSON only: {"drops":[{"id":"...","reason":"3-5 word reason"}]}. ' +
    'If nothing should be dropped, return {"drops":[]}.';

  const res = await fetch(API_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: MODEL,
      temperature: 0,
      max_tokens: 1500,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: JSON.stringify(candidates) },
      ],
    }),
    signal: AbortSignal.timeout(45_000),
  });

  if (!res.ok) {
    console.warn(`[filter-promos] API returned HTTP ${res.status} — failing open.`);
    return;
  }

  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content;
  const parsed = extractJson(content);
  const rawDrops = Array.isArray(parsed?.drops) ? parsed.drops : [];

  if (rawDrops.length > MAX_TOTAL_DROPS) {
    console.warn(`[filter-promos] Model tried to drop ${rawDrops.length} items (> ${MAX_TOTAL_DROPS} cap) — aborting.`);
    return;
  }

  const dropMap = new Map();
  for (const d of rawDrops) {
    if (d && typeof d.id === "string") {
      dropMap.set(d.id, String(d.reason || "promo/junk").slice(0, 60));
    }
  }

  const droppedLog = [];
  for (const [topicId, { file, payload }] of topicPayloads.entries()) {
    const orig = payload.articles ?? [];
    const toDrop = orig.filter((a) => dropMap.has(a.id));
    if (toDrop.length === 0) continue;

    // Circuit-breaker: never drop >15% of a chapter or leave it empty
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
    }
    for (const a of toDrop) {
      droppedLog.push({ topicId, source: a.sourceName, title: a.title, reason: dropMap.get(a.id) });
    }
  }

  if (droppedLog.length > 0) {
    index.totalArticles = index.topics.reduce((s, t) => s + (t.articleCount || 0), 0);
    await fs.writeFile(INDEX_FILE, JSON.stringify(index, null, 2), "utf-8");
  }

  const summary = [
    `### Promo & Junk Filter (${MODEL})`,
    droppedLog.length === 0
      ? `- Dropped **0** articles (all ${candidates.length} checked looked clean).`
      : `- Dropped **${droppedLog.length}** of ${candidates.length} articles:\n` +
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

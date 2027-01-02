import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  FEED_STATS_FILE,
  MIN_PROBLEM_DAYS,
  assessFeeds,
  formatFeedTrends,
  isDeadFeed,
  isQuietFeed,
  parseFeedStats,
  readFeedStats,
} from "./feed-stats.mjs";
import {
  aggregatePromoRates,
  findPromoSignals,
  formatPromoRate,
  toPlainText,
} from "./promo-patterns.mjs";

const DATA_DIR = path.resolve("public/data");
const TOPICS_DIR = path.join(DATA_DIR, "topics");
const REPORT_FILE = path.resolve("feed-qa-report.md");

const PAYWALL_RE =
  /subscribe to continue|already a subscriber|this post is for paid subscribers|sign up for our newsletter|enable javascript to view|accept all cookies/i;
const RAW_MD_RE = /\[[^\]]{2,80}\]\(https?:\/\/[^)]+\)/;
export const BAD_IMG_RE = /<img[^>]*\s+src=["'](https?:\/\/|\/(?!images\/))[^"']+["']/i;
export const hasUnlocalizedImgSrc = (html) => BAD_IMG_RE.test(html || "");

const median = (arr) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

async function readJson(file, fallback = null) {
  try {
    return JSON.parse(await fs.readFile(file, "utf-8"));
  } catch {
    return fallback;
  }
}

/** The live site holds the history; this job's own build only knows today. */
async function readLiveStats() {
  const site = process.env.PREFLIGHT_SITE_URL || "https://pre-flight.in/";
  try {
    const res = await fetch(new URL(`data/${FEED_STATS_FILE}`, site), {
      // Named, so a firewall rule on the site can let this check through.
      headers: { "User-Agent": "PreflightFeedCheck/1.0 (+https://github.com/darelphilipo/Preflight)" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { stats: parseFeedStats(await res.json()), unread: "" };
  } catch (err) {
    console.warn(`[feed-stats] live history not read: ${err.message}`);
    return { stats: parseFeedStats(null), unread: `the live site said: ${err.message}` };
  }
}

async function main() {
  const config = await readJson(path.resolve("feeds.json"));
  const index = await readJson(path.join(DATA_DIR, "index.json"));
  const gallery = await readJson(path.join(DATA_DIR, "gallery.json"), { entries: [] });

  if (!config || !index) {
    console.error("Missing feeds.json or public/data/index.json — run `npm run sync:feeds` first.");
    process.exit(1);
  }

  const byFeed = new Map();
  const topicRows = [];
  const flaggedArticles = [];
  const promoArticles = [];

  for (const t of config.topics) {
    for (const f of t.feeds) {
      byFeed.set(`${t.id}/${f.id}`, {
        topicId: t.id,
        topicMinWords: t.minWords ?? 0,
        id: f.id,
        name: f.name,
        maxItems: f.maxItems ?? 0,
        articles: [],
        issues: new Set(),
      });
    }
  }

  for (const t of index.topics) {
    const payload = await readJson(path.join(TOPICS_DIR, `${t.id}.json`), { articles: [] });
    const articles = payload.articles ?? [];
    let quick = 0, med = 0, deep = 0, totalMin = 0;
    const sourceCounts = new Map();

    for (const a of articles) {
      const mins = a.readMinutes || 1;
      totalMin += mins;
      if (mins < 5) quick++;
      else if (mins <= 15) med++;
      else deep++;
      sourceCounts.set(a.sourceName || a.sourceId, (sourceCounts.get(a.sourceName || a.sourceId) || 0) + 1);

      const key = `${t.id}/${a.sourceId}`;
      const entry = byFeed.get(key);
      if (entry) entry.articles.push(a);

      const html = a.html || "";
      const excerpt = a.excerpt || "";
      const problems = [];
      if (PAYWALL_RE.test(html) || PAYWALL_RE.test(excerpt)) problems.push("paywall/banner text");
      if (RAW_MD_RE.test(excerpt)) problems.push("raw markdown in excerpt");
      if (/<h1\b/i.test(html)) problems.push("duplicate <h1> in body");
      if (hasUnlocalizedImgSrc(html)) problems.push("unlocalized <img> src");
      if (problems.length) {
        if (entry) problems.forEach((p) => entry.issues.add(p));
        flaggedArticles.push({ topicId: t.id, source: a.sourceName, title: a.title, problems });
      }

      // Tier 2 — deep scan of the full body on the weekly run. Nothing is
      // dropped: the per-feed hit rate below is a manual-review signal.
      const promoSignals = findPromoSignals(toPlainText(html || excerpt));
      promoArticles.push({
        sourceId: a.sourceId || "unknown",
        title: a.title || "",
        url: a.url || "",
        flagged: promoSignals.length > 0,
      });
    }

    const topSource = [...sourceCounts.entries()].sort((a, b) => b[1] - a[1])[0];
    const topShare = articles.length && topSource ? Math.round((topSource[1] / articles.length) * 100) : 0;
    topicRows.push({
      id: t.id,
      name: t.name,
      count: articles.length,
      totalMin,
      quick,
      med,
      deep,
      topLabel: topSource ? `${topSource[0]} (${topShare}%)` : "—",
      dominant: topShare >= 60 && articles.length >= 5,
    });
  }

  const live = await readLiveStats();
  const trends = assessFeeds(live.stats);
  // What this job's own sync saw a moment ago.
  const own = new Map(
    assessFeeds(await readFeedStats(DATA_DIR)).feeds.map((feed) => [feed.key, feed])
  );
  // Only feeds still in `feeds.json`: a removed one needs no review.
  trends.feeds = trends.feeds.filter((feed) => byFeed.has(feed.key));
  const trendOf = new Map(trends.feeds.map((feed) => [feed.key, feed]));
  const deadFeeds = [];
  const emptyToday = [];
  const warningFeeds = [];
  for (const f of byFeed.values()) {
    const words = f.articles.map((a) => a.wordCount || 0);
    const medW = median(words);
    const imgCount = f.articles.filter((a) => a.heroImage || (a.imageUrls && a.imageUrls.length)).length;
    const imgPct = f.articles.length ? Math.round((imgCount / f.articles.length) * 100) : 0;

    if (f.articles.length === 0) {
      const key = `${f.topicId}/${f.id}`;
      const quiet = trends.days < MIN_PROBLEM_DAYS && isQuietFeed(own.get(key));
      (!quiet && isDeadFeed(trendOf.get(key), trends.days) ? deadFeeds : emptyToday).push(f);
    } else {
      // A feed without photos is normal; one that loses them is in section 6.
      const week = trendOf.get(`${f.topicId}/${f.id}`);
      if (f.topicMinWords >= 120 && week?.thinDays >= MIN_PROBLEM_DAYS) {
        f.issues.add(`thin stories on ${week.thinDays} days, about ${week.words} words`);
      }
      if (f.issues.size > 0) warningFeeds.push({ ...f, medW, imgPct });
    }
  }

  const promoAudit = aggregatePromoRates(promoArticles);
  // The weekly issue opens on this count, so lasting problems must be in it.
  const warned = new Set([
    ...warningFeeds.map((feed) => `${feed.topicId}/${feed.id}`),
    ...trends.feeds.filter((feed) => feed.problems.length).map((feed) => feed.key),
  ]);

  const lines = [
    `# Preflight Feed QA Report`,
    ``,
    `- **Generated:** ${index.generatedAt}`,
    `- **Catalog:** ${index.totalArticles} articles across ${index.topics.length} topics | **Images:** ${(index.totalImagesBytes / (1024 * 1024)).toFixed(2)} MB / ${config.maxTotalImageMB} MB`,
    `- **Wikimedia Photo Gallery:** ${gallery.entries?.length ?? 0} photo(s)`,
    `- **Dead / 0-article feeds:** ${deadFeeds.length} | **Feeds with warnings:** ${warned.size} | **Flagged articles:** ${flaggedArticles.length} | **Promo suspects:** ${promoAudit.offenders.length}`,
    ``,
    `## 1. Chapter Balance & Length Rhythm`,
    `| Chapter | Articles | Total Read | Quick (<5m) | Medium (5–15m) | Deep (15m+) | Top Source Share |`,
    `|---|---:|---:|---:|---:|---:|---|`,
    ...topicRows.map(
      (r) =>
        `| \`${r.id}\` | ${r.count} | ${r.totalMin}m | ${r.quick} | ${r.med} | ${r.deep} | ${r.dominant ? "⚠️ " : ""}${r.topLabel} |`
    ),
    ``,
  ];

  if (deadFeeds.length) {
    lines.push(`## 2. Dead or 0-Article Feeds (${deadFeeds.length})`);
    for (const f of deadFeeds) {
      const empty = trendOf.get(`${f.topicId}/${f.id}`)?.emptyDays ?? 0;
      const since = empty >= MIN_PROBLEM_DAYS ? `no stories for ${empty} days` : "0 items after fetch/freshness cap";
      lines.push(`- \`${f.topicId}/${f.id}\` — **${f.name}** (${since})`);
    }
    lines.push("");
  }

  if (emptyToday.length) {
    lines.push(`**Empty in this check only (${emptyToday.length}), not counted as dead:**`);
    for (const f of emptyToday) {
      const key = `${f.topicId}/${f.id}`;
      const notes = [];
      if (isQuietFeed(own.get(key))) notes.push("working, but every post is past its age limit");
      if (trendOf.has(key)) notes.push(`${trendOf.get(key).keptPerRun.toFixed(1)} stories per run this week`);
      lines.push(`- \`${key}\` — **${f.name}** (${notes.join("; ")})`);
    }
    lines.push("");
  }

  if (warningFeeds.length) {
    lines.push(`## 3. Feeds With Render or Quality Warnings (${warningFeeds.length})`);
    lines.push(`| Feed | Articles | Med Words | Images | Warnings |`);
    lines.push(`|---|---:|---:|---:|---|`);
    for (const f of warningFeeds) {
      lines.push(`| \`${f.topicId}/${f.id}\` | ${f.articles.length} | ${f.medW}w | ${f.imgPct}% | ${[...f.issues].join(", ")} |`);
    }
    lines.push("");
  }

  if (flaggedArticles.length) {
    lines.push(`## 4. Sample Flagged Articles (up to 15)`);
    for (const a of flaggedArticles.slice(0, 15)) {
      lines.push(`- \`${a.topicId}\` **${a.source}** — ${a.title} _(${a.problems.join(", ")})_`);
    }
    lines.push("");
  }

  if (promoAudit.offenders.length) {
    lines.push(
      `## 5. Promotional / Advertorial Feeds (${promoAudit.offenders.length})`,
      ``,
      `Feeds at or above **${formatPromoRate(promoAudit.minRate)}** promotional articles ` +
        `(minimum ${promoAudit.minCount} flagged). Review manually — nothing is auto-removed from \`feeds.json\`.`,
      ``,
    );
    for (const f of promoAudit.offenders) {
      lines.push(
        `- \`${f.sourceId}\` — **${formatPromoRate(f.rate)}** (${f.flagged}/${f.total} articles)`,
      );
      for (const sample of f.samples) {
        const title = sample.title || "(untitled)";
        lines.push(`  - ${title}${sample.url ? ` — ${sample.url}` : ""}`);
      }
    }
    lines.push("");
  }

  lines.push(...formatFeedTrends(trends, live.unread));

  const md = lines.join("\n");
  await fs.writeFile(REPORT_FILE, md, "utf-8");
  if (process.env.GITHUB_STEP_SUMMARY) {
    await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, md + "\n", "utf-8");
  }
  console.log(md);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

/**
 * What each feed gave us, day by day, for the weekly Feed QA report.
 *
 * Every feed build adds its counts to `public/data/feed-stats.json`, which the
 * build cache carries to the next run and the live site serves to the weekly
 * check. Counts are about publishers only, never readers. Everything here is a
 * report: nothing removes or edits a feed.
 */

import fs from "node:fs/promises";
import path from "node:path";
import { PROMO_PATTERNS } from "./promo-patterns.mjs";

export const FEED_STATS_FILE = "feed-stats.json";
export const STATS_DAYS = 35;
/** A problem must show up on this many different days before it is reported. */
export const MIN_PROBLEM_DAYS = 3;

/** Below this average, a chapter that asks for full stories is getting stubs. */
const THIN_STORY_WORDS = 180;

const VERSION = 1;
const DAY_MS = 24 * 60 * 60 * 1000;
export const SKIP_KINDS = ["old", "short", "links", "promo", "junk", "paywall", "photo"];
/** Column order of one stored day. Bump `VERSION` when it changes. */
const COLUMNS = [
  "runs", "failedRuns", "emptyRuns", "found", "kept", "words", "photos", "bytes",
  "photosFailed", "pagesFailed", "lost", ...SKIP_KINDS, "newest", "gap",
];
/** These hold the latest known value; every other column is a running total. */
const LATEST = new Set(["newest", "gap"]);

const PROMO_LABELS = new Set([
  ...PROMO_PATTERNS.map(({ label }) => label),
  "shopping post",
  "affiliate commission disclosure",
]);

export function skipKind(reason = "") {
  if (reason.startsWith("older than")) return "old";
  if (reason.startsWith("too short")) return "short";
  if (reason === "mostly links") return "links";
  if (reason === "paywalled") return "paywall";
  if (reason === "no photo") return "photo";
  if (PROMO_LABELS.has(reason) || /^promo\b|fundraiser/.test(reason)) return "promo";
  return "junk";
}

/** Counts for one feed in one build. */
export function createTally() {
  return { failed: false, photosFailed: 0, pagesFailed: 0, lost: 0, skips: {}, dates: [] };
}

export function countSkip(tally, reason, pageFailed = false) {
  const kind = skipKind(reason);
  tally.skips[kind] = (tally.skips[kind] ?? 0) + 1;
  if (pageFailed && kind === "short") tally.lost += 1;
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  if (!sorted.length) return 0;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const sum = (values) => values.reduce((total, value) => total + value, 0);
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

function rowOf(tally, articles, now) {
  // A scheduled post from the future says nothing about how fresh the feed is.
  const dates = tally.dates
    .map((date) => Date.parse(date))
    .filter((ms) => Number.isFinite(ms) && ms <= now + DAY_MS)
    .sort((a, b) => b - a);
  const gaps = dates.slice(1).map((ms, index) => dates[index] - ms);
  const skipped = sum(Object.values(tally.skips));
  return {
    runs: 1,
    failedRuns: tally.failed ? 1 : 0,
    emptyRuns: !tally.failed && articles.length === 0 ? 1 : 0,
    found: articles.length + skipped,
    kept: articles.length,
    words: sum(articles.map((article) => article.wordCount || 0)),
    photos: sum(articles.map((article) => article.imageUrls?.length || 0)),
    bytes: sum(articles.map((article) => article.estimatedBytes || 0)),
    photosFailed: tally.photosFailed,
    pagesFailed: tally.pagesFailed,
    lost: tally.lost,
    ...Object.fromEntries(SKIP_KINDS.map((kind) => [kind, tally.skips[kind] ?? 0])),
    newest: dates[0] ? Math.floor(dates[0] / DAY_MS) : 0,
    gap: Math.round(median(gaps) / DAY_MS),
  };
}

const pack = (row) => COLUMNS.map((column) => row[column] ?? 0);
const unpack = (values) =>
  Object.fromEntries(COLUMNS.map((column, index) => [column, Number(values?.[index]) || 0]));

const emptyStats = () => ({ version: VERSION, feeds: {} });

/** Anything unreadable or from an older layout starts a new history. */
export function parseFeedStats(value) {
  const valid = value?.version === VERSION && value.feeds && typeof value.feeds === "object";
  return valid ? value : emptyStats();
}

/** Add one build. `results` is `[{ key: "topic/feed", tally, articles }]`. */
export function recordBuild(stats, results, now = Date.now()) {
  const today = dayOf(now);
  const oldest = dayOf(now - (STATS_DAYS - 1) * DAY_MS);
  const feeds = {};
  // Feeds that left `feeds.json` drop out with their history.
  for (const { key, tally, articles } of results) {
    const days = Object.fromEntries(
      Object.entries(stats.feeds[key] ?? {}).filter(([day]) => day >= oldest && day <= today)
    );
    const row = rowOf(tally, articles, now);
    if (days[today]) {
      const before = unpack(days[today]);
      for (const column of COLUMNS) {
        row[column] = LATEST.has(column) ? row[column] || before[column] : row[column] + before[column];
      }
    }
    days[today] = pack(row);
    feeds[key] = days;
  }
  return { version: VERSION, feeds };
}

/** Move stories the later promo filter dropped from kept to skipped. */
export function recordFilterDrops(stats, drops, now = Date.now()) {
  const today = dayOf(now);
  for (const { key, reason, article } of drops) {
    const days = stats.feeds[key];
    if (!days?.[today]) continue;
    const row = unpack(days[today]);
    row.kept = Math.max(0, row.kept - 1);
    row.words = Math.max(0, row.words - (article?.wordCount || 0));
    row.photos = Math.max(0, row.photos - (article?.imageUrls?.length || 0));
    row.bytes = Math.max(0, row.bytes - (article?.estimatedBytes || 0));
    row[skipKind(reason)] += 1;
    days[today] = pack(row);
  }
  return stats;
}

export async function readFeedStats(dataDir) {
  try {
    return parseFeedStats(JSON.parse(await fs.readFile(path.join(dataDir, FEED_STATS_FILE), "utf-8")));
  } catch {
    return emptyStats();
  }
}

export async function writeFeedStats(dataDir, stats) {
  await fs.writeFile(path.join(dataDir, FEED_STATS_FILE), JSON.stringify(stats), "utf-8");
}

/* ---- The weekly reading of those counts ---- */

const percent = (part, whole) => Math.round((part / Math.max(1, whole)) * 100);

function totalsOf(days) {
  const total = unpack([]);
  for (const day of days) {
    for (const column of COLUMNS) {
      total[column] = LATEST.has(column) ? Math.max(total[column], day[column]) : total[column] + day[column];
    }
  }
  return total;
}

function problemsOf(week, before, today) {
  const problems = [];
  const now = totalsOf(week);
  const onDays = (test) => week.filter(test).length >= MIN_PROBLEM_DAYS;

  if (now.failedRuns / now.runs >= 0.25 && onDays((day) => day.failedRuns > 0)) {
    problems.push(`feed did not load in ${now.failedRuns} of ${now.runs} runs`);
  }
  if (now.lost / Math.max(1, now.found) >= 0.2 && onDays((day) => day.lost > 0)) {
    problems.push(`lost ${percent(now.lost, now.found)}% of stories because their pages did not load`);
  }
  if (now.emptyRuns / now.runs >= 0.5 && onDays((day) => day.emptyRuns > 0)) {
    problems.push(`no story kept in ${now.emptyRuns} of ${now.runs} runs`);
  }

  // Compared with the feed's own pace, so a monthly magazine is not "quiet".
  const age = today - now.newest;
  if (now.newest && week.length >= MIN_PROBLEM_DAYS && age > Math.max(30, now.gap * 4)) {
    problems.push(`no new post for ${age} days`);
  }
  const best = Math.max(now.newest, before.length ? totalsOf(before).newest : 0);
  if (onDays((day) => day.newest > 0 && best - day.newest > 30)) {
    problems.push("keeps sending old posts instead of its newest");
  }

  const skipped = ["short", "links", "junk", "paywall", "photo"];
  const skippedIn = (day) => sum(skipped.map((kind) => day[kind]));
  if (skippedIn(now) / Math.max(1, now.found) >= 0.6 && onDays((day) => skippedIn(day) > 0)) {
    const [kind] = skipped.sort((a, b) => now[b] - now[a]);
    const why = { short: "too short", links: "mostly links", junk: "nothing to read offline", paywall: "paywalled", photo: "missing its photo" };
    problems.push(`${percent(skippedIn(now), now.found)}% of stories skipped, mostly ${why[kind]}`);
  }
  if (now.promo / Math.max(1, now.found) >= 0.25 && onDays((day) => day.promo > 0)) {
    problems.push(`${percent(now.promo, now.found)}% of stories were promotional`);
  }

  if (before.length >= MIN_PROBLEM_DAYS && week.length >= MIN_PROBLEM_DAYS) {
    const last = totalsOf(before);
    if (now.kept >= 10 && last.kept >= 10) {
      const words = [last.words / last.kept, now.words / now.kept].map(Math.round);
      if (words[0] >= 150 && words[1] < words[0] / 2) {
        problems.push(`stories shrank from about ${words[0]} to ${words[1]} words`);
      }
      const photos = [last.photos / last.kept, now.photos / now.kept];
      if (photos[0] >= 0.8 && photos[1] < photos[0] / 2) {
        problems.push(`photos per story fell from ${photos[0].toFixed(1)} to ${photos[1].toFixed(1)}`);
      }
    }
  }
  return problems;
}

/** Days in a row, up to the latest one, on which a feed gave no story at all. */
function emptyDays(week) {
  const latestFirst = [...week].sort((a, b) => b.day.localeCompare(a.day));
  const withStories = latestFirst.findIndex((day) => day.kept > 0);
  return withStories === -1 ? latestFirst.length : withStories;
}

/**
 * Is a feed that gave nothing today dead, or did it just fail once? Without
 * enough history it counts as dead, so a real failure is never hidden.
 */
export function isDeadFeed(trend, historyDays) {
  if (historyDays < MIN_PROBLEM_DAYS || !trend) return true;
  return trend.emptyDays >= MIN_PROBLEM_DAYS;
}

/**
 * Did this build's own check find the feed working, with every post simply past
 * its age limit? That is a quiet weekend or holiday, not a broken feed.
 */
export function isQuietFeed(ownTrend) {
  return Boolean(ownTrend) && ownTrend.foundPerRun > 0 && ownTrend.onlyOld;
}

/** Read the last 7 days, against the 7 before them. */
export function assessFeeds(stats, now = Date.now()) {
  const today = Math.floor(now / DAY_MS);
  const allDays = new Set();
  const feeds = [];
  for (const [key, days] of Object.entries(stats.feeds)) {
    const between = (from, to) =>
      Object.entries(days)
        .filter(([day]) => {
          const age = today - Date.parse(day) / DAY_MS;
          return age >= from && age < to;
        })
        .map(([day, values]) => ({ day, ...unpack(values) }));
    const week = between(0, 7);
    if (!week.length) continue;
    week.forEach(({ day }) => allDays.add(day));
    const total = totalsOf(week);
    feeds.push({
      key,
      runs: total.runs,
      foundPerRun: total.found / total.runs,
      keptPerRun: total.kept / total.runs,
      words: Math.round(total.words / Math.max(1, total.kept)),
      thinDays: week.filter((day) => day.kept && day.words / day.kept < THIN_STORY_WORDS).length,
      emptyDays: emptyDays(week),
      onlyOld: !total.failedRuns && total.found > 0 && total.old === total.found,
      photos: total.photos / Math.max(1, total.kept),
      bytesPerRun: total.bytes / total.runs,
      photosFailed: total.photosFailed,
      pagesFailed: total.pagesFailed,
      problems: problemsOf(week, between(7, 14), today),
    });
  }
  return { days: allDays.size, runs: Math.max(0, ...feeds.map((feed) => feed.runs)), feeds };
}

/** The report section, or a one-line note while there is too little to judge. */
export function formatFeedTrends(assessment, unread = "") {
  const { days, runs, feeds } = assessment;
  const lines = ["## 6. The Week in Regular Runs", ""];
  if (days < MIN_PROBLEM_DAYS) {
    lines.push(
      days === 0
        ? `The run statistics could not be read${unread ? ` (${unread})` : ""}, so this report covers today's check only.`
        : `Collecting: ${days} day(s) so far. Trends start after ${MIN_PROBLEM_DAYS} days.`,
      ""
    );
    return lines;
  }

  const flagged = feeds.filter((feed) => feed.problems.length);
  lines.push(`From ${runs} runs over ${days} days. A problem is listed once it shows on ${MIN_PROBLEM_DAYS} days. Nothing is removed automatically.`, "");
  if (flagged.length) {
    lines.push("| Feed | What happened |", "|---|---|");
    for (const feed of flagged) lines.push(`| \`${feed.key}\` | ${feed.problems.join("; ")} |`);
  } else {
    lines.push("No feed had a lasting problem.");
  }

  const mb = (bytes) => (bytes / (1024 * 1024)).toFixed(1);
  const total = sum(feeds.map((feed) => feed.bytesPerRun));
  const biggest = [...feeds].sort((a, b) => b.bytesPerRun - a.bytesPerRun).slice(0, 3);
  lines.push(
    "",
    `**Most space:** ${biggest.map((feed) => `\`${feed.key}\` ${mb(feed.bytesPerRun)} MB (${percent(feed.bytesPerRun, total)}%)`).join(", ")}`,
    "",
    "<details><summary>Every feed this week</summary>",
    "",
    "| Feed | Kept / found per run | Words per story | Photos per story | MB per run | Photos failed | Pages failed |",
    "|---|---:|---:|---:|---:|---:|---:|",
    ...feeds.map(
      (feed) =>
        `| \`${feed.key}\` | ${feed.keptPerRun.toFixed(1)} / ${feed.foundPerRun.toFixed(1)} | ${feed.words} | ${feed.photos.toFixed(1)} | ${mb(feed.bytesPerRun)} | ${feed.photosFailed} | ${feed.pagesFailed} |`
    ),
    "",
    "</details>",
    ""
  );
  return lines;
}

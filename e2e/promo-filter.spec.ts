import fs from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  PROMO_CLOSING_WORDS,
  PROMO_FLAG_MIN_ARTICLES,
  PROMO_FLAG_MIN_RATE,
  PROMO_SAMPLE_LIMIT,
  aggregatePromoRates,
  findPromoSignals,
  formatPromoRate,
  lastWords,
  toPlainText,
} from "../scripts/promo-patterns.mjs";

/**
 * Two-tier promo protection (pure Node).
 *
 * Tier 1 (`scripts/filter-promos.mjs`) must catch a normal-looking article whose
 * closing paragraph turns into a paid-academy / workshop funnel, without
 * flagging ordinary editorial prose. Tier 2 (`scripts/audit-feeds.mjs`) must
 * turn the same patterns into a per-feed hit rate that names a >= 25% offender
 * while ignoring a single stray mention.
 *
 * Everything here is deterministic: no network, no build, no clock.
 */

const ROOT = process.cwd();

/** The deploy filter's exact body scan: full stripped body, shared patterns. */
function deployPromoSignals(article: { html?: string; excerpt?: string }) {
  return findPromoSignals(toPlainText(article.html || article.excerpt || ""));
}

/** A perfectly ordinary story that only *mentions* a workshop and a course. */
const NORMAL_ARTICLE_HTML = `
  <p>The city opened a free repair workshop on Saturday, where volunteers
  taught residents how to fix toasters, lamps and bicycles instead of throwing
  them away. Organisers said the course of the morning was calm, with queues
  forming before the doors opened.</p>
  <p>“We want people to feel confident opening a device,” one volunteer said.
  “Most repairs take ten minutes and cost nothing.”</p>
  <p>The next session runs in the spring, and places are free.</p>
`;

/** A normal essay that ends with a hidden membership/workshop sales pitch. */
const FUNNEL_ARTICLE_HTML = `
  <h1>Why I stopped rushing my mornings</h1>
  <p>For years I woke up already behind. The alarm was a starting gun, the
  inbox was the finish line, and somewhere between them the day disappeared.
  Slowing down was not a productivity trick; it was a way of noticing what was
  already there.</p>
  <p>I still keep a short list. I still drink the same coffee. The difference is
  that nothing on the list is allowed to borrow tomorrow's calm.</p>
  <p>If this resonated, join our Academy today and go deeper: a twelve-week
  programme with live Zoom workshops, weekly coaching calls and a private
  community. Enroll now and the first module is on us.</p>
`;

test.describe("Tier 1 — deploy-time body scan", () => {
  test("catches a normal headline with a hidden closing membership/workshop pitch", () => {
    const signals = deployPromoSignals({ html: FUNNEL_ARTICLE_HTML });
    const ids = signals.map((signal) => signal.id);

    expect(ids).toContain("academy-funnel");
    expect(ids).toContain("live-zoom-workshop");
    expect(ids).toContain("enroll-now");
    // The pitch is in the closing words, not the headline or the excerpt.
    expect(FUNNEL_ARTICLE_HTML.slice(0, 200)).not.toMatch(/academy|zoom|enroll/i);
  });

  test("leaves a normal editorial article alone", () => {
    expect(deployPromoSignals({ html: NORMAL_ARTICLE_HTML })).toEqual([]);
    expect(deployPromoSignals({ html: "<p>Nothing promotional here at all.</p>" })).toEqual([]);
  });

  test("the LLM payload carries only the closing words, not the full body", () => {
    const body = toPlainText(FUNNEL_ARTICLE_HTML);
    const closing = lastWords(body);
    const words = closing.split(/\s+/).filter(Boolean);

    expect(words.length).toBeLessThanOrEqual(PROMO_CLOSING_WORDS);
    expect(closing).toMatch(/enroll now/i);
    expect(body.split(/\s+/).length).toBeGreaterThan(PROMO_CLOSING_WORDS);
  });

  test("both tiers import the shared patterns (no drift)", async () => {
    const deploy = await fs.readFile(path.join(ROOT, "scripts/filter-promos.mjs"), "utf8");
    const audit = await fs.readFile(path.join(ROOT, "scripts/audit-feeds.mjs"), "utf8");

    for (const source of [deploy, audit]) {
      expect(source).toMatch(/from\s+["']\.\/promo-patterns\.mjs["']/);
      expect(source).toMatch(/findPromoSignals/);
      expect(source).toMatch(/toPlainText/);
    }
    // Tier 1 sends `closing`, never a `body`/`html` blob, to the LLM.
    expect(deploy).toMatch(/closing:\s*lastWords\(/);
  });
});

test.describe("Tier 2 — per-feed promo hit rate", () => {
  const feed = (sourceId: string, total: number, flaggedCount: number) =>
    Array.from({ length: total }, (_, index) => ({
      sourceId,
      title: `${sourceId} story ${index + 1}`,
      url: `https://example.com/${sourceId}/${index + 1}`,
      flagged: index < flaggedCount,
    }));

  test("flags a >= 25% offender and ignores a one-off mention", () => {
    const audit = aggregatePromoRates([
      ...feed("zen-habits", 8, 2), // 25% — suspect
      ...feed("one-off", 4, 1), // 25% but only one flagged — not a funnel
      ...feed("rare", 40, 2), // 5% — real essay feed
      ...feed("just-under", 9, 2), // 22.2% — below the bar
    ]);

    expect(PROMO_FLAG_MIN_RATE).toBe(0.25);
    expect(PROMO_FLAG_MIN_ARTICLES).toBe(2);
    expect(audit.offenders.map((entry) => entry.sourceId)).toEqual(["zen-habits"]);

    const offender = audit.offenders[0];
    expect(offender.rate).toBe(0.25);
    expect(formatPromoRate(offender.rate)).toBe("25%");
    expect(offender.flagged).toBe(2);
    expect(offender.total).toBe(8);
    expect(offender.samples).toHaveLength(2);
    expect(offender.samples[0]).toEqual({
      title: "zen-habits story 1",
      url: "https://example.com/zen-habits/1",
    });

    const oneOff = audit.feeds.find((entry) => entry.sourceId === "one-off");
    expect(oneOff?.rate).toBe(0.25);
    expect(audit.offenders.map((entry) => entry.sourceId)).not.toContain("one-off");
  });

  test("scans plain text when the caller has not pre-classified", () => {
    const audit = aggregatePromoRates([
      { sourceId: "funnel-feed", title: "A", url: "https://a.test", text: toPlainText(FUNNEL_ARTICLE_HTML) },
      {
        sourceId: "funnel-feed",
        title: "B",
        url: "https://b.test",
        text: toPlainText(FUNNEL_ARTICLE_HTML),
      },
      { sourceId: "honest-feed", title: "C", url: "https://c.test", text: "An ordinary reported story." },
    ]);

    expect(audit.offenders.map((entry) => entry.sourceId)).toEqual(["funnel-feed"]);
    expect(audit.offenders[0].rate).toBe(1);
  });

  test("keeps the report sample list capped", () => {
    const audit = aggregatePromoRates(feed("all-promos", 6, 6));
    expect(audit.offenders[0].samples).toHaveLength(PROMO_SAMPLE_LIMIT);
  });
});

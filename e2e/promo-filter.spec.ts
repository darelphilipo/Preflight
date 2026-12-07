import fs from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  LINK_DUMP_MIN_LINKED_SHARE,
  LINK_DUMP_MIN_LINK_ITEMS,
  OFFLINE_USELESS_MAX_WORDS,
  PROMO_CLOSING_WORDS,
  PROMO_FLAG_MIN_ARTICLES,
  PROMO_FLAG_MIN_RATE,
  PROMO_SAMPLE_LIMIT,
  aggregatePromoRates,
  findOfflineValueSignals,
  findPromoSignals,
  formatPromoRate,
  isOfflineUselessArticle,
  lastWords,
  listLinkDumpStats,
  toPlainText,
} from "../scripts/promo-patterns.mjs";
import {
  cleanArticleHtml,
  stripExcerptChrome,
  stripMembershipPleas,
  stripTags,
} from "../scripts/feed-cleanup.mjs";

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

/**
 * Issue fix — offline value.
 *
 * A packed edition is read in airplane mode, so two shapes are never worth a
 * slot: a link-dump roundup (every link is dead) and a poll/callout/trailer
 * (everything it asks for needs a connection). These are deterministic rules in
 * `scripts/promo-patterns.mjs`, shared with `scripts/filter-promos.mjs`.
 */
test.describe("offline-value filter — link dumps", () => {
  const roundupBody = [
    `<p>The best of the literary internet, one day at a time.</p>`,
    `<ul>`,
    ...Array.from(
      { length: 14 },
      (_, index) =>
        `<li><a href="https://lithub.com/story-${index + 1}">A story about books</a></li>`
    ),
    `</ul>`,
  ].join("");

  test("drops a dated link-dump roundup by its title", () => {
    const signals = findOfflineValueSignals({
      title: "Lit Hub Daily: December 7, 2026",
      html: `<p>Today's best book news around the web.</p>`,
    });

    expect(signals.map((signal) => signal.id)).toContain("dated-link-roundup");
    expect(
      isOfflineUselessArticle({ title: "Lit Hub Daily: December 7, 2026", html: "<p>Hi.</p>" })
    ).toBe(true);
  });

  test("drops an unnamed roundup by the body's link-to-prose shape", () => {
    const stats = listLinkDumpStats(roundupBody);
    expect(stats.linkedItems).toBe(14);
    expect(stats.linkedItems).toBeGreaterThanOrEqual(LINK_DUMP_MIN_LINK_ITEMS);
    expect(stats.linkedShare).toBeGreaterThanOrEqual(LINK_DUMP_MIN_LINKED_SHARE);

    const signals = findOfflineValueSignals({
      title: "What we read this week",
      html: roundupBody,
    });
    expect(signals.map((signal) => signal.id)).toContain("link-dump-body");
  });

  test("keeps a reported article that only links a few sources", () => {
    const html = [
      `<p>The council approved the plan on Tuesday after a long debate about`,
      `housing, transport and the future of the riverfront district.</p>`,
      `<p>Officials said the first phase would open next spring, with a second`,
      `phase following within two years if funding holds.</p>`,
      `<ul>`,
      `<li><a href="https://example.com/plan">Read the full plan</a></li>`,
      `<li><a href="https://example.com/minutes">Council minutes</a></li>`,
      `</ul>`,
      `<p>Opponents argued the timetable was unrealistic.</p>`,
    ].join("");

    expect(listLinkDumpStats(html).linkedItems).toBe(2);
    expect(
      findOfflineValueSignals({ title: "Council approves riverfront plan", html })
    ).toEqual([]);
  });
});

test.describe("offline-value filter — polls, callouts and trailers", () => {
  const shortBody = `<p>${"We want to hear from you about this. ".repeat(8)}</p>`;

  test("drops a short interactive callout", () => {
    for (const title of [
      "Help Us Choose the Cover for Our December Issue",
      "Help Us Report on Airport Delays",
      "Vote now: the best novels of the year",
      "Reader poll: which city has the best coffee?",
    ]) {
      expect(findOfflineValueSignals({ title, html: shortBody }).map((s) => s.id), title).toContain(
        "interactive-callout"
      );
    }
  });

  test("drops a video trailer with almost no written story", () => {
    for (const title of [
      "Watch the First Trailer for the New Dune Film",
      "Watch This Trailer for a Very Quiet Horror Movie",
    ]) {
      expect(findOfflineValueSignals({ title, html: shortBody }).map((s) => s.id), title).toContain(
        "video-trailer"
      );
    }
  });

  test("keeps a long reported piece that merely carries a callout headline", () => {
    const words = Array.from({ length: OFFLINE_USELESS_MAX_WORDS + 40 }, () => "reporting").join(" ");
    const html = `<p>${words}</p>`;

    for (const title of [
      "Help Us Choose the Cover for Our December Issue",
      "Watch the First Trailer for the New Dune Film",
    ]) {
      expect(findOfflineValueSignals({ title, html }), title).toEqual([]);
    }
  });

  test("the deploy filter runs the same offline-value scan (no drift)", async () => {
    const deploy = await fs.readFile(path.join(ROOT, "scripts/filter-promos.mjs"), "utf8");
    expect(deploy).toMatch(/findOfflineValueSignals/);
    expect(deploy).toMatch(/offline-useless/);
  });
});

/**
 * Issue fix — reader-funded publishers append a membership/donation ask to the
 * body and the excerpt. The ask is publisher chrome: it needs a live site and
 * is not the story, so it must never reach an offline card or reader.
 */
test.describe("membership plea scrubber", () => {
  const COLOSSAL_PLEA =
    "Do stories and artists like this matter to you? Become a Colossal Member today and support independent arts publishing for as little as $5 per month. You'll connect with a community of like-minded readers who are passionate about contemporary art, help support our programs, and more.";

  test("removes the whole ask from an excerpt", () => {
    const excerpt = `A potter in Kyoto spends a year learning to glaze. ${COLOSSAL_PLEA}`;
    expect(stripMembershipPleas(excerpt)).toBe("A potter in Kyoto spends a year learning to glaze.");
    expect(stripExcerptChrome(excerpt)).toBe(
      "A potter in Kyoto spends a year learning to glaze."
    );
  });

  test("drops an ask-only paragraph from the body but keeps the story", () => {
    const html = [
      `<p>The studio opened in 2014 and shows twenty artists a year.</p>`,
      `<p>${COLOSSAL_PLEA}</p>`,
      `<p>Its next exhibition opens in March.</p>`,
    ].join("");

    const cleaned = cleanArticleHtml(html, "https://www.thisiscolossal.com/story");
    const text = stripTags(cleaned);

    expect(text).toContain("The studio opened in 2014");
    expect(text).toContain("Its next exhibition opens in March.");
    expect(text).not.toMatch(/Colossal Member|arts publishing|support our programs/i);
  });

  test("removes an inline ask sentence (even around a link) and keeps the prose", () => {
    const html = [
      `<p>The studio opened in 2014 and shows twenty artists a year.`,
      `Become a <a href="https://www.thisiscolossal.com/member">Colossal Member</a> today and`,
      ` support independent arts publishing for as little as $5 per month.</p>`,
      `<p>Its next exhibition opens in March.</p>`,
    ].join("");

    const text = stripTags(cleanArticleHtml(html, "https://www.thisiscolossal.com/story"));

    expect(text).toContain("The studio opened in 2014 and shows twenty artists a year.");
    expect(text).toContain("Its next exhibition opens in March.");
    expect(text).not.toMatch(/Colossal Member|arts publishing/i);
  });

  test("leaves real reporting about members and donations alone", () => {
    const reporting = [
      "The museum's membership drive added 400 members this year, its best result since 2019.",
      "Visitors can donate at the front desk, and the city matches every gift.",
    ].join(" ");

    expect(stripMembershipPleas(reporting)).toBe(reporting);
    expect(stripExcerptChrome(reporting)).toBe(reporting);
  });
});

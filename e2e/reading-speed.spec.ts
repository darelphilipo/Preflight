import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  ACTIVE_IDLE_MS,
  DEFAULT_WPM,
  MAX_VALID_WPM,
  MIN_SAMPLE_ACTIVE_MS,
  MIN_SAMPLE_WORDS,
  MIN_VALID_WPM,
  PERSONAL_WPM_SAMPLES,
  UNCALIBRATED_WPM,
  activeSecondsOf,
  computeWpm,
  createReadingSession,
  isPlausibleWpm,
  medianOf,
  mergeWpmSample,
  minutesForWords,
  normalizePersonalWpm,
  personalWpm,
  scaleReadMinutes,
  tickReadingSession,
  wordsForMinutes,
  wpmBucket,
} from "../src/lib/readingSpeed";
import { expectNoErrors, gotoApp, readStoreNames, watchForErrors } from "./support/harness";

/**
 * T13a-a — the reading-pace engine, proven without a browser.
 *
 * "42m left" has always been a guess at 230 words per minute. Before any UI
 * trusts a measurement, the measurement itself has to be honest: time must only
 * accrue while the page is visible and the traveller is really touching it, a
 * sample must be long enough to mean something, and an impossible pace has to be
 * thrown away rather than stored. One distracted story must never redefine a
 * person, which is why the stored pace is a rolling median.
 *
 * These assertions run on both the mobile (390x844) and desktop (1280x800)
 * projects, so the shared gate re-proves the rules on both viewports.
 */

const ROOT = path.resolve(process.cwd());
const SEC = 1000;

/** A tick where the traveller last touched the page one second ago. */
const readingTick = (now: number, overrides: Partial<{ visible: boolean; idleMs: number }> = {}) => ({
  now,
  visible: overrides.visible ?? true,
  lastInteractionAt: now - (overrides.idleMs ?? SEC),
});

test.describe("reading pace engine", () => {
  test("active time accrues only while visible and recently touched", () => {
    const start = 1_000_000;

    // The first tick has no interval to credit.
    let session = tickReadingSession(createReadingSession(start), readingTick(start));
    expect(session.activeMs).toBe(0);

    // Ten visible, interacted seconds are real reading time.
    session = tickReadingSession(session, readingTick(start + 10 * SEC));
    expect(session.activeMs).toBe(10 * SEC);

    // A hidden page earns nothing, however long it is open.
    session = tickReadingSession(session, readingTick(start + 30 * SEC, { visible: false }));
    expect(session.activeMs).toBe(10 * SEC);

    // Visible but untouched for longer than the idle window is not reading.
    session = tickReadingSession(
      session,
      readingTick(start + 120 * SEC, { idleMs: ACTIVE_IDLE_MS + SEC })
    );
    expect(session.activeMs).toBe(10 * SEC);

    // Back to reading: only the interval itself is credited.
    session = tickReadingSession(session, readingTick(start + 130 * SEC));
    expect(session.activeMs).toBe(20 * SEC);
    expect(activeSecondsOf(session)).toBe(20);
  });

  test("a sleeping machine and a backwards clock cannot manufacture time", () => {
    const start = 5_000_000;
    let session = tickReadingSession(createReadingSession(start), readingTick(start));

    // A three-hour gap while the tab stayed "visible" is capped at the idle
    // window, so a laptop left open overnight cannot fake a night of reading.
    session = tickReadingSession(session, readingTick(start + 3 * 60 * 60 * SEC));
    expect(session.activeMs).toBe(ACTIVE_IDLE_MS);

    const before = session.activeMs;
    // A clock jump backwards neither adds nor subtracts.
    session = tickReadingSession(session, readingTick(start - 60 * SEC));
    expect(session.activeMs).toBe(before);

    // A repeated timestamp is a no-op too.
    const stamped = tickReadingSession(session, readingTick(start + 3 * 60 * 60 * SEC));
    session = tickReadingSession(stamped, readingTick(start + 3 * 60 * 60 * SEC));
    expect(session.activeMs).toBe(stamped.activeMs);
  });

  test("a pace is only trusted when the sample is long enough and human", () => {
    // 600 words in three minutes is 200 wpm — a believable sample.
    expect(computeWpm({ words: 600, activeMs: 3 * 60 * SEC })).toBe(200);
    expect(computeWpm({ words: 2400, activeMs: 10 * 60 * SEC })).toBe(240);

    // Too few words, or too little observed time, proves nothing.
    expect(computeWpm({ words: MIN_SAMPLE_WORDS - 1, activeMs: 10 * 60 * SEC })).toBeNull();
    expect(computeWpm({ words: 1200, activeMs: MIN_SAMPLE_ACTIVE_MS - 1 })).toBeNull();

    // Skimmed in seconds (thousands of wpm) or abandoned for an hour (a few).
    expect(computeWpm({ words: 1200, activeMs: 4 * SEC })).toBeNull();
    expect(computeWpm({ words: 600, activeMs: 60 * 60 * SEC })).toBeNull();

    // Junk in, nothing out.
    expect(computeWpm({ words: Number.NaN, activeMs: 60 * SEC })).toBeNull();
    expect(computeWpm({ words: 1200, activeMs: Number.POSITIVE_INFINITY })).toBeNull();

    // The plausible band itself is inclusive.
    expect(computeWpm({ words: 400, activeMs: 5 * 60 * SEC })).toBe(MIN_VALID_WPM);
    expect(computeWpm({ words: 2500, activeMs: 250 * SEC })).toBe(MAX_VALID_WPM);
    expect(isPlausibleWpm(MIN_VALID_WPM - 1)).toBe(false);
    expect(isPlausibleWpm(MAX_VALID_WPM + 1)).toBe(false);
    expect(isPlausibleWpm("240")).toBe(false);
  });

  test("the stored pace is a rolling median, not the newest sample", () => {
    expect(medianOf([])).toBeNull();
    expect(medianOf([240])).toBe(240);
    expect(medianOf([300, 200, 260])).toBe(260);
    expect(medianOf([200, 300])).toBe(250);

    // One rushed story (520) and one skimmed one (90) must not move the median.
    let samples: number[] = [];
    samples = mergeWpmSample(samples, 240);
    samples = mergeWpmSample(samples, 520);
    samples = mergeWpmSample(samples, 245);
    expect(personalWpm(samples)).toBe(245);

    // Implausible samples are dropped instead of stored.
    expect(mergeWpmSample(samples, 5)).toEqual(samples);
    expect(mergeWpmSample(samples, null)).toEqual(samples);

    // The window keeps only the newest samples.
    samples = mergeWpmSample(samples, 250);
    samples = mergeWpmSample(samples, 255);
    samples = mergeWpmSample(samples, 260);
    expect(samples).toHaveLength(PERSONAL_WPM_SAMPLES);
    expect(samples).toEqual([520, 245, 250, 255, 260]);
    expect(personalWpm(samples)).toBe(255);

    // Uncalibrated (or junk fallback) still plans a flight at the default pace.
    expect(personalWpm([])).toBe(DEFAULT_WPM);
    expect(personalWpm([], Number.NaN)).toBe(DEFAULT_WPM);
    expect(personalWpm([], 210)).toBe(210);
  });

  test("a stored pace is a claim, and junk reads as uncalibrated", () => {
    expect(normalizePersonalWpm(0)).toBe(UNCALIBRATED_WPM);
    expect(normalizePersonalWpm(240.4)).toBe(240);
    expect(normalizePersonalWpm(null)).toBe(UNCALIBRATED_WPM);
    expect(normalizePersonalWpm("240")).toBe(UNCALIBRATED_WPM);
    expect(normalizePersonalWpm(Number.NaN)).toBe(UNCALIBRATED_WPM);
    expect(normalizePersonalWpm(Number.POSITIVE_INFINITY)).toBe(UNCALIBRATED_WPM);
    // A pace outside the plausible band would make every estimate a lie.
    expect(normalizePersonalWpm(MIN_VALID_WPM - 10)).toBe(UNCALIBRATED_WPM);
    expect(normalizePersonalWpm(MAX_VALID_WPM + 10)).toBe(UNCALIBRATED_WPM);
  });

  test("analytics get a bucket and the estimates get honest minutes", () => {
    expect(wpmBucket(120)).toBe("slow");
    expect(wpmBucket(150)).toBe("steady");
    expect(wpmBucket(279)).toBe("steady");
    expect(wpmBucket(280)).toBe("brisk");
    expect(wpmBucket(600)).toBe("brisk");

    expect(wordsForMinutes(10)).toBe(10 * DEFAULT_WPM);
    expect(wordsForMinutes(0)).toBe(0);
    expect(wordsForMinutes(10, 200)).toBe(2000);
    expect(wordsForMinutes(10, Number.NaN)).toBe(10 * DEFAULT_WPM);

    expect(minutesForWords(2300)).toBe(10);
    expect(minutesForWords(0)).toBe(0);

    // A 10-minute story (priced at the default 230 wpm) is 12 minutes to a
    // slower reader and 8 to a faster one — never zero, never a stub.
    expect(scaleReadMinutes(10, 190)).toBe(12);
    expect(scaleReadMinutes(10, 290)).toBe(8);
    expect(scaleReadMinutes(0, 190)).toBe(0);
    // Uncalibrated leaves the stored estimate exactly as it was.
    expect(scaleReadMinutes(10, UNCALIBRATED_WPM)).toBe(10);
    expect(scaleReadMinutes(10, Number.NaN)).toBe(10);
    // A very short story still costs at least a minute to a slow reader.
    expect(scaleReadMinutes(1, MIN_VALID_WPM)).toBe(3);
  });

  test("the engine stays pure and the preferences start uncalibrated", () => {
    const engine = readFileSync(path.join(ROOT, "src/lib/readingSpeed.ts"), "utf8");
    // No React, no Dexie, no network, no clock — every value is passed in.
    // (Comments are stripped first: the docs *name* `Date.now()` on purpose.)
    const code = engine.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(code).not.toMatch(/^\s*import\s/m);
    expect(code).not.toMatch(/fetch\(|XMLHttpRequest|localStorage/);
    expect(code).not.toMatch(/Math\.random|new Date\(|Date\.now\(/);

    const db = readFileSync(path.join(ROOT, "src/db/preflightDb.ts"), "utf8");
    // Additive within `preferences` — no Dexie version bump, and the default is
    // the documented "not calibrated yet" sentinel rather than a guess.
    expect(db).toMatch(/personalWpm:\s*0,/);
    expect(db).toMatch(/personalWpmSamples:\s*\[\],/);
  });

  test("the schema still opens with the same eight tables", async ({ page }) => {
    const errors = watchForErrors(page);
    await gotoApp(page);

    // The database is opened lazily by the first preference read.
    await expect
      .poll(async () => readStoreNames(page), { message: "the Dexie schema should exist" })
      .not.toBeNull();

    const stores = await readStoreNames(page);
    expect(stores).not.toBeNull();
    // T13a adds no table: a measured pace is just two more `preferences` rows.
    expect(stores).toEqual(
      expect.arrayContaining([
        "preferences",
        "editions",
        "articles",
        "articleContent",
        "highlights",
        "queuedLinks",
        "analyticsQueue",
        "puzzles",
      ])
    );

    await expectNoErrors(errors);
  });
});

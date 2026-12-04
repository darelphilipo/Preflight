/**
 * T13a — Measuring the traveller's real reading pace.
 *
 * Preflight promises a magazine that fits the flight, but "42m left" has always
 * been computed from a *guess* (`DEFAULT_WPM`). This module turns that guess
 * into a measurement: it accrues **active** reading time (only while the
 * document is visible and the traveller has touched it recently), derives a
 * words-per-minute pace from a finished story, throws away impossible samples,
 * and keeps a small rolling median so one distracted story cannot redefine a
 * person.
 *
 * Deliberately pure: no React, no Dexie, no `fetch`, no clock of its own. Every
 * function takes the timestamps it needs, so `e2e/reading-speed.spec.ts` can
 * prove the rules in Node on both viewports — the same rule T12a applied to the
 * Wind Down engine.
 *
 * Privacy: a pace is only ever stored on the device, and analytics report a
 * **bucket** (`slow` / `steady` / `brisk`), never the number of words read.
 */

/**
 * A calm adult pace for long-form prose — the fallback before any calibration.
 *
 * Issue #45: this is the ONE pace the whole app shares. The packer turns it into
 * a word-per-hour budget (`WORDS_PER_FLIGHT_HOUR`), the cover prices a story
 * from it and the pre-pack estimate promises stories from it, so a 1-hour flight
 * and its "time left" stamp can never describe two different flights.
 */
export const DEFAULT_WPM = 220;

/** Anything outside this band is a mis-measurement, not a person. */
export const MIN_VALID_WPM = 80;
export const MAX_VALID_WPM = 600;

/** A pace needs both enough words and enough observed time to be believable. */
export const MIN_SAMPLE_WORDS = 250;
export const MIN_SAMPLE_ACTIVE_MS = 20_000;

/**
 * How long a traveller counts as "still reading" after the last interaction.
 * A story left open on a tray table is not being read.
 */
export const ACTIVE_IDLE_MS = 60_000;

/** The rolling window used for the personal median (newest last). */
export const PERSONAL_WPM_SAMPLES = 5;

/** `0` in `preferences.personalWpm` means "not calibrated yet". */
export const UNCALIBRATED_WPM = 0;

/**
 * A story only counts as *abandoned* once the traveller really spent time on it
 * (a glance at the headline is not a signal about the feed) and stopped well
 * before the end.
 */
export const ABANDONED_MIN_ACTIVE_MS = 10_000;
export const ABANDONED_MAX_PROGRESS = 0.25;

export type WpmBucket = "slow" | "steady" | "brisk";

/** One observation of the reader: is the page visible, when did they last touch it? */
export interface ReadingTick {
  /** `Date.now()` at the moment of the tick. */
  now: number;
  /** `document.visibilityState === "visible"`. */
  visible: boolean;
  /** `Date.now()` of the last scroll / tap / keypress. */
  lastInteractionAt: number;
}

/** Accumulated active reading time for one open story. */
export interface ReadingSession {
  /** Active milliseconds credited so far. */
  activeMs: number;
  /** When the previous tick ran, or `null` before the first one. */
  lastTickAt: number | null;
  /** The newest interaction seen, so a tick can judge the interval it closes. */
  lastInteractionAt: number;
}

export function createReadingSession(now: number): ReadingSession {
  return { activeMs: 0, lastTickAt: null, lastInteractionAt: now };
}

/**
 * Credit the interval that just elapsed **only** if the traveller was really
 * reading through it: the page was visible and the last interaction is still
 * inside `idleAfterMs` of the tick. The credit is also capped at `idleAfterMs`,
 * so a laptop that slept for three hours cannot manufacture a three-hour read.
 */
export function tickReadingSession(
  session: ReadingSession,
  tick: ReadingTick,
  idleAfterMs: number = ACTIVE_IDLE_MS
): ReadingSession {
  const lastInteractionAt = Math.max(session.lastInteractionAt, tick.lastInteractionAt);
  const lastTickAt = tick.now;

  if (session.lastTickAt === null) {
    return { activeMs: session.activeMs, lastTickAt, lastInteractionAt };
  }

  const delta = tick.now - session.lastTickAt;
  if (!Number.isFinite(delta) || delta <= 0) {
    // A clock jump backwards must never subtract, and must never add.
    return { activeMs: session.activeMs, lastTickAt, lastInteractionAt };
  }

  const idle = tick.now - lastInteractionAt;
  const wasReading = tick.visible && idle >= 0 && idle <= idleAfterMs;
  if (!wasReading) {
    return { activeMs: session.activeMs, lastTickAt, lastInteractionAt };
  }

  return {
    activeMs: session.activeMs + Math.min(delta, idleAfterMs),
    lastTickAt,
    lastInteractionAt,
  };
}

/** Whole seconds, which is all the analytics and the pace maths need. */
export function activeSecondsOf(session: ReadingSession): number {
  return Math.max(0, Math.round(session.activeMs / 1000));
}

/** True only for a finite pace a human could really produce. */
export function isPlausibleWpm(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= MIN_VALID_WPM &&
    value <= MAX_VALID_WPM
  );
}

/**
 * A story's pace, or `null` when the sample cannot be trusted: too few words,
 * too little observed time, or a result outside the plausible band (a story
 * skimmed in four seconds, or one left open for an hour).
 */
export function computeWpm(sample: { words: number; activeMs: number }): number | null {
  const { words, activeMs } = sample;

  if (!Number.isFinite(words) || !Number.isFinite(activeMs)) return null;
  if (words < MIN_SAMPLE_WORDS) return null;
  if (activeMs < MIN_SAMPLE_ACTIVE_MS) return null;

  const wpm = Math.round((words / activeMs) * 60_000);
  return isPlausibleWpm(wpm) ? wpm : null;
}

/** Middle value of a sorted copy; the mean of the two middles on an even count. */
export function medianOf(values: number[]): number | null {
  const clean = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (clean.length === 0) return null;

  const middle = Math.floor(clean.length / 2);
  if (clean.length % 2 === 1) return clean[middle];

  return Math.round((clean[middle - 1] + clean[middle]) / 2);
}

/**
 * Append a sample to the rolling window and keep only the newest
 * `window` entries. An implausible pace is dropped rather than stored.
 */
export function mergeWpmSample(
  samples: number[],
  wpm: number | null,
  window: number = PERSONAL_WPM_SAMPLES
): number[] {
  const kept = samples.filter(isPlausibleWpm);

  if (!isPlausibleWpm(wpm)) return kept.slice(-window);

  return [...kept, wpm].slice(-Math.max(1, window));
}

/**
 * The pace to plan a flight with: the median of the retained samples (so one
 * rushed story cannot redefine the traveller), or `fallback` when uncalibrated.
 */
export function personalWpm(samples: number[], fallback: number = DEFAULT_WPM): number {
  const median = medianOf(samples.filter(isPlausibleWpm));
  if (median !== null && isPlausibleWpm(median)) return median;

  return isPlausibleWpm(fallback) ? fallback : DEFAULT_WPM;
}

/**
 * Treat a stored pace as a *claim*: a real one is rounded, anything else
 * (including junk left in a hand-edited row) reads as not calibrated.
 */
export function normalizePersonalWpm(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return UNCALIBRATED_WPM;

  const rounded = Math.round(value);
  return isPlausibleWpm(rounded) ? rounded : UNCALIBRATED_WPM;
}

/** Analytics report the bucket, never the pace itself. */
export function wpmBucket(wpm: number): WpmBucket {
  if (wpm < 150) return "slow";
  if (wpm < 280) return "steady";
  return "brisk";
}

/** How many words fit in `minutes` at `wpm` — the inverse of the packer's budget. */
export function wordsForMinutes(minutes: number, wpm: number = DEFAULT_WPM): number {
  const pace = isPlausibleWpm(wpm) ? wpm : DEFAULT_WPM;
  return Math.max(0, Math.round(Math.max(0, minutes) * pace));
}

export function minutesForWords(words: number, wpm: number = DEFAULT_WPM): number {
  const pace = isPlausibleWpm(wpm) ? wpm : DEFAULT_WPM;
  return Math.max(0, Math.round(Math.max(0, words) / pace));
}

/**
 * Re-price a stored reading time from the packing assumption to the
 * traveller's own pace: a 10-minute story is 12 minutes to a slow reader.
 * A zero-minute story stays zero, so a stub never gains a minute.
 */
export function scaleReadMinutes(
  minutes: number,
  to: number,
  from: number = DEFAULT_WPM
): number {
  if (!Number.isFinite(minutes) || minutes <= 0) return 0;

  const sourceWpm = isPlausibleWpm(from) ? from : DEFAULT_WPM;
  const targetWpm = normalizePersonalWpm(to);
  if (targetWpm === UNCALIBRATED_WPM) return Math.round(minutes);

  return Math.max(1, Math.round((minutes * sourceWpm) / targetWpm));
}

/**
 * Was this story skimmed rather than read?
 *
 * Only a traveller who really gave the story time (≥ 10 s of *active* reading)
 * and then left before a quarter of it counts as abandoning it. A story that
 * reached the end, one that was already marked read, and a two-second glance
 * are all deliberately excluded — otherwise the receipt would describe a
 * stumble as a verdict on the feed.
 */
export function shouldReportAbandonment(input: {
  activeMs: number;
  progress: number;
  completed: boolean;
  alreadyRead?: boolean;
}): boolean {
  if (input.completed || input.alreadyRead) return false;
  if (!Number.isFinite(input.activeMs) || input.activeMs < ABANDONED_MIN_ACTIVE_MS) return false;
  if (!Number.isFinite(input.progress)) return false;

  return input.progress < ABANDONED_MAX_PROGRESS;
}

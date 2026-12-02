import { getPreference, setPreference } from "../db/preflightDb";
import {
  computeWpm,
  mergeWpmSample,
  personalWpm,
  wpmBucket,
  type WpmBucket,
} from "./readingSpeed";

/**
 * T13a — the on-device half of the reading-pace engine.
 *
 * `src/lib/readingSpeed.ts` stays pure: it knows the rules but nothing about
 * storage. This module is the one place a finished story turns into a stored
 * pace, so the reader stays a renderer and the rules stay provable in Node.
 *
 * A pace is only ever written from a sample `computeWpm()` trusts (enough
 * words, enough active time, inside the human band), and the stored value is
 * the rolling **median** of the newest samples — one rushed story can never
 * redefine the traveller. Nothing here ever leaves the device, and the caller
 * reports a bucket, never the number.
 */

export interface PaceUpdate {
  /** The sample's own pace (never reported to analytics). */
  wpm: number;
  /** The bucket analytics may see. */
  bucket: WpmBucket;
  /** The retained rolling window, newest last. */
  samples: number[];
  /** The pace a flight should now be planned with. */
  personalWpm: number;
}

/**
 * Merge one finished story into the traveller's pace, or return `null` when
 * the sample proves nothing (a skim, an abandoned story, a stub) or storage is
 * blocked. A refused sample writes no row at all.
 */
export async function recordReadingPace(sample: {
  words: number;
  activeMs: number;
}): Promise<PaceUpdate | null> {
  const wpm = computeWpm(sample);
  if (wpm === null) return null;

  try {
    const stored = await getPreference("personalWpmSamples");
    const samples = mergeWpmSample(Array.isArray(stored) ? stored : [], wpm);
    const median = personalWpm(samples);

    await setPreference("personalWpmSamples", samples);
    await setPreference("personalWpm", median);

    return { wpm, bucket: wpmBucket(wpm), samples, personalWpm: median };
  } catch {
    // Blocked storage: the story still counts as read, just uncalibrated.
    return null;
  }
}

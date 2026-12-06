import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  AMBIENT_AUDIO_DIRECTORY,
  AMBIENT_FADE_OUT_SECONDS,
  DEFAULT_SOUNDSCAPE_ID,
  LEGACY_SOUNDSCAPES,
  SLEEP_TIMER_MINUTES,
  SOUNDSCAPES,
  formatCountdown,
  isKnownSoundscapeId,
  isSleepTimerMinutes,
  isSoundscapeId,
  mediaSessionMetadataFor,
  normalizeVolume,
  remainingSeconds,
  resolveSoundscapeId,
  sleepTimerGain,
  soundscapeById,
  soundscapeSrc,
  type SoundscapeId,
} from "../src/lib/ambientAudio";
import { expectNoErrors, gotoApp, watchForErrors } from "./support/harness";

/**
 * T12a — the Wind Down sound library, proven without a speaker.
 *
 * The two sounds now ship as ~65 KB seamless AAC loops in `public/audio/`
 * instead of being synthesized into a WAV Blob at play time. That swaps the
 * failure modes: a sleep sound can be missing from the build, too heavy for the
 * precache budget, named after a file that does not exist, or unable to decode
 * on a real phone. These assertions cover all four on both the `mobile`
 * (390x844) and `desktop` (1280x800) projects — including one browser test that
 * hands each shipped file to Chromium and makes it decode, so "valid M4A" is
 * not just a header check.
 */

const ROOT = path.resolve(process.cwd());
const LOOPS: SoundscapeId[] = ["cabin-rain", "deep-sleep"];
/** The issue's hard ceiling: each bundled loop must stay under 80 KB. */
const MAX_LOOP_BYTES = 80 * 1024;

function loopPath(id: SoundscapeId): string {
  return path.join(ROOT, "public", AMBIENT_AUDIO_DIRECTORY, soundscapeById(id).file);
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  return Array.from(bytes.slice(offset, offset + length))
    .map((value) => String.fromCharCode(value))
    .join("");
}

test.describe("wind down audio library", () => {
  test("declares exactly the two bundled loops and maps every retired id", async () => {
    expect(SOUNDSCAPES.map((entry) => entry.id)).toEqual(LOOPS);
    expect(SOUNDSCAPES).toHaveLength(2);
    expect(DEFAULT_SOUNDSCAPE_ID).toBe("cabin-rain");

    expect(soundscapeById("cabin-rain")).toMatchObject({
      name: "Cabin Rain",
      blurb: "Soft rain on the window and a warm cabin hum.",
      file: "cabin-rain.m4a",
    });
    expect(soundscapeById("deep-sleep")).toMatchObject({
      name: "Deep Sleep",
      blurb: "Slow, velvety ambient pads for night flights.",
      file: "deep-sleep.m4a",
    });

    for (const entry of SOUNDSCAPES) {
      expect(entry.name.length).toBeGreaterThan(2);
      expect(entry.blurb.length).toBeGreaterThan(8);
      expect(isSoundscapeId(entry.id)).toBe(true);
      expect(isKnownSoundscapeId(entry.id)).toBe(true);
      expect(soundscapeById(entry.id)).toBe(entry);
    }

    expect(isSoundscapeId("rain")).toBe(false);
    expect(isSoundscapeId(42)).toBe(false);
    expect(isKnownSoundscapeId("rain")).toBe(false);
    expect(isKnownSoundscapeId(null)).toBe(false);

    // The two retired synthesized recipes are a real saved claim, and both land
    // on Deep Sleep — the nearest thing in feel — instead of silencing the night.
    expect(LEGACY_SOUNDSCAPES).toEqual({
      "ocean-waves": "deep-sleep",
      "warm-drift": "deep-sleep",
    });
    expect(resolveSoundscapeId("ocean-waves")).toBe("deep-sleep");
    expect(resolveSoundscapeId("warm-drift")).toBe("deep-sleep");
    expect(isKnownSoundscapeId("ocean-waves")).toBe(true);
    expect(isKnownSoundscapeId("warm-drift")).toBe(true);

    // A live id survives untouched; junk degrades to the calm default.
    expect(resolveSoundscapeId("cabin-rain")).toBe("cabin-rain");
    expect(resolveSoundscapeId("deep-sleep")).toBe("deep-sleep");
    expect(resolveSoundscapeId(undefined)).toBe("cabin-rain");
    expect(resolveSoundscapeId(null)).toBe("cabin-rain");
    expect(resolveSoundscapeId("nope")).toBe("cabin-rain");
    expect(resolveSoundscapeId(42)).toBe("cabin-rain");
    expect(resolveSoundscapeId("nope", "deep-sleep")).toBe("deep-sleep");
    // A retired id is *known*, so the fallback never wins over the mapping.
    expect(resolveSoundscapeId("ocean-waves", "cabin-rain")).toBe("deep-sleep");

    // A hand-edited id still resolves to a real soundscape object.
    expect(soundscapeById("nope" as SoundscapeId).id).toBe("cabin-rain");
  });

  test("ships both M4A loops and keeps each comfortably under 80 KB", async () => {
    expect(AMBIENT_AUDIO_DIRECTORY).toBe("audio");

    const bytesByFile = new Map<string, Buffer>();
    for (const id of LOOPS) {
      const file = loopPath(id);
      expect(existsSync(file), `${id} must ship in public/audio/`).toBe(true);

      const size = statSync(file).size;
      expect(size, `${id} should not be empty`).toBeGreaterThan(1024);
      expect(size, `${id} must stay under the 80 KB precache budget`).toBeLessThan(
        MAX_LOOP_BYTES
      );

      const bytes = readFileSync(file);
      // A real MP4/M4A container: the `ftyp` box at offset 4 and the M4A brand,
      // so an HTML error page saved as `.m4a` can never pass this gate.
      expect(readAscii(bytes, 4, 4)).toBe("ftyp");
      expect(readAscii(bytes, 8, 4)).toBe("M4A ");
      // `moov` carries the sample table — without it Chromium cannot decode.
      expect(bytes.includes(Buffer.from("moov"))).toBe(true);
      bytesByFile.set(id, bytes);
    }

    // Two sounds, not one file copied twice.
    expect(bytesByFile.get("cabin-rain")!.equals(bytesByFile.get("deep-sleep")!)).toBe(false);
  });

  test("resolves each loop against the app's BASE_URL", async () => {
    expect(soundscapeSrc("cabin-rain", "/Preflight/")).toBe(
      "/Preflight/audio/cabin-rain.m4a"
    );
    expect(soundscapeSrc("deep-sleep", "/Preflight/")).toBe(
      "/Preflight/audio/deep-sleep.m4a"
    );

    // Never `audio//x.m4a` or `/audiox.m4a`.
    expect(soundscapeSrc("deep-sleep", "/")).toBe("/audio/deep-sleep.m4a");
    expect(soundscapeSrc("deep-sleep", "")).toBe("/audio/deep-sleep.m4a");
    expect(soundscapeSrc("deep-sleep", "/Preflight")).toBe(
      "/Preflight/audio/deep-sleep.m4a"
    );
    // Every advertised track points at a file that really exists.
    for (const entry of SOUNDSCAPES) {
      const src = soundscapeSrc(entry.id, "/Preflight/");
      expect(src.endsWith(`/${AMBIENT_AUDIO_DIRECTORY}/${entry.file}`)).toBe(true);
    }
  });

  test("Chromium decodes both bundled loops at the real base path", async ({ page }) => {
    const errors = watchForErrors(page);
    await gotoApp(page);

    const outcome = await page.evaluate(async (files: string[]) => {
      const results: Array<{ file: string; state: string; duration: number }> = [];

      for (const file of files) {
        // `document.baseURI` is the app root, so this resolves through the same
        // `/preflight/` sub-path GitHub Pages serves in production.
        const url = new URL(`audio/${file}`, document.baseURI).toString();
        const audio = document.createElement("audio");
        audio.muted = true;
        audio.loop = true;
        audio.preload = "auto";
        audio.src = url;

        const state = await new Promise<string>((resolve) => {
          const timer = setTimeout(() => resolve("timeout"), 15_000);
          const settle = (value: string): void => {
            clearTimeout(timer);
            resolve(value);
          };
          audio.addEventListener("canplay", () => settle("canplay"), { once: true });
          audio.addEventListener("error", () => settle("error"), { once: true });
          audio.load();
        });

        results.push({
          file,
          state,
          duration: Number.isFinite(audio.duration) ? audio.duration : -1,
        });
        audio.remove();
      }

      return results;
    }, SOUNDSCAPES.map((entry) => entry.file));

    expect(outcome).toHaveLength(2);
    for (const result of outcome) {
      expect(result.state, `${result.file} should decode in Chromium`).toBe("canplay");
      // Both loops are real, audible-length audio (the shipped files are ~14 s).
      expect(result.duration).toBeGreaterThan(1);
    }

    // …and the built service worker really lists both files, so an install puts
    // them on the device before the radios ever go off.
    const precache = await page.evaluate(async () => {
      const response = await fetch(new URL("sw.js", document.baseURI).toString());
      return response.ok ? await response.text() : "";
    });
    expect(precache).toContain("audio/cabin-rain.m4a");
    expect(precache).toContain("audio/deep-sleep.m4a");

    await expectNoErrors(errors);
  });

  test("sleep timer still fades over 30 seconds and never cuts", async () => {
    expect(SLEEP_TIMER_MINUTES).toEqual([15, 30, 60]);
    expect(AMBIENT_FADE_OUT_SECONDS).toBe(30);
    expect(isSleepTimerMinutes(30)).toBe(true);
    expect(isSleepTimerMinutes(20)).toBe(false);

    const total = 60 * 60; // a one-hour timer
    expect(sleepTimerGain(0, total)).toBe(1);
    expect(sleepTimerGain(total - AMBIENT_FADE_OUT_SECONDS, total)).toBe(1);
    expect(sleepTimerGain(total - AMBIENT_FADE_OUT_SECONDS / 2, total)).toBeCloseTo(0.5, 2);
    expect(sleepTimerGain(total, total)).toBe(0);
    expect(sleepTimerGain(total + 60, total)).toBe(0);

    // Monotonic, never negative, never above unity.
    let previous = 1;
    for (let elapsed = 0; elapsed <= total + 10; elapsed += 7) {
      const gain = sleepTimerGain(elapsed, total);
      expect(gain).toBeGreaterThanOrEqual(0);
      expect(gain).toBeLessThanOrEqual(1);
      expect(gain).toBeLessThanOrEqual(previous + 1e-9);
      previous = gain;
    }

    expect(remainingSeconds(61_000, 1_000)).toBe(60);
    expect(remainingSeconds(1_000, 5_000)).toBe(0);
    expect(formatCountdown(900)).toBe("15:00");
    expect(formatCountdown(59)).toBe("0:59");
    expect(formatCountdown(0)).toBe("0:00");
    expect(formatCountdown(-3)).toBe("0:00");
    expect(formatCountdown(3661)).toBe("61:01");
  });

  test("lock-screen labels name the loop and the app, never a story", async () => {
    expect(mediaSessionMetadataFor("cabin-rain")).toEqual({
      title: "Cabin Rain",
      artist: "Preflight",
      album: "Wind Down",
    });
    expect(mediaSessionMetadataFor("deep-sleep")).toEqual({
      title: "Deep Sleep",
      artist: "Preflight",
      album: "Wind Down",
    });
  });

  test("a remembered volume is clamped, never trusted", async () => {
    // T12c — the stored value is a claim: a hand-edited row can hold anything,
    // and the slider/`<audio>` element only accept 0–1.
    expect(normalizeVolume(0.42, 0.7)).toBeCloseTo(0.42, 5);
    expect(normalizeVolume(1, 0.7)).toBe(1);
    expect(normalizeVolume(0, 0.7)).toBe(0);
    expect(normalizeVolume(7, 0.7)).toBe(1);
    expect(normalizeVolume(-3, 0.7)).toBe(0);

    // Junk falls back to the documented default instead of silencing the night.
    expect(normalizeVolume(undefined, 0.7)).toBe(0.7);
    expect(normalizeVolume(null, 0.7)).toBe(0.7);
    expect(normalizeVolume("0.4", 0.7)).toBe(0.7);
    expect(normalizeVolume(Number.NaN, 0.7)).toBe(0.7);
    expect(normalizeVolume(Number.POSITIVE_INFINITY, 0.7)).toBe(0.7);
    expect(normalizeVolume(0.4, Number.NaN)).toBe(0.4);
    expect(normalizeVolume(0.4, 4)).toBe(0.4);
    // …but a junk value never wins over a junk fallback's documented 0.7.
    expect(normalizeVolume("0.4", Number.NaN)).toBe(0.7);
  });

  test("the engine holds no WAV synthesis and Workbox precaches both loops", async () => {
    const source = readFileSync(path.join(ROOT, "src/lib/ambientAudio.ts"), "utf8");

    // The heavy hand-written DSP is gone: no recipes, no WAV encoder, no Blob.
    expect(source).not.toMatch(/\brenderSoundscape\b/);
    expect(source).not.toMatch(/\bcreateSoundscapeWav\b/);
    expect(source).not.toMatch(/\bencodeWavPcm16\b/);
    expect(source).not.toMatch(/Float32Array|DataView|createObjectURL|\bAudioContext\b/);
    expect(source).not.toMatch(/\bMath\.random\b/);
    expect(source).not.toMatch(/\bfetch\s*\(/);
    expect(source).not.toMatch(/^import\s/m);

    // …and it names exactly the two shipped files.
    expect(source).toContain("cabin-rain.m4a");
    expect(source).toContain("deep-sleep.m4a");
    expect(SOUNDSCAPES).toHaveLength(2);

    // Workbox must precache the loops with the app shell, or airplane mode has
    // nothing to play once the edition is packed.
    const viteConfig = readFileSync(path.join(ROOT, "vite.config.ts"), "utf8");
    const globPatterns = viteConfig.match(/globPatterns:\s*\[([^\]]+)\]/)?.[1] ?? "";
    expect(globPatterns).toContain("m4a");
    // …and the audio folder must not be swept into the runtime-cached data dir.
    expect(viteConfig).not.toMatch(/globIgnores:\s*\[[^\]]*audio/);
  });
});

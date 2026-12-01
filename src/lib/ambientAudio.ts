/**
 * T12a — the Wind Down soundscape engine.
 *
 * A flight is the one place where "just stream it" is not an option, so every
 * sound here is *synthesized on the device*: no MP3, no CDN, no request, no
 * permission prompt. Three recipes are built from seeded noise and a handful of
 * sine partials, normalised, and baked into one seamless mono WAV that an
 * `<audio loop>` can play for hours.
 *
 * Everything in this module is pure and DOM-free (numbers and typed arrays
 * only), so `e2e/wind-down-audio.spec.ts` can prove determinism, the loop seam
 * and the PCM container in Node — the same rule the puzzle engines follow. The
 * browser-facing half (Blob URL, `<audio>`, Media Session, Wake Lock) belongs to
 * `src/components/WindDownMode.tsx`.
 */

/** Mono is deliberate: rain and waves have no image, and mono halves the buffer. */
export const AMBIENT_SAMPLE_RATE = 22050;

/** One loop is ten seconds — long enough that the ear stops counting repeats. */
export const AMBIENT_LOOP_SECONDS = 10;

/**
 * The tail of the rendered buffer is cross-faded back into its head, so the
 * `<audio loop>` restart is continuous rather than a click.
 */
export const AMBIENT_CROSSFADE_SECONDS = 1.2;

/** Peak target: headroom under 1.0 so summing two partials can never clip. */
export const AMBIENT_TARGET_PEAK = 0.82;

/** The sleep timer's gentle exit. Silence arrives, it does not cut. */
export const AMBIENT_FADE_OUT_SECONDS = 30;

export const SLEEP_TIMER_MINUTES = [15, 30, 60] as const;
export type SleepTimerMinutes = (typeof SLEEP_TIMER_MINUTES)[number];

export type SoundscapeId = "cabin-rain" | "ocean-waves" | "warm-drift";

export type Soundscape = {
  id: SoundscapeId;
  name: string;
  /** One calm line of copy — the selector reads this, never a track title. */
  blurb: string;
};

export const SOUNDSCAPES: readonly Soundscape[] = [
  {
    id: "cabin-rain",
    name: "Cabin Rain",
    blurb: "Soft rain on the window, a few slow drips.",
  },
  {
    id: "ocean-waves",
    name: "Ocean Waves",
    blurb: "Long swells, the way the shore sounds from a distance.",
  },
  {
    id: "warm-drift",
    name: "Warm Drift",
    blurb: "A low, warm chord that never quite resolves.",
  },
] as const;

const SOUNDSCAPE_IDS = SOUNDSCAPES.map((entry) => entry.id);

export function isSoundscapeId(value: unknown): value is SoundscapeId {
  return typeof value === "string" && (SOUNDSCAPE_IDS as readonly string[]).includes(value);
}

export function soundscapeById(id: SoundscapeId): Soundscape {
  return SOUNDSCAPES.find((entry) => entry.id === id) ?? SOUNDSCAPES[0];
}

/* ------------------------------------------------------------------ */
/* Deterministic randomness                                            */
/* ------------------------------------------------------------------ */

/** FNV-1a over the seed text — the same board must sound the same every launch. */
export function hashSeed(seed: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** mulberry32 — small, fast, and identical on every device. */
export function createSeededRandom(seed: string | number): () => number {
  let state = (typeof seed === "number" ? seed : hashSeed(seed)) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/* ------------------------------------------------------------------ */
/* DSP helpers                                                         */
/* ------------------------------------------------------------------ */

/** One-pole low-pass. `cutoffHz` is clamped below Nyquist so it can never blow up. */
export function onePoleLowpass(samples: Float32Array, cutoffHz: number, sampleRate: number): Float32Array {
  const nyquist = sampleRate / 2;
  const cutoff = Math.min(Math.max(cutoffHz, 1), nyquist * 0.98);
  const alpha = 1 - Math.exp((-2 * Math.PI * cutoff) / sampleRate);
  const out = new Float32Array(samples.length);
  let previous = 0;
  for (let index = 0; index < samples.length; index += 1) {
    previous += alpha * (samples[index] - previous);
    out[index] = previous;
  }
  return out;
}

/** White noise in [-1, 1), from the seeded generator (never `Math.random`). */
export function whiteNoise(length: number, seed: string | number): Float32Array {
  const random = createSeededRandom(seed);
  const out = new Float32Array(length);
  for (let index = 0; index < length; index += 1) {
    out[index] = random() * 2 - 1;
  }
  return out;
}

/** A band of noise: the bright part passes, the rumble below `lowHz` is removed. */
function bandNoise(source: Float32Array, lowHz: number, highHz: number, sampleRate: number): Float32Array {
  const bright = onePoleLowpass(source, highHz, sampleRate);
  const dull = onePoleLowpass(source, lowHz, sampleRate);
  const out = new Float32Array(source.length);
  for (let index = 0; index < source.length; index += 1) {
    out[index] = bright[index] - dull[index];
  }
  return out;
}

function mixInto(target: Float32Array, source: Float32Array, gain: number): void {
  const length = Math.min(target.length, source.length);
  for (let index = 0; index < length; index += 1) {
    target[index] += source[index] * gain;
  }
}

/**
 * Fold a rendered *tail* back into the head, returning the loopable buffer.
 *
 * The input is the loop plus `fadeSeconds` of extra audio rendered past its end,
 * so the mixer reads `extended[index]` (the head) against `extended[loopLength +
 * index]` (what would have followed the last sample). At `index === 0` the head
 * becomes that continuation sample, which is exactly what `<audio loop>` plays
 * next after the final sample — so the restart is mid-wave, not a jump. By the
 * end of the ramp the head is untouched again, so nothing else is altered.
 *
 * Returns a buffer exactly `fade` samples shorter than its input.
 */
export function crossfadeLoop(
  extended: Float32Array,
  fadeSeconds: number = AMBIENT_CROSSFADE_SECONDS,
  sampleRate: number = AMBIENT_SAMPLE_RATE
): Float32Array {
  const requested = Math.floor(fadeSeconds * sampleRate);
  const fade = Math.min(requested, Math.floor(extended.length / 2));
  const loopLength = extended.length - fade;
  if (fade <= 1 || loopLength <= 0) return extended.slice(0, Math.max(0, loopLength));

  const out = new Float32Array(loopLength);
  for (let index = 0; index < loopLength; index += 1) {
    out[index] = extended[index];
  }
  for (let index = 0; index < fade; index += 1) {
    const weight = index / (fade - 1);
    const tail = extended[loopLength + index] ?? 0;
    out[index] = extended[index] * weight + tail * (1 - weight);
  }
  return out;
}

/** Remove any DC drift, then scale so the loudest sample is `targetPeak`. */
export function normalizePeak(samples: Float32Array, targetPeak: number = AMBIENT_TARGET_PEAK): Float32Array {
  const out = samples.slice();
  if (out.length === 0) return out;

  let sum = 0;
  for (let index = 0; index < out.length; index += 1) sum += out[index];
  const mean = sum / out.length;
  let peak = 0;
  for (let index = 0; index < out.length; index += 1) {
    out[index] -= mean;
    peak = Math.max(peak, Math.abs(out[index]));
  }
  if (peak === 0) return out;

  const scale = targetPeak / peak;
  for (let index = 0; index < out.length; index += 1) out[index] *= scale;
  return out;
}

/* ------------------------------------------------------------------ */
/* The three recipes                                                   */
/* ------------------------------------------------------------------ */

function renderCabinRain(length: number, sampleRate: number, loopSeconds: number): Float32Array {
  const out = new Float32Array(length);

  // The window: a bright hiss over a soft body of low noise.
  const hiss = bandNoise(whiteNoise(length, "rain-hiss"), 900, 5200, sampleRate);
  mixInto(out, hiss, 0.5);
  const body = onePoleLowpass(whiteNoise(length, "rain-body"), 380, sampleRate);
  mixInto(out, body, 1.5);

  // A handful of slow drips, placed by the seeded generator so the loop is
  // reproducible (and so they never line up into a rhythm).
  const random = createSeededRandom("rain-drips");
  let cursor = 0.35;
  while (cursor < loopSeconds - 0.4) {
    const at = Math.floor(cursor * sampleRate);
    const frequency = 780 + random() * 1400;
    const decaySeconds = 0.05 + random() * 0.06;
    const decay = Math.exp(-1 / (decaySeconds * sampleRate));
    const amplitude = 0.05 + random() * 0.05;
    let envelope = 1;
    const span = Math.min(Math.floor(decaySeconds * 5 * sampleRate), length - at);
    for (let offset = 0; offset < span; offset += 1) {
      const time = offset / sampleRate;
      out[at + offset] += Math.sin(2 * Math.PI * frequency * time) * amplitude * envelope;
      envelope *= decay;
    }
    cursor += 0.4 + random() * 0.9;
  }

  return out;
}

function renderOceanWaves(length: number, sampleRate: number, loopSeconds: number): Float32Array {
  const out = new Float32Array(length);

  const rumble = onePoleLowpass(whiteNoise(length, "ocean-rumble"), 520, sampleRate);
  const spray = onePoleLowpass(whiteNoise(length, "ocean-spray"), 2600, sampleRate);

  for (let index = 0; index < length; index += 1) {
    const time = index / sampleRate;
    // Two swells per loop, both whole cycles of the loop length, so the
    // amplitude envelope is periodic by construction.
    const swell = 0.5 - 0.5 * Math.cos((2 * Math.PI * time) / loopSeconds);
    const second = 0.5 - 0.5 * Math.cos((4 * Math.PI * time) / loopSeconds + 0.9);
    const envelope = 0.12 + 0.88 * Math.pow(swell, 1.7) * (0.75 + 0.25 * second);
    out[index] = (rumble[index] * 2.4 + spray[index] * 0.55) * envelope;
  }

  return out;
}

function renderWarmDrift(length: number, sampleRate: number, loopSeconds: number): Float32Array {
  const out = new Float32Array(length);
  // A major-ish stack on A2. Detune is tiny; drift comes from the slow LFOs.
  const voices = [
    { frequency: 110, gain: 1, phase: 0, driftRate: 1 },
    { frequency: 164.81, gain: 0.72, phase: 1.7, driftRate: 2 },
    { frequency: 220, gain: 0.5, phase: 3.1, driftRate: 1 },
    { frequency: 329.63, gain: 0.26, phase: 4.6, driftRate: 3 },
  ];

  for (let index = 0; index < length; index += 1) {
    const time = index / sampleRate;
    let sample = 0;
    for (const voice of voices) {
      const lfo =
        0.78 + 0.22 * Math.sin((2 * Math.PI * voice.driftRate * time) / loopSeconds + voice.phase);
      sample +=
        Math.sin(2 * Math.PI * voice.frequency * time + voice.phase) * voice.gain * lfo;
    }
    out[index] = sample;
  }

  // A whisper of air keeps the pad from sounding synthetic.
  const air = onePoleLowpass(whiteNoise(length, "drift-air"), 700, sampleRate);
  mixInto(out, air, 0.35);

  return out;
}

export type RenderOptions = {
  sampleRate?: number;
  loopSeconds?: number;
};

/**
 * Render one soundscape into a normalised, seam-smooth mono buffer.
 *
 * The buffer is rendered `crossfade` seconds longer than the loop, then the
 * extra tail is folded into the head — that is why the result is exactly
 * `loopSeconds * sampleRate` samples long and still loops without a click.
 */
export function renderSoundscape(id: SoundscapeId, options: RenderOptions = {}): Float32Array {
  const sampleRate = Math.max(8000, Math.floor(options.sampleRate ?? AMBIENT_SAMPLE_RATE));
  const loopSeconds = Math.max(1, options.loopSeconds ?? AMBIENT_LOOP_SECONDS);
  const loopLength = Math.floor(loopSeconds * sampleRate);
  const renderLength = loopLength + Math.floor(AMBIENT_CROSSFADE_SECONDS * sampleRate);

  const raw =
    id === "cabin-rain"
      ? renderCabinRain(renderLength, sampleRate, loopSeconds)
      : id === "ocean-waves"
        ? renderOceanWaves(renderLength, sampleRate, loopSeconds)
        : renderWarmDrift(renderLength, sampleRate, loopSeconds);

  // The extra `renderLength - loopLength` samples are the continuation the loop
  // point needs; folding them into the head is what removes the click.
  return normalizePeak(crossfadeLoop(raw, AMBIENT_CROSSFADE_SECONDS, sampleRate));
}

/* ------------------------------------------------------------------ */
/* WAV container                                                       */
/* ------------------------------------------------------------------ */

export type WavOptions = RenderOptions & { channels?: 1 };

export type SoundscapeWav = {
  id: SoundscapeId;
  sampleRate: number;
  durationSeconds: number;
  channels: 1;
  /** RIFF/WAVE PCM 16-bit mono — a Blob can be made from exactly these bytes. */
  bytes: Uint8Array;
};

/**
 * Encode mono float samples as a real RIFF/WAVE PCM 16-bit file.
 *
 * Hand-written rather than pulled from a helper because the header has to be
 * provably correct (a wrong `byteRate` is the classic "plays at double speed"
 * bug), and because `e2e/wind-down-audio.spec.ts` reads it back byte by byte.
 */
export function encodeWavPcm16(
  samples: Float32Array,
  sampleRate: number = AMBIENT_SAMPLE_RATE
): Uint8Array {
  const channels = 1;
  const bytesPerSample = 2;
  const dataLength = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataLength);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, text: string): void => {
    for (let index = 0; index < text.length; index += 1) {
      view.setUint8(offset + index, text.charCodeAt(index));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataLength, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // format: PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * bytesPerSample, true); // byte rate
  view.setUint16(32, channels * bytesPerSample, true); // block align
  view.setUint16(34, 8 * bytesPerSample, true); // bits per sample
  writeAscii(36, "data");
  view.setUint32(40, dataLength, true);

  let offset = 44;
  for (let index = 0; index < samples.length; index += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[index]));
    // Asymmetric scaling keeps -1 and +1 inside the 16-bit range.
    const value = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    view.setInt16(offset, value, true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

export function createSoundscapeWav(id: SoundscapeId, options: WavOptions = {}): SoundscapeWav {
  const sampleRate = Math.max(8000, Math.floor(options.sampleRate ?? AMBIENT_SAMPLE_RATE));
  const loopSeconds = Math.max(1, options.loopSeconds ?? AMBIENT_LOOP_SECONDS);
  const samples = renderSoundscape(id, { sampleRate, loopSeconds });

  return {
    id,
    sampleRate,
    durationSeconds: samples.length / sampleRate,
    channels: 1,
    bytes: encodeWavPcm16(samples, sampleRate),
  };
}

/* ------------------------------------------------------------------ */
/* Sleep timer                                                         */
/* ------------------------------------------------------------------ */

export function isSleepTimerMinutes(value: unknown): value is SleepTimerMinutes {
  return typeof value === "number" && (SLEEP_TIMER_MINUTES as readonly number[]).includes(value);
}

/**
 * Playback gain for a sleep timer: 1 for the whole flight, then a gentle ramp
 * across the last `fadeSeconds` so the sound dissolves instead of stopping.
 */
export function sleepTimerGain(
  elapsedSeconds: number,
  totalSeconds: number,
  fadeSeconds: number = AMBIENT_FADE_OUT_SECONDS
): number {
  if (totalSeconds <= 0) return 0;
  const elapsed = Math.max(0, elapsedSeconds);
  if (elapsed >= totalSeconds) return 0;

  const fade = Math.min(Math.max(fadeSeconds, 0), totalSeconds);
  const fadeStart = totalSeconds - fade;
  if (elapsed <= fadeStart) return 1;
  if (fade <= 0) return 0;

  const progress = (elapsed - fadeStart) / fade;
  // Smoothstep: no audible kink where the fade begins or ends.
  const eased = progress * progress * (3 - 2 * progress);
  return Math.max(0, Math.min(1, 1 - eased));
}

/** Whole seconds left on a deadline, floored at zero. */
export function remainingSeconds(endsAtMs: number, nowMs: number = Date.now()): number {
  return Math.max(0, (endsAtMs - nowMs) / 1000);
}

/** `14:59` — rounded up, so a fresh 15-minute timer reads `15:00` once. */
export function formatCountdown(seconds: number): string {
  const total = Math.max(0, Math.ceil(seconds));
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes}:${rest.toString().padStart(2, "0")}`;
}

/**
 * T12c — a stored volume is a *claim*, not a fact.
 *
 * A hand-edited or half-written `preferences` row can hold `null`, `"0.4"`, `NaN`
 * or `7`; the slider and the `<audio>` element can only accept 0–1. Anything that
 * is not a real finite number falls back to the documented default, and anything
 * numeric is clamped, so reopening Wind Down can never start at silence (or at a
 * gain the browser would refuse).
 */
export function normalizeVolume(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return typeof fallback === "number" && Number.isFinite(fallback)
      ? Math.max(0, Math.min(1, fallback))
      : 0.7;
  }
  return Math.max(0, Math.min(1, value));
}


/* ------------------------------------------------------------------ */
/* Lock-screen labels                                                  */
/* ------------------------------------------------------------------ */

/**
 * Media Session metadata for the lock screen. Album/artist are the app's own
 * name and the soundscape's, so a paused flight never shows a track title the
 * traveller did not pick (and nothing about the story they were reading).
 */
export function mediaSessionMetadataFor(id: SoundscapeId): {
  title: string;
  artist: string;
  album: string;
} {
  return {
    title: soundscapeById(id).name,
    artist: "Preflight",
    album: "Wind Down",
  };
}

/**
 * T12a — the Wind Down soundscape library.
 *
 * A flight is the one place where "just stream it" is not an option, so the two
 * sounds ship *inside* the app: `public/audio/*.m4a` are short, seamless AAC
 * loops (~65 KB each) that Workbox precaches with the app shell, so they play in
 * airplane mode with no request, no CDN and no permission prompt.
 *
 * This module stays small and DOM-free (numbers, strings and plain objects
 * only): it owns the track list, the URL a `<audio loop>` should point at, the
 * sleep-timer gain curve and the remembered-volume guard. The browser-facing
 * half (the `<audio>` element, Media Session, Wake Lock) belongs to
 * `src/components/WindDownMode.tsx`, which keeps the whole overlay lazy.
 *
 * Nothing here synthesizes audio any more. The old hand-written WAV recipes cost
 * hundreds of lines of DSP and a Blob per play; two recorded loops do the same
 * job in a fraction of the bundle, and they stay warm at any volume.
 */

/** Where the bundled loops live, relative to the app's `BASE_URL`. */
export const AMBIENT_AUDIO_DIRECTORY = "audio";

/** The sleep timer's gentle exit. Silence arrives, it does not cut. */
export const AMBIENT_FADE_OUT_SECONDS = 30;

export const SLEEP_TIMER_MINUTES = [15, 30, 60] as const;
export type SleepTimerMinutes = (typeof SLEEP_TIMER_MINUTES)[number];

/** The two loops that exist on disk today. */
export type SoundscapeId = "cabin-rain" | "deep-sleep";

/**
 * Ids a previous build could have written to a saved preference. They are mapped
 * — never dropped — so an old edition still opens on a real sound.
 */
export type LegacySoundscapeId = "ocean-waves" | "warm-drift";

export type Soundscape = {
  id: SoundscapeId;
  name: string;
  /** One calm line of copy — the selector reads this, never a track title. */
  blurb: string;
  /** File name inside {@link AMBIENT_AUDIO_DIRECTORY}; resolved against BASE_URL. */
  file: string;
};

export const SOUNDSCAPES: readonly Soundscape[] = [
  {
    id: "cabin-rain",
    name: "Cabin Rain",
    blurb: "Soft rain on the window and a warm cabin hum.",
    file: "cabin-rain.m4a",
  },
  {
    id: "deep-sleep",
    name: "Deep Sleep",
    blurb: "Slow, velvety ambient pads for night flights.",
    file: "deep-sleep.m4a",
  },
] as const;

export const DEFAULT_SOUNDSCAPE_ID: SoundscapeId = "cabin-rain";

/**
 * The retired synthesized recipes. Both were replaced by **Deep Sleep** — the
 * nearest thing in feel — so a saved id never leaves the night silent.
 */
export const LEGACY_SOUNDSCAPES: Readonly<Record<LegacySoundscapeId, SoundscapeId>> = {
  "ocean-waves": "deep-sleep",
  "warm-drift": "deep-sleep",
};

const SOUNDSCAPE_IDS = SOUNDSCAPES.map((entry) => entry.id);

export function isSoundscapeId(value: unknown): value is SoundscapeId {
  return typeof value === "string" && (SOUNDSCAPE_IDS as readonly string[]).includes(value);
}

/**
 * True for a *real* saved claim: one of the two live ids **or** a retired one.
 * Junk (`42`, `""`, `"rain"`) is not a claim and should stay on the default.
 */
export function isKnownSoundscapeId(value: unknown): boolean {
  return (
    isSoundscapeId(value) ||
    (typeof value === "string" && value in LEGACY_SOUNDSCAPES)
  );
}

/**
 * Turn any stored value into a playable id.
 *
 * A retired `ocean-waves` / `warm-drift` preference becomes **Deep Sleep**; a
 * missing, hand-edited or nonsense value falls back to `fallback` (Cabin Rain by
 * default) instead of throwing or starting the night in silence.
 */
export function resolveSoundscapeId(
  value: unknown,
  fallback: SoundscapeId = DEFAULT_SOUNDSCAPE_ID
): SoundscapeId {
  if (isSoundscapeId(value)) return value;
  if (typeof value === "string" && value in LEGACY_SOUNDSCAPES) {
    return LEGACY_SOUNDSCAPES[value as LegacySoundscapeId];
  }
  return fallback;
}

export function soundscapeById(id: SoundscapeId): Soundscape {
  return SOUNDSCAPES.find((entry) => entry.id === id) ?? SOUNDSCAPES[0];
}

/**
 * The `<audio src>` for one loop, e.g. `/Preflight/audio/deep-sleep.m4a`.
 *
 * `baseUrl` is the app's `import.meta.env.BASE_URL`; a missing or slash-less
 * value is normalised so the path can never become `audio//…` or `…audio`.
 */
export function soundscapeSrc(id: SoundscapeId, baseUrl: string = "/"): string {
  const base = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  return `${base}${AMBIENT_AUDIO_DIRECTORY}/${soundscapeById(id).file}`;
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

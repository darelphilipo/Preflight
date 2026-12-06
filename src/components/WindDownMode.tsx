import { useCallback, useEffect, useRef, useState } from "react";
import { Moon, Pause, Play, SunMedium, Timer, Volume2, X } from "lucide-react";
import { trackEvent } from "../lib/analytics";
import { DEFAULT_PREFERENCES, getPreference, setPreference } from "../db/preflightDb";
import {
  AMBIENT_FADE_OUT_SECONDS,
  SLEEP_TIMER_MINUTES,
  SOUNDSCAPES,
  formatCountdown,
  isKnownSoundscapeId,
  mediaSessionMetadataFor,
  normalizeVolume,
  remainingSeconds,
  resolveSoundscapeId,
  sleepTimerGain,
  soundscapeSrc,
  type SleepTimerMinutes,
  type SoundscapeId,
} from "../lib/ambientAudio";

/**
 * T12b — Wind Down: the last page of the in-flight arc (Read → Puzzle → Sleep).
 *
 * A calm, always-obsidian surface (`#0b0e14`) with the Cabin Night sky-blue
 * accent and two soundscapes that ship inside the build (`public/audio/*.m4a`):
 * Workbox precaches both short loops with the app shell, so play works in
 * airplane mode and after the plane's Wi-Fi has been switched off — no request,
 * no CDN, no permission prompt.
 *
 * The overlay owns its own `<audio loop>` element rather than a shared player so
 * closing it really stops the sound; the sleep timer's fade is applied as a gain
 * over the loop (smoothstep from `src/lib/ambientAudio.ts`), never as a chain of
 * timeouts that could click.
 *
 * It is a modal dialog: Escape closes it, Tab stays inside it, the page behind it
 * cannot scroll, and focus returns to the button that opened it. Every control is
 * at least 44px so it can be found in the dark. T12c: the sound and volume are
 * remembered (`preferences.windDownSoundscape` / `windDownVolume`), so a second
 * night starts where the last one ended, and closing the overlay always leaks
 * neither sound nor a display wake lock.
 *
 * Analytics carry counts and soundscape ids only — never a story, a title or a
 * sleep pattern.
 */

type TimerChoice = SleepTimerMinutes | null;

// The documented `preferences` defaults are the one source of truth, so a change
// there can never leave the overlay starting from a different sound.
const DEFAULT_SOUNDSCAPE: SoundscapeId = DEFAULT_PREFERENCES.windDownSoundscape;
const DEFAULT_VOLUME = DEFAULT_PREFERENCES.windDownVolume;

/**
 * Issue #85 — a focus ring must never read as a selected track.
 *
 * The active soundscape/timer style is a filled sky-blue card; the keyboard
 * focus ring is neutral warm white. Keeping them distinct means the dialog's
 * initial focus (on the Close button) and a focused-but-unselected card can
 * never look like a second active choice.
 */
const FOCUS_RING =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#eceef1]";

/**
 * Issue #85 — the night surface speaks Cabin Night, not the old amber.
 *
 * The overlay is OLED-dark in every cabin light, so the selected treatment uses
 * the theme's own sky-blue accent (`--pf-accent` in Cabin Night, `#6aa8ff`) over
 * a deep obsidian surface (`#0b0e14`). Both values are repeated as Tailwind
 * arbitrary classes below.
 */
const ACTIVE_PILL = "border-[#6aa8ff]/70 bg-[#6aa8ff]/15 text-[#6aa8ff]";

/** The unselected treatment. Hover tint only on real hover devices (no sticky tap). */
const IDLE_PILL = "border-white/12 text-[#eceef1] [@media(hover:hover)]:hover:bg-white/5";

/** How long the volume slider settles before its choice is written to Dexie. */
const VOLUME_SAVE_DELAY_MS = 400;

/**
 * A previous build (or a hand-written config) may have parked the sound choice
 * in `localStorage`. Read it once, migrate it into the Dexie preference below,
 * and drop the key so the database stays the single source of truth.
 */
const LEGACY_SOUNDSCAPE_STORAGE_KEY = "preflight:windDownSoundscape";

function takeLegacyLocalSoundscape(): SoundscapeId | null {
  try {
    const raw = window.localStorage.getItem(LEGACY_SOUNDSCAPE_STORAGE_KEY);
    if (raw === null) return null;
    window.localStorage.removeItem(LEGACY_SOUNDSCAPE_STORAGE_KEY);
    return isKnownSoundscapeId(raw) ? resolveSoundscapeId(raw) : null;
  } catch {
    // A blocked localStorage is not a reason to fail: Dexie still has the row.
    return null;
  }
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

export default function WindDownMode({ onClose }: { onClose: () => void }) {
  const [soundscape, setSoundscape] = useState<SoundscapeId>(DEFAULT_SOUNDSCAPE);
  const [playing, setPlaying] = useState(false);
  const [volume, setVolume] = useState(DEFAULT_VOLUME);
  const [timerMinutes, setTimerMinutes] = useState<TimerChoice>(null);
  const [endsAt, setEndsAt] = useState<number | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [gain, setGain] = useState(1);
  const [dim, setDim] = useState(false);
  const [status, setStatus] = useState("");

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const dimButtonRef = useRef<HTMLButtonElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  // T12c: hydration must never overwrite a choice the traveller already made
  // while the preference read was still in flight.
  const soundscapeTouchedRef = useRef(false);
  const volumeTouchedRef = useRef(false);
  const volumeRef = useRef(volume);
  const volumeSaveRef = useRef<number | null>(null);
  // The timer's own end-of-flight handler, kept in a ref so the interval does not
  // need to be rebuilt every time a receipt line changes.
  const finishRef = useRef<() => void>(() => {});

  volumeRef.current = volume;

  const releaseWakeLock = useCallback(() => {
    const lock = wakeLockRef.current;
    wakeLockRef.current = null;
    if (lock) void lock.release().catch(() => {});
  }, []);

  const stopSound = useCallback(() => {
    audioRef.current?.pause();
    releaseWakeLock();
    setPlaying(false);
    setEndsAt(null);
    setGain(1);
  }, [releaseWakeLock]);

  finishRef.current = () => {
    stopSound();
    setSecondsLeft(0);
    setStatus("The sleep timer finished. The sound has faded out.");
  };

  // One mount: remember the trigger, focus the dialog, and make sure that closing
  // the overlay (however it closes) really leaves silence behind it.
  useEffect(() => {
    const trigger = document.activeElement;
    triggerRef.current = trigger instanceof HTMLElement ? trigger : null;
    closeRef.current?.focus();

    return () => {
      // A silent overlay is the point: never leave audio behind the magazine.
      audioRef.current?.pause();
      releaseWakeLock();

      // T12c: a volume tap that has not settled yet must not be lost on close.
      if (volumeSaveRef.current !== null) {
        window.clearTimeout(volumeSaveRef.current);
        volumeSaveRef.current = null;
        void setPreference("windDownVolume", clamp01(volumeRef.current));
      }

      const backTo = triggerRef.current;
      triggerRef.current = null;
      if (backTo) requestAnimationFrame(() => backTo.focus());
    };
  }, [releaseWakeLock]);

  // T12c — reopen where the last night ended. The stored sound and volume are
  // read once, guarded by the "touched" refs so a quick tap is never overwritten,
  // and then the open is reported once with the sound it actually started on.
  useEffect(() => {
    let cancelled = false;

    void (async () => {
      const [storedSoundscape, storedVolume] = await Promise.all([
        getPreference("windDownSoundscape"),
        getPreference("windDownVolume"),
      ]);
      if (cancelled) return;

      // A retired id (`ocean-waves` / `warm-drift`) is a real saved claim, so it
      // maps onto Deep Sleep and is written back — never silently dropped. A
      // legacy localStorage value is a one-time bridge and wins over the default.
      const legacyLocal = takeLegacyLocalSoundscape();
      const remembered = legacyLocal ?? resolveSoundscapeId(storedSoundscape, DEFAULT_SOUNDSCAPE);
      if (!soundscapeTouchedRef.current) setSoundscape(remembered);
      if (!volumeTouchedRef.current) setVolume(normalizeVolume(storedVolume, DEFAULT_VOLUME));
      if (remembered !== storedSoundscape && !soundscapeTouchedRef.current) {
        void setPreference("windDownSoundscape", remembered);
      }

      void trackEvent("winddown_started", { soundscape: remembered });
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const close = useCallback(() => {
    stopSound();
    onClose();
  }, [onClose, stopSound]);

  // Escape closes; Tab stays inside the overlay.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
        return;
      }
      if (event.key !== "Tab" || !dialogRef.current) return;

      const focusable = Array.from(
        dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter((element) => !element.closest("[inert]"));
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [close]);

  // The overlay paints over a scrollable document, so lock the page behind it and
  // restore the *previous inline* values on unmount (ADR-017).
  //
  // T15c-d: locking only `body` left the **root** scrollbar painting beside the
  // black surface — in Light theme that is a thin cream strip down the right edge
  // on desktop. The root must be locked too (its scrollbar and its
  // `scrollbar-gutter` both disappear, and the body padding below keeps the
  // magazine from jumping sideways), so the overlay's `inset-0` really meets the
  // viewport edge on every cabin light.
  useEffect(() => {
    const root = document.documentElement;
    const body = document.body;
    const previousRootOverflow = root.style.overflow;
    const previousRootGutter = root.style.scrollbarGutter;
    const previousOverflow = body.style.overflow;
    const previousPadding = body.style.paddingRight;
    const scrollbar = window.innerWidth - root.clientWidth;

    root.style.overflow = "hidden";
    // `html` carries `scrollbar-gutter: stable`, and a `hidden` root is still a
    // scroll container — without this reset the gutter would stay reserved and the
    // fixed overlay would stop 15px short of the right edge.
    root.style.scrollbarGutter = "auto";
    body.style.overflow = "hidden";
    if (scrollbar > 0) body.style.paddingRight = `${scrollbar}px`;

    return () => {
      root.style.overflow = previousRootOverflow;
      root.style.scrollbarGutter = previousRootGutter;
      body.style.overflow = previousOverflow;
      body.style.paddingRight = previousPadding;
    };
  }, []);

  // Keep the `<audio>` element at the traveller's volume × the sleep-timer gain.
  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = clamp01(volume * gain);
  }, [volume, gain]);

  // One countdown for the whole overlay: the timer only advances while the sound
  // is really playing, so pausing does not silently eat the traveller's night.
  useEffect(() => {
    if (!playing || timerMinutes === null || endsAt === null) return;

    const totalSeconds = timerMinutes * 60;
    const tick = () => {
      const left = remainingSeconds(endsAt);
      setSecondsLeft(left);
      setGain(
        sleepTimerGain(totalSeconds - left, totalSeconds, Math.min(AMBIENT_FADE_OUT_SECONDS, totalSeconds))
      );
      if (left <= 0) finishRef.current();
    };

    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [playing, timerMinutes, endsAt]);

  const ensureSource = useCallback((id: SoundscapeId) => {
    const audio = audioRef.current;
    if (!audio) return;

    // The loops are static files served from the app shell's own precache, so a
    // plain URL is the whole source — no Blob, no synthesis, nothing to revoke.
    const src = soundscapeSrc(id, import.meta.env.BASE_URL);
    if (audio.getAttribute("src") === src) return;

    audio.src = src;
    audio.load();
  }, []);

  /**
   * Issue fix — the source is ready before the first tap.
   *
   * The old overlay left `<audio>` empty until Play, so the first tap had to
   * `load()` and `play()` in the same gesture. Some browsers resolve that play
   * promise before the freshly loaded loop really starts, leaving the button on
   * Play and the next tap pausing silence. Point the element at the selected
   * loop on mount (and whenever the choice changes) so Play is a plain
   * `audio.play()` against an already-loaded source.
   */
  useEffect(() => {
    ensureSource(soundscape);
  }, [ensureSource, soundscape]);

  const startPlayback = useCallback(
    async (id: SoundscapeId) => {
      const audio = audioRef.current;
      if (!audio) return;

      ensureSource(id);
      audio.volume = clamp01(volume * gain);
      await audio.play();

      try {
        if ("mediaSession" in navigator) {
          navigator.mediaSession.metadata = new MediaMetadata(mediaSessionMetadataFor(id));
          navigator.mediaSession.playbackState = "playing";
        }
      } catch {
        // Lock-screen metadata is a bonus, never a reason to fail playback.
      }

      try {
        const wakeLock = navigator.wakeLock;
        if (wakeLock && !wakeLockRef.current) {
          wakeLockRef.current = await wakeLock.request("screen");
        }
      } catch {
        // Wake Lock is not available everywhere; the sound still plays.
      }
    },
    [ensureSource, gain, volume]
  );

  const togglePlay = useCallback(async () => {
    const audio = audioRef.current;
    if (!audio) return;

    // The element is the source of truth: a stale `playing` render must never
    // turn the first tap into a pause of silence (the old 3-tap bug).
    if (playing || !audio.paused) {
      stopSound();
      setStatus("Paused.");
      try {
        if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
      } catch {
        // ignore
      }
      return;
    }

    setStatus("");
    // Optimistic: the very first tap flips Play → Pause immediately, then a
    // refused autoplay rolls it back with an honest line.
    setPlaying(true);
    try {
      await startPlayback(soundscape);
      if (timerMinutes !== null && endsAt === null) {
        setEndsAt(Date.now() + timerMinutes * 60 * 1000);
        setSecondsLeft(timerMinutes * 60);
      }
    } catch {
      setPlaying(false);
      setStatus("This browser stopped the sound. Tap play once more.");
    }
  }, [endsAt, playing, soundscape, startPlayback, stopSound, timerMinutes]);

  const chooseSoundscape = useCallback(
    (id: SoundscapeId) => {
      soundscapeTouchedRef.current = true;

      if (id !== soundscape) {
        setSoundscape(id);
        // T12c: remembered for the next night, and reported as ids only.
        void setPreference("windDownSoundscape", id);
        void trackEvent("winddown_soundscape_changed", { soundscape: id });
      }

      if (!playing) return;

      void (async () => {
        try {
          await startPlayback(id);
        } catch {
          setPlaying(false);
          setStatus("This browser stopped the sound. Tap play once more.");
        }
      })();
    },
    [playing, soundscape, startPlayback]
  );

  // The slider is a stream of events, so the write is debounced; closing the
  // overlay flushes whatever has not settled yet (see the mount cleanup).
  const changeVolume = useCallback((next: number) => {
    volumeTouchedRef.current = true;
    const value = clamp01(next);
    setVolume(value);

    if (volumeSaveRef.current !== null) window.clearTimeout(volumeSaveRef.current);
    volumeSaveRef.current = window.setTimeout(() => {
      volumeSaveRef.current = null;
      void setPreference("windDownVolume", value);
    }, VOLUME_SAVE_DELAY_MS);
  }, []);

  const chooseTimer = useCallback((minutes: TimerChoice) => {
    setTimerMinutes(minutes);
    setGain(1);
    if (minutes === null) {
      setEndsAt(null);
      setSecondsLeft(0);
      setStatus("Sleep timer off.");
      void trackEvent("winddown_timer_set", { minutes: 0 });
      return;
    }

    setEndsAt(Date.now() + minutes * 60 * 1000);
    setSecondsLeft(minutes * 60);
    setStatus(`Sleep timer set for ${minutes} minutes.`);
    void trackEvent("winddown_timer_set", { minutes });
  }, []);

  const openDim = useCallback(() => {
    setDim(true);
    requestAnimationFrame(() => dimButtonRef.current?.focus());
  }, []);

  const closeDim = useCallback(() => {
    setDim(false);
    requestAnimationFrame(() => closeRef.current?.focus());
  }, []);

  const active = SOUNDSCAPES.find((item) => item.id === soundscape) ?? SOUNDSCAPES[0];

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="winddown-heading"
      data-testid="winddown-overlay"
      data-dim={dim ? "true" : "false"}
      className="winddown-screen fixed inset-0 z-50 overflow-y-auto bg-[#0b0e14] text-[#eceef1]"
    >
      <audio ref={audioRef} loop preload="auto" playsInline data-testid="winddown-audio" />

      <div
        inert={dim || undefined}
        className={`mx-auto flex min-h-full w-full max-w-md flex-col gap-6 px-5 py-6 transition-opacity duration-700 md:max-w-lg ${
          dim ? "opacity-0" : "opacity-100"
        }`}
      >
        <header className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[0.75rem] font-semibold uppercase tracking-[0.18em] text-[#9aa2ad]">
              Wind down
            </p>
            <h2
              id="winddown-heading"
              className="mt-1.5 font-serif text-[1.6rem] leading-tight font-semibold text-balance"
            >
              Let the cabin go quiet.
            </h2>
            <p className="mt-1 text-[0.8rem] leading-relaxed text-[#9aa2ad]">
              Two calming sounds, already saved on this device. Nothing to download, even in
              the air.
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            aria-label="Close Wind Down"
            data-testid="winddown-close"
            onClick={close}
            className={`grid size-11 shrink-0 place-items-center rounded-full border border-white/15 text-[#eceef1] transition-colors [@media(hover:hover)]:hover:bg-white/10 ${FOCUS_RING}`}
          >
            <X className="size-4" aria-hidden />
          </button>
        </header>

        {/* A slow 4-4-6 breath. Static under `prefers-reduced-motion`. */}
        <div aria-hidden="true" className="relative mx-auto grid h-40 w-full place-items-center">
          <div
            data-testid="winddown-halo"
            className={`winddown-halo absolute size-32 rounded-full bg-[#6aa8ff]/20 blur-2xl motion-reduce:animate-none ${
              playing ? "" : "opacity-40"
            }`}
          />
          <div className="relative grid size-24 place-items-center rounded-full border border-white/10 bg-white/[0.02]">
            <Moon className="size-7 text-[#6aa8ff]" aria-hidden />
          </div>
        </div>

        <section aria-label="Soundscape" className="space-y-2">
          <p className="text-[0.75rem] font-semibold uppercase tracking-[0.16em] text-[#9aa2ad]">
            Soundscape
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            {SOUNDSCAPES.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={soundscape === item.id}
                data-testid={`winddown-soundscape-${item.id}`}
                data-active={soundscape === item.id}
                onClick={() => chooseSoundscape(item.id)}
                className={`min-h-11 rounded-2xl border px-3 py-2.5 text-left text-[0.8rem] font-semibold transition-colors ${FOCUS_RING} ${
                  soundscape === item.id ? ACTIVE_PILL : IDLE_PILL
                }`}
              >
                <span className="block">{item.name}</span>
                <span className="mt-1 block text-[0.75rem] font-normal leading-snug text-[#9aa2ad]">
                  {item.blurb}
                </span>
              </button>
            ))}
          </div>
        </section>

        <div className="flex items-center gap-3">
          <button
            type="button"
            data-testid="winddown-play"
            data-playing={playing ? "true" : "false"}
            aria-label={playing ? "Pause soundscape" : "Play soundscape"}
            onClick={() => void togglePlay()}
            className={`inline-flex min-h-14 flex-1 items-center justify-center gap-2 rounded-full border border-[#6aa8ff] bg-[#6aa8ff] px-5 text-[0.9rem] font-semibold text-[#0b0e14] transition-opacity [@media(hover:hover)]:hover:opacity-90 ${FOCUS_RING}`}
          >
            {playing ? <Pause className="size-5" aria-hidden /> : <Play className="size-5" aria-hidden />}
            {playing ? "Pause" : "Play"}
          </button>
          <div className="flex min-h-11 min-w-0 flex-1 items-center gap-2">
            <Volume2 className="size-4 shrink-0 text-[#9aa2ad]" aria-hidden />
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={Math.round(volume * 100)}
              aria-label="Volume"
              data-testid="winddown-volume"
              onChange={(event) => changeVolume(Number(event.target.value) / 100)}
              className="h-11 w-full min-w-0 accent-[#6aa8ff]"
            />
          </div>
        </div>

        <section aria-label="Sleep timer" className="space-y-2">
          <p className="flex items-center gap-1.5 text-[0.75rem] font-semibold uppercase tracking-[0.16em] text-[#9aa2ad]">
            <Timer className="size-3.5" aria-hidden />
            Sleep timer
          </p>
          <div role="group" aria-label="Sleep timer" data-testid="winddown-timer" className="flex flex-wrap gap-2">
            {SLEEP_TIMER_MINUTES.map((minutes) => (
              <button
                key={minutes}
                type="button"
                aria-pressed={timerMinutes === minutes}
                data-testid={`winddown-timer-${minutes}`}
                data-active={timerMinutes === minutes}
                onClick={() => chooseTimer(minutes)}
                className={`inline-flex min-h-11 items-center rounded-full border px-4 text-[0.8rem] font-semibold transition-colors ${FOCUS_RING} ${
                  timerMinutes === minutes ? ACTIVE_PILL : IDLE_PILL
                }`}
              >
                {minutes} min
              </button>
            ))}
            <button
              type="button"
              aria-pressed={timerMinutes === null}
              data-testid="winddown-timer-off"
              data-active={timerMinutes === null}
              onClick={() => chooseTimer(null)}
              className={`inline-flex min-h-11 items-center rounded-full border px-4 text-[0.8rem] font-semibold transition-colors ${FOCUS_RING} ${
                timerMinutes === null ? ACTIVE_PILL : IDLE_PILL
              }`}
            >
              Off
            </button>
          </div>
          {timerMinutes !== null && (
            <p
              data-testid="winddown-countdown"
              className="text-[0.8rem] tabular-nums text-[#9aa2ad]"
            >
              Fades out in {formatCountdown(secondsLeft)} · {AMBIENT_FADE_OUT_SECONDS}s gentle fade
            </p>
          )}
        </section>

        <div className="mt-auto space-y-3 pb-2">
          <p
            role="status"
            aria-live="polite"
            data-testid="winddown-status"
            className="min-h-5 text-[0.78rem] leading-relaxed text-[#9aa2ad]"
          >
            {status || (playing ? `Playing ${active.name}` : "")}
          </p>
          <button
            type="button"
            data-testid="winddown-dim"
            onClick={openDim}
            className={`inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-full border border-white/15 px-4 text-[0.8rem] font-semibold text-[#eceef1] transition-colors [@media(hover:hover)]:hover:bg-white/5 ${FOCUS_RING}`}
          >
            <SunMedium className="size-4" aria-hidden />
            Dim screen
          </button>
        </div>
      </div>

      {dim && (
        // T14b — the only control on a dimmed screen must still be readable:
        // #5d636c read 3.47:1 on black, #8b929b clears AA at 6.7:1 while
        // staying calm enough for a night surface.
        <button
          ref={dimButtonRef}
          type="button"
          data-testid="winddown-undim"
          aria-label="Brighten screen"
          onClick={closeDim}
          className="absolute inset-0 grid place-items-end justify-items-center bg-[#0b0e14] pb-10 text-[0.75rem] text-[#8b929b] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#eceef1]"
        >
          Tap to brighten
        </button>
      )}
    </div>
  );
}

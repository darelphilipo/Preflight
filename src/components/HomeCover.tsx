import { useEffect, useRef, useState } from "react";
import { ArrowRight, Loader2, Pause, Play } from "lucide-react";
import { resolveCatalogUrl, type CatalogSample } from "../lib/flightPacker";
import { sampleReadMinutes } from "../lib/preview";
import { trackEvent } from "../lib/analytics";

const SLIDE_MS = 6_000;

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(query.matches);
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);
  return reduced;
}

/** Extra photos are a nicety, so a visitor who asked to save data gets one. */
function savesData(): boolean {
  const { connection } = navigator as Navigator & { connection?: { saveData?: boolean } };
  return connection?.saveData === true;
}

/** Only photos the build passed as sharp enough are blown up to this size. */
const photoOf = (story: CatalogSample | null) => (story?.cover && story.heroImage) || null;

type HomeCoverProps = {
  /** Nothing downloaded yet, so say what the app does. */
  newcomer: boolean;
  /** The story for this visit first, then others the cover may fade to. */
  stories: CatalogSample[];
  /** What to show behind the headline when there is no story to try. */
  fallbackPhotos: string[] | null;
  /** Keeps the story strip's place while the catalog is still being read. */
  loading: boolean;
  showImages: boolean;
  /** The app header lies over the photo; not while it carries the offline note. */
  underHeader: boolean;
  /** Another screen is on top, so the slideshow waits. */
  covered: boolean;
  openingId: string | null;
  onOpen: (sample: CatalogSample) => void;
  onShown: (id: string) => void;
};

/**
 * The top of the home page: today's stories as a magazine cover.
 *
 * It paints only the teasers in `index.json`, so it never asks for a topic file.
 * The next photo is requested when its turn comes, not before, and a missing one
 * leaves the dark ground, on which the words read just as well.
 */
export default function HomeCover({
  stories,
  fallbackPhotos,
  loading,
  showImages,
  newcomer,
  underHeader,
  covered,
  openingId,
  onOpen,
  onShown,
}: HomeCoverProps) {
  const reducedMotion = useReducedMotion();
  const [turn, setTurn] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [loaded, setLoaded] = useState<string[]>([]);
  const [failed, setFailed] = useState<string[]>([]);

  const firstId = stories[0]?.id;
  useEffect(() => setTurn(0), [firstId]);

  const story = stories.length > 0 ? stories[turn % stories.length] : null;
  const next = stories.length > 1 ? stories[(turn + 1) % stories.length] : null;
  const rotates = showImages && !reducedMotion && !savesData() && next !== null;

  const storyId = story?.id;
  useEffect(() => {
    if (storyId) onShown(storyId);
  }, [storyId, onShown]);

  // A download takes the strip away; the photo behind it stays.
  const lastPhoto = useRef<string | null>(null);
  if (story) lastPhoto.current = photoOf(story);
  const photo = showImages
    ? story
      ? photoOf(story)
      : ([lastPhoto.current, ...(fallbackPhotos ?? [])].find(
          (src) => src !== null && !failed.includes(src)
        ) ?? null)
    : null;

  const running = rotates && playing && !covered && openingId === null;
  const ready = photo !== null && (loaded.includes(photo) || failed.includes(photo));
  const nextPhoto = photoOf(next);
  const nextReady = nextPhoto !== null && loaded.includes(nextPhoto);
  const nextFailed = nextPhoto !== null && failed.includes(nextPhoto);
  const [due, setDue] = useState(false);

  useEffect(() => {
    if (!running || !ready) return;
    const timer = window.setInterval(() => {
      // Off-screen or in the background: hold the page still.
      if (document.visibilityState === "visible" && window.scrollY < 200) setDue(true);
    }, SLIDE_MS);
    return () => window.clearInterval(timer);
  }, [running, ready, turn]);

  useEffect(() => {
    if (!due || !running || !(nextReady || nextFailed)) return;
    setDue(false);
    setTurn((value) => value + 1);
  }, [due, running, nextReady, nextFailed]);

  const photos = [...new Set([photo, due && running ? nextPhoto : null])].filter(
    (src): src is string => src !== null && !failed.includes(src)
  );
  // Photos already shown stay mounted, so each one can fade out.
  const seen = loaded.filter(
    (src) => !photos.includes(src) && stories.some((entry) => entry.heroImage === src)
  );

  return (
    <div
      data-testid="home-cover"
      data-under-header={underHeader}
      data-newcomer={newcomer}
      data-photo={showImages && (photo !== null || fallbackPhotos === null)}
      data-strip={story || loading ? "true" : "false"}
      className="home-cover"
    >
      {showImages &&
        [...seen, ...photos].map((src) => (
          <img
            key={src}
            src={resolveCatalogUrl(src)}
            alt=""
            data-testid="home-cover-photo"
            data-current={src === photo}
            decoding="async"
            onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => {
              // A downloaded story's photo never went through the build's check.
              const unfit =
                !story && (fallbackPhotos ?? []).includes(src) && (naturalWidth < 600 || naturalWidth < naturalHeight);
              (unfit ? setFailed : setLoaded)((list) =>
                list.includes(src) ? list : [...list, src]
              );
            }}
            onError={() => setFailed((list) => [...list, src])}
            className={`home-cover-photo ${src === photo && loaded.includes(src) ? "opacity-100" : "opacity-0"} ${
              playing && !covered ? "" : "[animation-play-state:paused]"
            }`}
          />
        ))}
      <div aria-hidden className="home-cover-scrim" />

      <div className="relative flex flex-col gap-3 text-white lg:gap-5">
        <div>
          <div className="flex items-end justify-between gap-3">
            {/* Said until the first download; after that the page speaks for itself. */}
            <h1
              id="preflight-heading"
              className={
                newcomer
                  ? "font-display text-[1.75rem] leading-[1.04] font-semibold tracking-[-0.015em] text-balance max-[340px]:text-[1.5rem] [text-shadow:0_1px_14px_rgb(0_0_0/0.45)] min-[375px]:text-[2.1rem] lg:text-[3.6rem]"
                  : "sr-only"
              }
            >
              Save stories to read offline
            </h1>
            {rotates && (
            <button
              type="button"
              data-testid="cover-pause"
              aria-label={playing ? "Pause slideshow" : "Play slideshow"}
              title={playing ? "Pause slideshow" : "Play slideshow"}
              onClick={() => {
                setPlaying(!playing);
                void trackEvent("cover_slideshow_toggled", { playing: !playing });
              }}
              className="-mb-1 ml-auto grid size-11 shrink-0 place-items-center rounded-full bg-black/45 text-white transition-colors hover:bg-black/65 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              {playing ? (
                <Pause className="size-4" aria-hidden />
              ) : (
                <Play className="size-4" aria-hidden />
              )}
            </button>
            )}
          </div>
        </div>

        {story ? (
          <button
            type="button"
            data-testid="try-one-story"
            data-sample-id={story.id}
            aria-label={`Read ${story.title}`}
            aria-busy={openingId === story.id || undefined}
            disabled={openingId === story.id}
            onClick={() => onOpen(story)}
            className="flex min-h-14 w-full items-center gap-3 rounded-2xl bg-surface px-3.5 py-2 text-left text-ink transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:opacity-90"
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate font-display text-[1.08rem] leading-tight font-semibold lg:text-[1.25rem]">
                {story.title}
              </span>
              <span className="mt-0.5 block truncate text-[0.78rem] text-muted">
                {story.sourceName && `${story.sourceName}, `}
                {sampleReadMinutes(story)} min read
              </span>
            </span>
            {openingId === story.id ? (
              <Loader2 className="size-5 shrink-0 animate-spin text-accent" aria-hidden />
            ) : (
              <ArrowRight className="size-5 shrink-0" aria-hidden />
            )}
          </button>
        ) : (
          loading && <div aria-hidden className="h-14 rounded-2xl bg-white/15" />
        )}
      </div>
    </div>
  );
}

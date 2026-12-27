import { ArrowRight } from "lucide-react";
import { storyToContinue } from "../lib/edition";
import {
  Fragment,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  BookOpen,
  Check,
  Clock3,
  EyeOff,
  Highlighter,
  Images,
  ListChecks,
  Search,
  X,
} from "lucide-react";
import ArticleReader, { type StoryPatch } from "./ArticleReader";
import PhotoBackfillLine from "./PhotoBackfillLine";
import PhotoGallery, { GalleryViewer, PhotoInterlude } from "./PhotoGallery";
import SupportCoffeeLink from "./SupportCoffeeLink";
import TriageDeck, { untriagedUnreadStories } from "./TriageDeck";
// Issue #85 — Wind Down is imported eagerly. Its code is now a small set of
// controls over two bundled M4A loops, so a lazy chunk plus a blocking black
// splash only created a way to be trapped on a blank screen when the request
// stalled. Mounting it with the edition means the surface (and its × Close)
// paints on the same tap, online or off.
import WindDownMode from "./WindDownMode";

// T14-0 — Puzzles are feature-flagged off (see `src/lib/features.ts`). Because
// the flag is a build-time constant and the spread is reached through a
// conditional `lazy()`, turning it off leaves the whole Puzzles UI (Tango,
// Queens, Word and the bundled dictionary) out of the production bundle while
// the code stays intact. Flip the flag and the spread comes straight back.
const PuzzleSpread = ENABLE_PUZZLES ? lazy(() => import("./PuzzleSection")) : null;
import { getPreference, setPreference } from "../db/preflightDb";
import { trackEvent } from "../lib/analytics";
import { isArticleFiltered, useContentFilters } from "../lib/contentFilters";
import { discoverOrder } from "../lib/discover";
import {
  coverStoryOf,
  formatReadingTime,
  getEditionView,
  patchEditionHeroes,
  patchEditionStory,
  readMinutesOf,
  repriceEditionView,
  searchEdition,
  setArticleRead,
  type EditionStory,
  type EditionView,
} from "../lib/edition";
import { subscribeEditionReplaced } from "../lib/flightPacker";
import { subscribePhotosSaved } from "../lib/photoBackfill";
import { useStoredPhoto } from "../lib/useStoredPhoto";
import { ENABLE_PUZZLES } from "../lib/features";
import { formatStoryDate } from "../lib/format";
import { mergeGalleryEntries } from "../lib/gallery";
import { countHighlights } from "../lib/saved";
import { requestSavedHighlights } from "../lib/savedNavigation";
import { useTrailingScrollHint } from "../lib/scrollAffordance";
import { clearSkipped, useTriageMap } from "../lib/triage";
import { useOverlayHistory } from "../lib/useOverlayHistory";
import { useReaderHistory } from "../lib/useReaderHistory";
import { isRouteHash, overlayKeysFromHash } from "../lib/historyRouting";
import { subscribeStorageCleared } from "../lib/localData";
import {
  PHOTOS_HASH,
  usePhotosHistory,
  useSearchHistory,
} from "../lib/useSubviewHistory";

/**
 * T4 — Mode 2: the in-flight magazine cover.
 *
 * A packed edition is read like a print magazine: a masthead that says how much
 * reading is left, one bold cover story, quiet topic chapters, then clean story
 * cards on open whitespace (hairlines, never nested boxes). Everything on this
 * screen comes from IndexedDB, so it renders identically in airplane mode.
 *
 * Search is deliberately instant and local: it filters the stories already on
 * the device, and only its length and hit count are ever reported.
 */

const SEARCH_DEBOUNCE_MS = 140;

/**
 * T19-p2 — how many story cards sit between visual interludes.
 *
 * Six is one comfortable scroll on a phone: long enough that the pictures feel
 * like a pause rather than a second feed, short enough that a two-hour list is
 * never an unbroken column of headlines.
 */
const INTERLUDE_EVERY = 6;

/**
 * T8b-a — Story length filter.
 *
 * `quick` and `deep` mirror how travellers actually budget a flight ("I have ten
 * minutes" / "I can sink into this"), so the thresholds are inclusive and a 6–9
 * minute story is honestly reachable through **All** rather than silently
 * belonging to neither bucket.
 */
type LengthFilter = "all" | "quick" | "deep";

const LENGTH_FILTERS: { id: LengthFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "quick", label: "Short (under 5m)" },
  { id: "deep", label: "Long (10m+)" },
];

const QUICK_MAX_MINUTES = 5;
const DEEP_MIN_MINUTES = 10;

function minutesOf(story: EditionStory): number {
  return readMinutesOf(story);
}

function matchesLength(story: EditionStory, filter: LengthFilter): boolean {
  if (filter === "quick") return minutesOf(story) <= QUICK_MAX_MINUTES;
  if (filter === "deep") return minutesOf(story) >= DEEP_MIN_MINUTES;
  return true;
}

/**
 * Where the reader was in the edition before switching tabs.
 *
 * Kept at module scope (not in Dexie) because it is a scroll position, not a
 * preference: a fresh launch may legitimately start at the cover. Restoring it
 * only after the edition has loaded avoids clamping to a half-rendered page.
 */
let editionScrollY = 0;

/**
 * Issue fix — an explicit "open the magazine" intent starts at the cover.
 *
 * The Edition restores its own reading position across tab switches, which is
 * right for the tab bar but wrong for the boarding card's **Open Edition →**
 * handoff (a traveller who once scrolled to the photo spread would not see the
 * cover they just asked for). Resetting the module-level position is enough:
 * EditionHome's restore effect then scrolls the fresh mount to the top.
 */
export function resetEditionScroll(): void {
  editionScrollY = 0;
}

function topicIdOf(story: EditionStory): string {
  return story.content?.topicId ?? story.article.topicId;
}

function sourceIdOf(story: EditionStory): string {
  return story.content?.sourceId ?? "unknown";
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

/**
 * "Hide read" is the one control that can empty the edition, so it must stay
 * reachable from *every* state — including the all-read one. Rendering it here
 * (instead of only inside the chapter header) is what stops a finished edition
 * from becoming a dead end.
 */
function HideReadSwitch({ hidden, onToggle }: { hidden: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={hidden}
      data-testid="hide-read"
      onClick={onToggle}
      className={`inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-[0.75rem] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
        hidden
          ? "border-accent/50 bg-accent/10 text-accent"
          : "border-line bg-surface text-muted hover:text-ink"
      }`}
    >
      <EyeOff className="size-3.5" aria-hidden />
      Hide read
    </button>
  );
}

/**
 * One `edition_completed` per edition, even across tab switches.
 *
 * The Edition view unmounts whenever the traveller visits Saved, and a plain
 * `useRef` would reset with it — re-sending the receipt every time they came
 * back to a finished flight. A module-level set survives the remount, so the
 * event marks the moment the last story was finished, not how often the tab was
 * reopened. (A full reload starts a new session and reports once more.)
 */
const completedEditionIds = new Set<string>();

/**
 * T8b-c — End of Edition.
 *
 * A finished flight should end like a magazine: a colophon that says what was
 * read and what was kept, never a grey "nothing here" box. Every number is
 * derived from the same `EditionView` the masthead uses, so the receipt cannot
 * disagree with the time-left stamp, and the passages count is the real row
 * count from IndexedDB.
 */
function EndOfEdition({
  stories,
  minutes,
  highlights,
  hideRead,
  onToggleHideRead,
  onShowStories,
  onOpenHighlights,
}: {
  stories: number;
  minutes: number;
  highlights: number;
  hideRead: boolean;
  onToggleHideRead: () => void;
  onShowStories: () => void;
  onOpenHighlights: () => void;
}) {
  return (
    <div
      data-testid="edition-all-read"
      className="rounded-card border border-line bg-surface p-6"
    >
      <p className="eyebrow">End of Edition</p>
      <h2 className="mt-2 font-serif text-[1.55rem] leading-[1.1] font-semibold tracking-tight text-balance">
        You have read every story here.
      </h2>
      <p className="mt-2 text-[0.85rem] leading-relaxed text-muted">
        That is this flight finished. Show the stories again, or keep what you marked on the way.
      </p>

      <dl data-testid="edition-colophon" className="mt-5 grid grid-cols-3 gap-2">
        <div className="rounded-2xl border border-line bg-canvas px-3 py-3">
          <dd
            data-testid="colophon-stories"
            className="font-serif text-2xl leading-none font-semibold tabular-nums"
          >
            {stories}
          </dd>
          <dt className="mt-1.5 text-[0.75rem] font-semibold uppercase tracking-[0.12em] text-muted">
            {plural(stories, "Story", "Stories")} read
          </dt>
        </div>
        <div className="rounded-2xl border border-line bg-canvas px-3 py-3">
          <dd
            data-testid="colophon-minutes"
            className="font-serif text-2xl leading-none font-semibold tabular-nums"
          >
            {formatReadingTime(minutes)}
          </dd>
          <dt className="mt-1.5 text-[0.75rem] font-semibold uppercase tracking-[0.12em] text-muted">
            Read
          </dt>
        </div>
        <div className="rounded-2xl border border-line bg-canvas px-3 py-3">
          <dd
            data-testid="colophon-highlights"
            className="font-serif text-2xl leading-none font-semibold tabular-nums"
          >
            {highlights}
          </dd>
          <dt className="mt-1.5 text-[0.75rem] font-semibold uppercase tracking-[0.12em] text-muted">
            {plural(highlights, "Passage", "Passages")} kept
          </dt>
        </div>
      </dl>

      {/* Never trap the traveller here: the switch and direct actions both stay on screen. */}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-testid="show-read-stories"
          onClick={onShowStories}
          className="inline-flex min-h-11 items-center rounded-full border border-ink bg-ink px-4 text-[0.75rem] font-semibold text-canvas transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          Show read stories
        </button>
        <button
          type="button"
          data-testid="open-saved-highlights"
          onClick={onOpenHighlights}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-line bg-surface px-4 text-[0.75rem] font-semibold text-ink transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <Highlighter className="size-3.5 text-accent" aria-hidden />
          Saved highlights
        </button>
        <HideReadSwitch hidden={hideRead} onToggle={onToggleHideRead} />
      </div>
    </div>
  );
}

/**
 * v2.1b — every story skipped.
 *
 * Distinct from End of Edition: nothing was read, the traveller sorted the
 * whole flight away. Offer the one recovery path back instead of a dead end.
 */
function AllSkippedRecovery({
  skipped,
  onRestore,
}: {
  skipped: number;
  onRestore: () => void;
}) {
  return (
    <div
      data-testid="triage-all-skipped"
      className="rounded-card border border-line bg-surface p-6"
    >
      <p className="eyebrow">Triage</p>
      <h2 className="mt-2 font-serif text-[1.55rem] leading-[1.1] font-semibold tracking-tight text-balance">
        You skipped every story.
      </h2>
      <p className="mt-2 text-[0.85rem] leading-relaxed text-muted">
        Nothing was deleted. Bring {skipped === 1 ? "it" : `all ${skipped}`} back to your reading
        list whenever you are ready.
      </p>
      <button
        type="button"
        data-testid="restore-skipped-stories"
        onClick={onRestore}
        className="mt-4 inline-flex min-h-11 items-center rounded-full border border-ink bg-ink px-4 text-[0.75rem] font-semibold text-canvas transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        Bring skipped stories back
      </button>
    </div>
  );
}

/**
 * v2.2b — every story hidden by filters.
 *
 * Distinct from End of Edition: nothing was read and nothing was deleted. The
 * one way forward is the Settings sheet where the word or source can be removed.
 */
function AllFilteredRecovery({
  hidden,
  onOpenSettings,
}: {
  hidden: number;
  onOpenSettings?: () => void;
}) {
  return (
    <div
      data-testid="filters-all-hidden"
      className="rounded-card border border-line bg-surface p-6"
    >
      <p className="eyebrow">Content filters</p>
      <h2 className="mt-2 font-serif text-[1.55rem] leading-[1.1] font-semibold tracking-tight text-balance">
        Your filters hid every story.
      </h2>
      <p className="mt-2 text-[0.85rem] leading-relaxed text-muted">
        Nothing was deleted. Change or remove a filter in Settings to bring{" "}
        {hidden === 1 ? "it" : `all ${hidden}`} back to your reading list.
      </p>
      {onOpenSettings && (
        <button
          type="button"
          data-testid="filters-all-hidden-open-settings"
          onClick={onOpenSettings}
          className="mt-4 inline-flex min-h-11 items-center rounded-full border border-ink bg-ink px-4 text-[0.75rem] font-semibold text-canvas transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          Change filters
        </button>
      )}
    </div>
  );
}

/**
 * T18c-a — the quiet back-page line.
 *
 * Only ever rendered when a valid `https://` support URL is configured (the
 * shared component returns `null` otherwise), so the public build stays a
 * magazine and nothing else. Offline the tap is queued to Read After Landing by
 * `useSupportLink` (the ⚙ sheet's About card uses the exact same component).
 * End of Edition / Wind Down only — never on the boarding pass or in an article.
 */
function SupportFooter() {
  return (
    <SupportCoffeeLink
      surface="colophon"
      variant="quiet"
      prompt="Enjoyed the read?"
      containerTestId="edition-support"
      className="border-t border-line pt-5"
    />
  );
}

/**
 * One story card: source, headline, standfirst, reading time, finished flag.
 *
 * T5b-c — the whole card is the tap target. A transparent button stretches over
 * the card (an overlay, not a wrapper) because nesting the **Mark read** control
 * inside a card-sized `<button>` would be invalid HTML and would swallow its own
 * clicks. The overlay sits above the text and below the raised Mark-read button,
 * so a thumb anywhere on the card opens the story while Mark read still toggles
 * in place. It is a real button, so Enter/Space work without extra key handling.
 *
 * The thumbnail is only rendered from `content.heroImage`, which the packer sets
 * exclusively for URLs it verified into Cache Storage — an image-lite pack
 * simply has no hero, so the card collapses to text with no broken frame.
 *
 * Layout: the thumbnail shares a top row with the headline and standfirst, while
 * the footer (reading time / Mark read) spans the full card width underneath
 * both. Keeping the footer out of the thumbnail-flexed column is what makes
 * "Read" / "Mark read" hug the same right edge on every card, with or without a
 * photo beside it.
 */
/**
 * v2.1d — a compact, theme-safe marker for stories kept for later in Triage.
 * Uses the same accent tokens as the Triage "Later" action across all three
 * themes and stays at the 12px micro-label floor.
 */
function LaterBadge({ articleId }: { articleId: string }) {
  return (
    <span
      data-testid={`later-badge-${articleId}`}
      className="inline-flex items-center gap-1 rounded-full border border-accent/50 bg-surface px-2.5 py-1 text-[0.75rem] font-semibold text-accent"
    >
      <Clock3 className="size-3" aria-hidden />
      Later
    </span>
  );
}

function StoryCard({
  story,
  isLater = false,
  onToggleRead,
  onOpen,
}: {
  story: EditionStory;
  isLater?: boolean;
  onToggleRead: (story: EditionStory) => void;
  onOpen: (story: EditionStory) => void;
}) {
  const content = story.content;
  const thumbnail = useStoredPhoto(content?.heroImage);
  if (!content) return null;

  const isRead = story.article.isRead;
  // T19b-b — how old the story really is; `null` (undated) prints nothing.
  const stamp = formatStoryDate(content.publishedAt);

  return (
    <article
      data-testid={`story-${story.article.id}`}
      data-read={isRead ? "true" : "false"}
      data-later={isLater ? "true" : "false"}
      className={`group relative rounded-xl transition-opacity duration-200 ${
        isRead ? "opacity-55" : "opacity-100"
      }`}
    >
      <button
        type="button"
        data-testid={`open-${story.article.id}`}
        aria-label={`Read ${content.title}`}
        onClick={() => onOpen(story)}
        className="absolute inset-0 z-10 cursor-pointer rounded-xl focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
      />

      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          {/* Issue #47 — the chapter eyebrow owns its own line, and the source
              and age share a second one. A single wrapping row used to strand a
              `·` at the start of the wrapped line on narrow phones. */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p
              data-testid={`story-topic-${story.article.id}`}
              className="text-[0.75rem] font-semibold uppercase tracking-[0.14em] text-muted"
            >
              {content.topicName}
            </p>
            {isLater && <LaterBadge articleId={story.article.id} />}
          </div>
          <p
            data-testid={`story-source-${story.article.id}`}
            className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[0.75rem] font-medium text-muted"
          >
            <span>{content.sourceName}</span>
            {stamp && (
              /* The separator travels with the stamp, so a wrapped line can
                 never begin with a dangling `·`. */
              <span className="inline-flex items-center gap-x-2">
                <span aria-hidden>·</span>
                <time
                  dateTime={stamp.iso}
                  title={stamp.absolute}
                  data-testid={`story-date-${story.article.id}`}
                  data-relative={stamp.relative ? "true" : "false"}
                >
                  {stamp.label}
                </time>
              </span>
            )}
          </p>

          <h3 className="mt-1.5 font-serif text-[1.15rem] leading-[1.2] font-semibold text-balance underline-offset-4 group-hover:underline">
            {content.title}
          </h3>

          {content.excerpt && (
            <p className="mt-1.5 line-clamp-2 text-[0.85rem] leading-relaxed text-muted">
              {content.excerpt}
            </p>
          )}
        </div>

        {thumbnail.src && (
          <img
            src={thumbnail.src}
            alt=""
            data-testid={`thumb-${story.article.id}`}
            decoding="async"
            loading="lazy"
            onError={thumbnail.onError}
            className="size-[76px] shrink-0 rounded-lg object-cover"
          />
        )}
      </div>

      {/* Full-width footer: reading time on the left, Mark read on the card's
          exact right edge — the thumbnail above must never shift this row. */}
      <div className="mt-2 flex w-full items-center justify-between gap-3">
        <p className="flex items-center gap-1.5 text-[0.75rem] font-medium text-muted">
          <Clock3 className="size-3.5" aria-hidden />
          {minutesOf(story)} min read
        </p>
        <div className="relative z-20 flex shrink-0 items-center gap-1.5">
          {/* Issue #47 — a quiet ghost control: the card is the action, and
              Mark read is a secondary note. It keeps the 44px touch floor. */}
          <button
            type="button"
            aria-pressed={isRead}
            aria-label={isRead ? "Mark as unread" : "Mark as read"}
            data-testid={`mark-read-${story.article.id}`}
            onClick={(event) => {
              event.stopPropagation();
              onToggleRead(story);
            }}
            className={`inline-flex min-h-11 items-center gap-1.5 rounded-full px-2.5 text-[0.75rem] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
              isRead ? "text-accent" : "text-muted hover:text-ink"
            }`}
          >
            <Check className="size-3.5" aria-hidden />
            {isRead ? "Read" : "Mark read"}
          </button>
        </div>
      </div>
    </article>
  );
}

function CoverStory({
  story,
  isLater = false,
  onToggleRead,
  onOpen,
}: {
  story: EditionStory;
  isLater?: boolean;
  onToggleRead: (story: EditionStory) => void;
  onOpen: (story: EditionStory) => void;
}) {
  const content = story.content;
  const { src: hero, onError: onHeroError } = useStoredPhoto(content?.heroImage);
  if (!content) return null;

  const isRead = story.article.isRead;
  const stamp = formatStoryDate(content.publishedAt);

  return (
    <article
      data-testid="cover-story"
      data-read={isRead ? "true" : "false"}
      data-later={isLater ? "true" : "false"}
      className={`relative overflow-hidden rounded-card border border-line ${
        isRead ? "opacity-70" : ""
      }`}
    >
      <div className="cover-skeleton relative flex min-h-[19rem] flex-col justify-end p-5 sm:min-h-[22rem] lg:min-h-[28rem] lg:p-8">
        {hero && (
          <img
            src={hero}
            alt=""
            data-testid="cover-image"
            decoding="async"
            onError={onHeroError}
            className="absolute inset-0 h-full w-full object-cover"
          />
        )}

        {/* A photo needs a scrim so the COVER STORY pill, headline and metadata
            stay readable in every theme — even over a bright midday hero. */}
        <div
          aria-hidden
          data-testid="cover-scrim"
          className={`absolute inset-0 ${
            hero ? "bg-gradient-to-t from-black/85 via-black/45 to-black/15" : ""
          }`}
        />

        <div className={`relative ${hero ? "text-white" : "text-ink"}`}>
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[0.75rem] font-semibold uppercase tracking-[0.16em] ${
                hero ? "border-white/35 bg-black/25 backdrop-blur" : "border-ink/15 bg-surface/70"
              }`}
            >
              Cover story
            </span>
            {isLater && <LaterBadge articleId={story.article.id} />}
          </div>

          <h2
            data-testid="cover-title"
            className="mt-3 max-w-[22ch] font-serif text-[1.75rem] leading-[1.05] font-semibold text-balance sm:text-[2rem] lg:text-[2.75rem]"
          >
            {content.title}
          </h2>

          {content.excerpt && (
            <p
              className={`mt-2 line-clamp-2 max-w-[46ch] text-[0.85rem] leading-relaxed ${
                hero ? "text-white/85" : "text-muted"
              }`}
            >
              {content.excerpt}
            </p>
          )}

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <p
              className={`text-[0.75rem] font-semibold uppercase tracking-[0.14em] ${
                hero ? "text-white/80" : "text-muted"
              }`}
            >
              {content.sourceName}
              {stamp && (
                <>
                  {" · "}
                  <time
                    dateTime={stamp.iso}
                    title={stamp.absolute}
                    data-testid={`story-date-${story.article.id}`}
                    data-relative={stamp.relative ? "true" : "false"}
                  >
                    {stamp.label}
                  </time>
                </>
              )}
              {" · "}
              {minutesOf(story)} min read
            </p>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-pressed={isRead}
                aria-label={isRead ? "Mark cover story as unread" : "Mark cover story as read"}
                data-testid={`mark-read-${story.article.id}`}
                onClick={() => onToggleRead(story)}
                className={`inline-flex min-h-11 items-center gap-1.5 rounded-full px-2.5 text-[0.75rem] font-semibold backdrop-blur transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                  hero
                    ? "bg-black/60 text-white hover:bg-black/70"
                    : "text-muted hover:text-ink"
                }`}
              >
                <Check className="size-3.5" aria-hidden />
                {isRead ? "Read" : "Mark read"}
              </button>
            </div>
          </div>

          <button
            type="button"
            data-testid="open-cover-story"
            onClick={() => onOpen(story)}
            className={`mt-3 inline-flex min-h-11 items-center gap-1.5 rounded-full px-4 py-2 text-[0.8rem] font-semibold transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
              hero ? "bg-white text-black" : "bg-ink text-canvas"
            }`}
          >
            Read story
            <span aria-hidden>→</span>
          </button>
        </div>
      </div>
    </article>
  );
}

/** Shown when a v1 database holds an edition packed before bodies were stored. */
function RepackNotice() {
  return (
    <section aria-labelledby="edition-heading" className="space-y-4">
      <div>
        <p className="eyebrow">Your reading list</p>
        <h1
          id="edition-heading"
          className="mt-2 font-serif text-[2rem] leading-[1.08] font-semibold tracking-tight text-balance"
        >
          Download once more to read these stories.
        </h1>
      </div>
      <p className="text-[0.95rem] leading-relaxed text-muted">
        These stories were saved before the magazine cover existed, so their text is missing.
        Download again on Wi-Fi and the cover, topics and offline search fill in.
      </p>
    </section>
  );
}

/** One tap back into the story someone left half-read. */
function ContinueReadingCard({
  story,
  onOpen,
}: {
  story: EditionStory;
  onOpen: (story: EditionStory) => void;
}) {
  const minutesLeft = Math.max(1, Math.ceil(readMinutesOf(story) * (1 - story.article.scrollProgress)));
  return (
    <button
      type="button"
      data-testid="continue-reading"
      data-story-id={story.article.id}
      onClick={() => onOpen(story)}
      className="flex min-h-11 w-full items-center gap-3 rounded-card border border-accent/30 bg-accent/5 px-4 py-3 text-left transition-colors hover:border-accent/60 hover:bg-accent/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      <span className="min-w-0 flex-1">
        <span className="block text-[0.75rem] font-semibold uppercase tracking-[0.12em] text-accent">
          Continue reading
          <span className="text-muted"> · {minutesLeft} min left</span>
        </span>
        <span className="mt-0.5 line-clamp-2 font-serif text-[1rem] leading-snug font-semibold">
          {story.content?.title}
        </span>
      </span>
      <ArrowRight className="size-4 shrink-0 text-accent" aria-hidden />
    </button>
  );
}

export default function EditionHome({
  onOpenSaved,
  onOpenSettings,
  initialArticleId = null,
  adoptEntry = null,
  onInitialArticleResolved,
}: {
  onOpenSaved?: () => void;
  /** v2.2b — the Settings sheet owns the content filter controls. */
  onOpenSettings?: () => void;
  /** A shared `#article/<id>` link captured before the app normalised the URL. */
  initialArticleId?: string | null;
  /** Set when that story was open during a reload: its history entry is reused. */
  adoptEntry?: { id: string; depth: number } | null;
  /** Called once, after the link has been opened or proven absent. */
  onInitialArticleResolved?: () => void;
}) {
  const [view, setView] = useState<EditionView | null>(null);
  const [loading, setLoading] = useState(true);
  // A storage rejection must never leave the traveller on a skeleton forever.
  const [loadError, setLoadError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [activeTopic, setActiveTopic] = useState<string | null>(null);
  // T19-p1: the photo chapter is a first-class page, not a filter — a long
  // flight must be able to find its photography without scrolling past 40 cards.
  const [photosOpen, setPhotosOpen] = useState(false);
  const [hideRead, setHideRead] = useState(false);
  // T8b-a: session-only, like the chapter filter — a fresh launch starts at "All".
  const [lengthFilter, setLengthFilter] = useState<LengthFilter>("all");
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<EditionStory[]>([]);
  const [searchSettled, setSearchSettled] = useState(false);
  // T5: the story currently open in the zero-chrome reader (null = on the cover).
  const [readingId, setReadingId] = useState<string | null>(null);
  // v2.1b: the Triage deck overlay and the story it has open in the reader.
  // The reader stacks above the deck (`preflightTriageReader`), so Back returns
  // to the exact card rather than closing the whole sorting pass.
  const [triageOpen, setTriageOpen] = useState(false);
  const [triageReadingId, setTriageReadingId] = useState<string | null>(null);
  // The open story, kept when a background download replaces the edition.
  const [heldStory, setHeldStory] = useState<EditionStory | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const openStoryIdRef = useRef<string | null>(null);
  openStoryIdRef.current = triageReadingId ?? readingId;
  const triageTrigger = useRef<HTMLElement | null>(null);
  const lastTriageReadingId = useRef<string | null>(null);
  const triageMap = useTriageMap();
  const contentFilters = useContentFilters();
  // T12b: the Wind Down overlay (soundscapes + sleep timer) is its own full-screen
  // surface, reached from the back of the edition — never a fourth bottom tab.
  const [windDownOpen, setWindDownOpen] = useState(false);
  // T19-p2: which gallery photo an interlude has open in the shared viewer
  // (null = closed). The viewer is the same one the back-page spread uses.
  const [interludeIndex, setInterludeIndex] = useState<number | null>(null);
  const interludeTrigger = useRef<HTMLElement | null>(null);
  // The photo to reopen if the browser navigates forward into the viewer entry.
  const lastInterludeIndex = useRef(0);
  const searchInput = useRef<HTMLInputElement | null>(null);
  // The element that opened the reader, so closing it returns focus there.
  const readerTrigger = useRef<HTMLElement | null>(null);
  // A cold `#article/<id>` link is resolved exactly once, after hydration.
  const deepLinkHandled = useRef(false);
  const restoreScrollTo = useRef(editionScrollY);
  // Issue fix — where `All stories` was scrolled to before the Photos chapter
  // replaced it. Browser Back (or the All stories pill) restores this exact
  // position, so the traveller lands back on the Visual Interlude they left.
  const allStoriesScrollY = useRef(0);
  const wasPhotosOpen = useRef(false);
  // T8b-c: the colophon's kept-passage count (null until the device answers).
  const [highlightCount, setHighlightCount] = useState<number | null>(null);

  /**
   * T9d — one back-of-the-magazine spread: the verified Wikimedia photos first,
   * then the flight's packed memes and comics. A single memo keeps the section
   * and its count honest, and an empty list hides the whole section.
   */
  const galleryPhotos = useMemo(
    () => mergeGalleryEntries(view?.edition.gallery, view?.stories ?? []),
    [view]
  );

  // v2.1b — skipped stories disappear from the default feed, cover and chapter
  // counts, while the Triage deck and its recovery paths still see the whole
  // edition. The triage map lives outside Dexie, so `useTriageMap()` repaints
  // everything the moment a story is sorted or undone.
  // v2.2b — blocked words and muted sources narrow the same pool instantly
  // from localStorage (`useContentFilters()`), never touching the network.
  const unskippedStories = useMemo(
    () =>
      view
        ? view.stories.filter((story) => triageMap[story.article.id] !== "skipped")
        : [],
    [view, triageMap]
  );
  const hiddenByFilters = useMemo(
    () =>
      unskippedStories.filter((story) =>
        isArticleFiltered(story.content, contentFilters)
      ),
    [unskippedStories, contentFilters]
  );
  const visibleStories = useMemo(() => {
    if (hiddenByFilters.length === 0) return unskippedStories;
    const hiddenIds = new Set(hiddenByFilters.map((story) => story.article.id));
    return unskippedStories.filter((story) => !hiddenIds.has(story.article.id));
  }, [unskippedStories, hiddenByFilters]);
  // The reader's "Next story" honours the same sorting as the reading list.
  const isStoryHidden = useCallback(
    (story: EditionStory) =>
      triageMap[story.article.id] === "skipped" ||
      isArticleFiltered(story.content, contentFilters),
    [triageMap, contentFilters]
  );
  const skippedCount = view ? view.stories.length - unskippedStories.length : 0;
  const hiddenByFiltersCount = hiddenByFilters.length;
  const allSkipped = Boolean(
    view && view.stories.length > 0 && unskippedStories.length === 0
  );
  const allFiltered = Boolean(
    view && unskippedStories.length > 0 && visibleStories.length === 0
  );
  const untriagedUnread = useMemo(
    () => untriagedUnreadStories(visibleStories, triageMap),
    [visibleStories, triageMap]
  );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(false);

    void (async () => {
      try {
        // E2E seam: `e2e/a11y-resilience.spec.ts` forces this rejection to prove
        // the retryable error state. A real traveller never sets this global.
        if (window.__PREFLIGHT_FORCE_STORAGE_ERROR__) {
          throw new Error("storage unavailable");
        }

        const [next, prefs] = await Promise.all([getEditionView(), getPreference("hideRead")]);
        if (cancelled) return;
        setView(next);
        setHideRead(prefs);

        // T19b-b — counts only: how many cards could honestly say their age.
        if (next) {
          const stamps = next.stories.map((story) => formatStoryDate(story.content?.publishedAt));
          void trackEvent("story_dates_shown", {
            relative: stamps.filter((stamp) => stamp?.relative).length,
            dated: stamps.filter((stamp) => stamp && !stamp.relative).length,
            undated: stamps.filter((stamp) => !stamp).length,
          });
        }
      } catch {
        if (!cancelled) setLoadError(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  /**
   * Follow the device: a download that finishes in the background, or a clear
   * from Settings, replaces the stories this screen is showing.
   *
   * The swap is quiet (no loading skeleton, no scroll jump). A story open in the
   * reader stays open even when the new edition does not carry it.
   */
  const refreshView = useCallback(async () => {
    const next = await getEditionView();
    const photos = mergeGalleryEntries(next?.edition.gallery, next?.stories ?? []).length;

    const openId = openStoryIdRef.current;
    const open = viewRef.current?.stories.find((story) => story.article.id === openId);

    if (open) setHeldStory(open);
    setView(
      next && open?.content
        ? {
            ...next,
            // Same body object, so the open reader does not treat it as new.
            stories: next.stories.map((story) =>
              story.article.id === openId ? { ...story, content: open.content } : story
            ),
          }
        : next
    );
    setActiveTopic((topic) =>
      topic === null || next?.chapters.some((chapter) => chapter.id === topic) ? topic : null
    );
    setInterludeIndex((index) => (index !== null && index >= photos ? null : index));
    if (photos === 0) setPhotosOpen(false);
  }, []);

  // Thumbnails saved in the background. The open story gets its own once it is
  // closed: changing it now would make the reader start over.
  const waitingHeroes = useRef(new Map<string, string>());
  const showWaitingHeroes = useCallback(() => {
    const ready = new Map(
      [...waitingHeroes.current].filter(([id]) => id !== openStoryIdRef.current)
    );
    if (ready.size === 0) return;
    for (const id of ready.keys()) waitingHeroes.current.delete(id);
    setView((current) => current && patchEditionHeroes(current, ready));
  }, []);
  useEffect(showWaitingHeroes, [readingId, triageReadingId, showWaitingHeroes]);

  useEffect(() => {
    const stopReplaced = subscribeEditionReplaced(() => void refreshView());
    const stopCleared = subscribeStorageCleared(() => void refreshView());
    const stopPhotos = subscribePhotosSaved((heroes) => {
      if (heroes.size === 0) return;
      for (const [id, src] of heroes) waitingHeroes.current.set(id, src);
      showWaitingHeroes();
    });
    return () => {
      stopReplaced();
      stopCleared();
      stopPhotos();
    };
  }, [refreshView, showWaitingHeroes]);

  // Settings can clear the edition from on top of the Triage deck. Once Settings
  // steps back, close the empty deck too instead of leaving a dead Back stop.
  // `hashchange` is the last event of a Back step: closing on `popstate` would
  // let the deck's own history hook reopen it and step back twice.
  useEffect(() => {
    if (view || loading || !triageOpen) return;
    const closeEmptyDeck = () => {
      if (overlayKeysFromHash(window.location.hash).at(-1) === "preflightTriage") {
        setTriageOpen(false);
      }
    };
    closeEmptyDeck();
    window.addEventListener("hashchange", closeEmptyDeck);
    return () => window.removeEventListener("hashchange", closeEmptyDeck);
  }, [view, loading, triageOpen]);

  /**
   * Issue fix — a shared `#article/<id>` link opens that story.
   *
   * The app captures the id before normalising the URL to `#read`, so the
   * reader is only opened once the edition has actually hydrated (and only if
   * that story is on this device). The intent is one-shot: a later tab remount
   * must never reopen a stale link.
   */
  useEffect(() => {
    if (deepLinkHandled.current || !initialArticleId || loading) return;

    deepLinkHandled.current = true;
    const story = view?.stories.find((entry) => entry.article.id === initialArticleId) ?? null;

    if (story) {
      // The boot entry is already `#read`, so the reader hook pushes a fresh
      // `#article/<id>` entry and Back lands on the cover.
      readerTrigger.current = null;
      setReadingId(story.article.id);
    }

    onInitialArticleResolved?.();
  }, [initialArticleId, loading, view, onInitialArticleResolved]);

  // Remember the list position while the traveller is in another tab…
  //
  // A *layout* effect cleanup runs during React's mutation phase, while the old
  // edition is still in the DOM. A passive cleanup would run after the short
  // Saved view had been laid out, and the browser would already have clamped
  // `window.scrollY` to 0.
  useLayoutEffect(() => {
    return () => {
      editionScrollY = window.scrollY;
    };
  }, []);

  // …and put it back once this edition has actually rendered.
  useLayoutEffect(() => {
    if (loading) return;

    // Scroll even when the target is 0: **Open Edition →** resets the stored
    // position, so the fresh mount must actively return to the cover instead of
    // silently keeping whatever scroll offset the previous tab left behind.
    const target = restoreScrollTo.current;
    restoreScrollTo.current = 0;
    window.scrollTo(0, target);
  }, [loading]);

  // Instant offline search: debounce keystrokes, then filter the local edition.
  // A replaced edition re-runs the current search against its new stories.
  useEffect(() => {
    const trimmed = query.trim();

    if (!trimmed) {
      setResults([]);
      setSearchSettled(false);
      return;
    }

    let cancelled = false;
    setSearchSettled(false);

    const timer = window.setTimeout(() => {
      void searchEdition(trimmed).then((hits) => {
        if (cancelled) return;
        setResults(hits);
        setSearchSettled(true);
        // The query text never leaves the device — only its shape does.
        void trackEvent("offline_search", {
          queryLength: trimmed.length,
          results: hits.length,
        });
      });
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, view?.edition.id]);

  useEffect(() => {
    if (searchOpen) searchInput.current?.focus();
  }, [searchOpen]);

  /**
   * T8b-c — the colophon's real receipt.
   *
   * Highlights can only be created inside the reader, so the count is refreshed
   * when the edition changes and whenever a story closes. It is one tiny
   * `highlights` count, never the joined Saved library.
   */
  useEffect(() => {
    if (!view || readingId !== null) return;

    let cancelled = false;
    void countHighlights().then((count) => {
      if (!cancelled) setHighlightCount(count);
    });

    return () => {
      cancelled = true;
    };
  }, [view?.edition.id, readingId]);

  const toggleRead = useCallback((story: EditionStory) => {
    const nextRead = !story.article.isRead;

    // Optimistic: the cover, the dimming and the time-left stamp react at once.
    setView((current) =>
      current
        ? patchEditionStory(current, story.article.id, { isRead: nextRead })
        : current
    );
    // Search results are a snapshot from `searchEdition()`, so they need the
    // same patch — otherwise the card's button says "Mark read" over a story the
    // edition already marked read, and a second tap would flip it the wrong way.
    setResults((current) =>
      current.map((entry) =>
        entry.article.id === story.article.id
          ? { ...entry, article: { ...entry.article, isRead: nextRead } }
          : entry
      )
    );

    void setArticleRead(story.article.id, nextRead);
    void trackEvent("story_marked_read", {
      read: nextRead,
      topicId: topicIdOf(story),
      sourceId: sourceIdOf(story),
    });
  }, []);

  const toggleHideRead = useCallback(() => {
    setHideRead((current) => {
      const next = !current;
      void setPreference("hideRead", next);
      void trackEvent("hide_read_toggled", { hidden: next });
      return next;
    });
  }, []);

  /**
   * The reader owns its own reading state while open; this mirrors every change
   * back into the cover so the time-left stamp and read dimming are already
   * correct when the traveller closes it.
   */
  const patchStory = useCallback((articleId: string, patch: StoryPatch) => {
    setView((current) => (current ? patchEditionStory(current, articleId, patch) : current));
    setHeldStory((held) =>
      held?.article.id === articleId
        ? { ...held, article: { ...held.article, ...patch } }
        : held
    );
    // Keep the search snapshot in sync for the same reason as `toggleRead`.
    setResults((current) =>
      current.map((entry) =>
        entry.article.id === articleId
          ? { ...entry, article: { ...entry.article, ...patch } }
          : entry
      )
    );
  }, []);

  /** T13a-b-b — a finished story just calibrated the pace; re-price the edition. */
  const handlePaceMeasured = useCallback((wpm: number) => {
    setView((current) => (current ? repriceEditionView(current, wpm) : current));
  }, []);

  const openStory = useCallback((story: EditionStory) => {
    // Remember which card opened the reader so focus can come home on close.
    const active = document.activeElement;
    readerTrigger.current = active instanceof HTMLElement ? active : null;
    setReadingId(story.article.id);
  }, []);

  const closeReader = useCallback((via: "control" | "history" = "control") => {
    setReadingId(null);

    const trigger = readerTrigger.current;
    readerTrigger.current = null;
    if (trigger) {
      // The reader unmounts in this commit; focus the trigger on the next frame.
      requestAnimationFrame(() => trigger.focus());
    }

    // How a traveller leaves a story is a real product signal — no title, no URL.
    void trackEvent("reader_closed", { via });
  }, []);

  /**
   * T5b — Android/browser Back must close the story, not the app. The hook owns
   * the history entry; these callbacks just mirror it into `readingId`.
   */
  const openStoryFromHistory = useCallback((articleId: string) => {
    setReadingId(articleId);
  }, []);

  const closeReaderFromHistory = useCallback(() => closeReader("history"), [closeReader]);

  useReaderHistory(readingId, openStoryFromHistory, closeReaderFromHistory, adoptEntry);

  /* ------------------------------------------------------------------------ */
  /*  v2.1b — Triage deck + its stacked reader                                */
  /* ------------------------------------------------------------------------ */

  const triageReadingStory =
    triageReadingId && view
      ? (view.stories.find((story) => story.article.id === triageReadingId) ??
        (heldStory?.article.id === triageReadingId ? heldStory : null))
      : null;

  const openTriage = useCallback(() => {
    const active = document.activeElement;
    triageTrigger.current = active instanceof HTMLElement ? active : null;
    setTriageOpen(true);
    void trackEvent("triage_opened", { remaining: untriagedUnread.length });
  }, [untriagedUnread.length]);

  const closeTriage = useCallback((_via: "control" | "history" = "control") => {
    setTriageOpen(false);
    setTriageReadingId(null);
    const trigger = triageTrigger.current;
    triageTrigger.current = null;
    if (trigger) requestAnimationFrame(() => trigger.focus());
  }, []);

  const reopenTriage = useCallback(() => setTriageOpen(true), []);
  const closeTriageFromHistory = useCallback(() => closeTriage("history"), [closeTriage]);

  useOverlayHistory({
    open: triageOpen,
    stateKey: "preflightTriage",
    onOpen: reopenTriage,
    onClose: closeTriageFromHistory,
  });

  const openTriageStory = useCallback((story: EditionStory) => {
    lastTriageReadingId.current = story.article.id;
    setTriageReadingId(story.article.id);
  }, []);

  const navigateTriageReader = useCallback((story: EditionStory) => {
    lastTriageReadingId.current = story.article.id;
    setTriageReadingId(story.article.id);
  }, []);

  const closeTriageReader = useCallback((via: "control" | "history" = "control") => {
    setTriageReadingId(null);
    void trackEvent("reader_closed", { via });
  }, []);

  const reopenTriageReader = useCallback(() => {
    if (!view) return;
    const candidate =
      lastTriageReadingId.current ??
      view.stories.find(
        (story) => !story.article.isRead && triageMap[story.article.id] == null
      )?.article.id ??
      view.stories[0]?.article.id ??
      null;
    if (!candidate) return;
    lastTriageReadingId.current = candidate;
    setTriageReadingId(candidate);
  }, [view, triageMap]);

  const closeTriageReaderFromHistory = useCallback(
    () => closeTriageReader("history"),
    [closeTriageReader]
  );

  useOverlayHistory({
    open: Boolean(triageReadingStory),
    stateKey: "preflightTriageReader",
    onOpen: reopenTriageReader,
    onClose: closeTriageReaderFromHistory,
  });

  const restoreSkipped = useCallback(() => {
    const cleared = clearSkipped();
    if (cleared > 0) void trackEvent("triage_skipped_cleared", { cleared });
  }, []);

  const retryLoad = useCallback(() => {
    void trackEvent("load_retried", { surface: "edition" });
    setReloadKey((current) => current + 1);
  }, []);

  const selectChapter = useCallback((topicId: string | null) => {
    setPhotosOpen(false);
    setActiveTopic(topicId);
    void trackEvent("chapter_selected", { topicId: topicId ?? "all" });
  }, []);

  /**
   * T19-p1 — the `Photos (N)` chapter.
   *
   * Selecting it replaces the cover and the story list with the packed masonry
   * wall, and returns to the top of the edition so the first pictures are on
   * screen in the same tap. Counts only: how many photos the flight carried,
   * never a title, artist or Commons URL.
   */
  const selectPhotos = useCallback(() => {
    // Remember the exact list position before the wall replaces it, so Back can
    // return to the interlude / card the traveller was actually reading.
    allStoriesScrollY.current = window.scrollY;
    setPhotosOpen(true);
    void trackEvent("photos_chapter_opened", { photos: galleryPhotos.length });
    // The cover is about to leave the page, so a deep scroll position would
    // otherwise land past the wall. Bring the edition's top into view.
    requestAnimationFrame(() => window.scrollTo({ top: 0 }));
  }, [galleryPhotos.length]);

  /** T8b-a — the chosen bucket only, never the reading minutes of any story. */
  const selectLength = useCallback((filter: LengthFilter) => {
    setLengthFilter(filter);
    void trackEvent("filter_used", { filter, surface: "length" });
  }, []);

  const openSearch = useCallback(() => {
    setSearchOpen(true);
    setSearchSettled(false);
  }, []);

  const closeSearch = useCallback(() => {
    setSearchOpen(false);
    setQuery("");
    setResults([]);
    setSearchSettled(false);
  }, []);

  /**
   * Issue fix — Back dismisses the search bar before it leaves the Read tab (and
   * the site). The hook owns the `#read/search` entry; these callbacks mirror
   * it into `searchOpen`, exactly like the reader's history contract.
   */
  useSearchHistory(searchOpen, openSearch, closeSearch);

  /**
   * Issue fix — the `Photos` chapter is a view inside the Edition, not a tab.
   * Entering it (the pill or an interlude's **All N photos →**) pushes
   * `#read/photos`, so Browser/Android Back returns to `All stories` instead
   * of leaving the Read tab; the `All stories` pill consumes that entry.
   */
  const reopenPhotos = useCallback(() => setPhotosOpen(true), []);
  const closePhotosFromHistory = useCallback(() => setPhotosOpen(false), []);
  usePhotosHistory(photosOpen, reopenPhotos, closePhotosFromHistory);

  // Issue #27 — the pill must follow the route immediately. The history hook
  // closes Photos on a real Back, and this listener is the belt-and-braces
  // sync for browsers that emit `hashchange` with no usable `popstate` state:
  // once the URL is no longer `#read/photos` (or legacy `#edition/photos`),
  // `All stories` is the page.
  useEffect(() => {
    const syncPhotosPill = () => {
      if (!isRouteHash(window.location.hash, PHOTOS_HASH)) setPhotosOpen(false);
    };

    window.addEventListener("popstate", syncPhotosPill);
    window.addEventListener("hashchange", syncPhotosPill);
    return () => {
      window.removeEventListener("popstate", syncPhotosPill);
      window.removeEventListener("hashchange", syncPhotosPill);
    };
  }, []);

  /**
   * Issue fix — leaving the Photos chapter (Browser Back or the `All stories`
   * pill) puts the story list back exactly where it was. The list has already
   * re-rendered by the time this effect runs, so one animation frame is enough
   * to restore the saved offset without fighting the browser's own clamping.
   */
  useEffect(() => {
    const wasOpen = wasPhotosOpen.current;
    wasPhotosOpen.current = photosOpen;

    if (!wasOpen || photosOpen) return;

    const target = allStoriesScrollY.current;
    if (target <= 0) return;

    requestAnimationFrame(() => window.scrollTo({ top: target }));
  }, [photosOpen]);

  /**
   * Issue fix — Wind Down is an overlay too, so Android/browser Back must close
   * it (and stop the sound with it) instead of leaving the Edition underneath.
   * The hook owns the entry; closing from the X/Escape consumes it, exactly like
   * the photo viewer and the highlight sheet.
   */
  const openWindDown = useCallback(() => setWindDownOpen(true), []);
  const closeWindDown = useCallback(() => setWindDownOpen(false), []);

  useOverlayHistory({
    open: windDownOpen,
    stateKey: "preflightWindDown",
    onOpen: openWindDown,
    onClose: closeWindDown,
  });

  /**
   * T19-p2 — an interlude opens the *real* gallery viewer at that photo's
   * absolute index. The pair is only a window: the arrows keep walking the
   * whole packed gallery, exactly as the `Photos` chapter does. Counts and a
   * position are reported; never a title, artist or Commons URL.
   */
  const openInterludePhoto = useCallback(
    (index: number) => {
      const active = document.activeElement;
      interludeTrigger.current = active instanceof HTMLElement ? active : null;
      lastInterludeIndex.current = index;
      setInterludeIndex(index);

      void trackEvent("photo_interlude_opened", {
        photos: galleryPhotos.length,
        index: index + 1,
        total: galleryPhotos.length,
      });
      void trackEvent("photo_viewed", { index: index + 1, total: galleryPhotos.length });
    },
    [galleryPhotos.length]
  );

  const changeInterludePhoto = useCallback(
    (next: number) => {
      setInterludeIndex((current) => {
        if (current === null) return current;
        const bounded = Math.min(Math.max(next, 0), Math.max(galleryPhotos.length - 1, 0));
        if (bounded === current) return current;
        lastInterludeIndex.current = bounded;
        void trackEvent("photo_viewed", { index: bounded + 1, total: galleryPhotos.length });
        return bounded;
      });
    },
    [galleryPhotos.length]
  );

  const closeInterlude = useCallback(() => {
    setInterludeIndex(null);

    const trigger = interludeTrigger.current;
    interludeTrigger.current = null;
    if (trigger) requestAnimationFrame(() => trigger.focus());
  }, []);

  const reopenInterlude = useCallback(() => {
    setInterludeIndex(lastInterludeIndex.current);
  }, []);

  // A distinct history key from the spread's `preflightGallery`: both hooks are
  // mounted on the edition page, and sharing one key would make an interlude
  // tap reopen the back-page viewer underneath it.
  useOverlayHistory({
    open: interludeIndex !== null,
    stateKey: "preflightInterlude",
    onOpen: reopenInterlude,
    onClose: closeInterlude,
  });

  const searching = searchOpen && query.trim().length > 0;

  /** T19-p1 — the rail's two "not a topic" pages: All stories and Photos. */
  const allStoriesActive = activeTopic === null && !photosOpen;

  const unread = useMemo(
    () => visibleStories.filter((story) => !story.article.isRead),
    [visibleStories]
  );

  const visibleTotalMinutes = useMemo(
    () => visibleStories.reduce((sum, story) => sum + readMinutesOf(story), 0),
    [visibleStories]
  );
  const visibleRemainingMinutes = useMemo(
    () => unread.reduce((sum, story) => sum + readMinutesOf(story), 0),
    [unread]
  );
  const visibleReadCount = visibleStories.length - unread.length;
  const visibleChapters = useMemo(() => {
    if (!view) return [];
    const counts = new Map<string, number>();
    for (const story of visibleStories) {
      const id = topicIdOf(story);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return view.chapters.filter((chapter) => (counts.get(chapter.id) ?? 0) > 0);
  }, [view, visibleStories]);

  /**
   * T8b-c — the finished-flight receipt is derived from the same view the
   * masthead renders: an edition is complete only when every packed story is
   * read, and "minutes read" is the time actually spent (total minus remaining).
   */
  /** Hidden skipped stories are not "read": completion counts the visible flight. */
  const everythingRead =
    view !== null &&
    visibleStories.length > 0 &&
    visibleReadCount === visibleStories.length;
  const minutesRead = Math.max(0, visibleTotalMinutes - visibleRemainingMinutes);

  useEffect(() => {
    if (!view || !everythingRead || highlightCount === null) return;
    if (completedEditionIds.has(view.edition.id)) return;

    completedEditionIds.add(view.edition.id);
    // Counts only — no story title, topic or URL leaves the device.
    void trackEvent("edition_completed", {
      stories: visibleReadCount,
      minutes: minutesRead,
      highlights: highlightCount,
    });
  }, [view, everythingRead, minutesRead, highlightCount, visibleReadCount]);

  /**
   * T8b-c — the colophon's way back into the edition.
   *
   * One tap shows every story the traveller finished again. The preference is
   * persisted exactly like the switch, and the event stays the existing
   * `hide_read_toggled`.
   */
  const revealStories = useCallback(() => {
    if (hideRead) {
      setHideRead(false);
      void setPreference("hideRead", false);
      void trackEvent("hide_read_toggled", { hidden: false });
    }
  }, [hideRead]);

  /** Straight to the kept passages: switch tab, then land on that section. */
  const openSavedHighlights = useCallback(() => {
    requestSavedHighlights();
    onOpenSaved?.();
  }, [onOpenSaved]);

  /**
   * T8b-a — the one visible pool.
   *
   * Length and Hide read narrow the same set, so the cover, the chapter pill
   * counts, the "All stories" count and the list can never disagree about what
   * this filter combination actually contains. Search deliberately ignores both
   * (it searches the whole edition), exactly as it already ignored chapters.
   */
  const filteredPool = useMemo(() => {
    const base = hideRead ? unread : visibleStories;
    return base.filter((story) => matchesLength(story, lengthFilter));
  }, [visibleStories, hideRead, unread, lengthFilter]);

  /**
   * P0 — chapter pills must tell the truth while any filter is on.
   *
   * `view.chapters[].count` describes the whole edition, so it kept saying 5
   * after four stories were hidden. The pills now count the stories actually
   * visible in each chapter for the current filter combination.
   */
  const visibleChapterCounts = useMemo(() => {
    const counts = new Map<string, number>();

    for (const story of filteredPool) {
      const id = topicIdOf(story);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }

    return counts;
  }, [filteredPool]);

  const visibleStoryCount = filteredPool.length;
  const filtersActive = hideRead || lengthFilter !== "all";

  /**
   * T5d-b — the chapter rail visibly ends at the screen edge even when three
   * more chapters are parked past it, so a quiet gradient fades the trailing
   * edge while (and only while) content is actually hidden there. It is
   * decoration: `aria-hidden`, `pointer-events-none`, and it steps aside the
   * moment the traveller reaches the end of the row.
   */
  const chapterRail = useTrailingScrollHint<HTMLDivElement>(
    `${visibleChapters.length}:${visibleStoryCount}:${hideRead}:${activeTopic ?? "all"}:${skippedCount}:${hiddenByFiltersCount}`
  );
  const lengthRail = useTrailingScrollHint<HTMLDivElement>(
    `${lengthFilter}:${visibleStoryCount}:${hideRead}:${hiddenByFiltersCount}`
  );

  // With a filter on, the front page itself rolls forward to the newest story
  // that survives it, so a cover never advertises a story the list just hid.
  // It rotates off finished stories exactly like `coverStoryOf()` — while still
  // refusing the "newest story at all" fallback, because a story without a body
  // would leave the cover blank *and* vanish from the list.
  const cover = useMemo(() => {
    if (!view) return null;
    if (!filtersActive) return coverStoryOf(visibleStories);

    const unreadPool = filteredPool.filter(
      (story) => !story.article.isRead && Boolean(story.content)
    );
    const pool = unreadPool.length > 0 ? unreadPool : filteredPool;

    return (
      pool.find((story) => Boolean(story.content?.heroImage)) ??
      pool.find((story) => story.content) ??
      null
    );
  }, [view, filtersActive, filteredPool, visibleStories]);

  // The story someone stopped in the middle of, whichever chapter is showing.
  const unfinished = useMemo(
    () => (searchOpen || photosOpen ? null : storyToContinue(visibleStories)),
    [searchOpen, photosOpen, visibleStories]
  );
  const continueReading = useCallback(
    (story: EditionStory) => {
      void trackEvent("continue_reading_opened", { topicId: topicIdOf(story) });
      openStory(story);
    },
    [openStory]
  );

  const visibleResults = useMemo(
    () =>
      results.filter(
        (story) =>
          triageMap[story.article.id] !== "skipped" &&
          !isArticleFiltered(story.content, contentFilters)
      ),
    [results, triageMap, contentFilters]
  );

  const listStories = useMemo(() => {
    if (!view) return [];
    const pool = searching ? visibleResults : filteredPool;

    if (searching) return pool;

    const withoutCover = pool.filter(
      (story) =>
        story.article.id !== cover?.article.id &&
        (activeTopic === null || topicIdOf(story) === activeTopic)
    );

    // A single chapter is a deliberate narrow view: keep its newest-first
    // order. `All stories` is the magazine front page, so it interleaves
    // chapters and publishers to avoid a same-topic / same-source run of cards.
    if (activeTopic !== null) return withoutCover;

    return discoverOrder(withoutCover, {
      topicOf: topicIdOf,
      sourceOf: sourceIdOf,
    });
  }, [view, searching, visibleResults, filteredPool, cover, activeTopic]);

  /**
   * T19-p2 — pictures only interrupt the calm, unfiltered front page.
   *
   * A search result, a topic chapter or a length bucket is a deliberate narrow
   * view: the traveller asked for specific stories, so an interlude would just
   * push them further down. Hide read keeps its interludes (it is still the
   * same list, only shorter), and an Image-lite flight has no pictures at all.
   */
  const interludesActive =
    galleryPhotos.length >= 2 && !searching && activeTopic === null && lengthFilter === "all";

  if (loadError) {
    return (
      <section aria-labelledby="edition-heading" className="space-y-4">
        <div>
          <p className="eyebrow">Your reading list</p>
          <h1
            id="edition-heading"
            className="mt-2 font-serif text-[2rem] leading-[1.08] font-semibold tracking-tight text-balance"
          >
            Your reading list could not open.
          </h1>
        </div>
        <p
          role="status"
          data-testid="edition-load-error"
          className="text-[0.95rem] leading-relaxed text-muted"
        >
          This device refused to read its local storage, so the magazine cannot be shown right now.
          Nothing was deleted — try again.
        </p>
        <button
          type="button"
          data-testid="edition-retry"
          onClick={retryLoad}
          className="inline-flex min-h-11 items-center rounded-full border border-ink bg-ink px-4 text-sm font-semibold text-canvas transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          Try again
        </button>
      </section>
    );
  }

  if (loading) {
    return (
      <section aria-busy="true" aria-label="Loading your reading list" className="space-y-4">
        <div className="h-3 w-24 rounded-full bg-surface-2" />
        <div className="h-9 w-3/4 rounded-xl bg-surface-2" />
        <div className="h-64 rounded-card bg-surface-2" />
      </section>
    );
  }

  if (!view) {
    return (
      <section aria-labelledby="edition-heading" className="space-y-6">
        <div>
          <p className="eyebrow">Your reading list</p>
          <h1
            id="edition-heading"
            className="mt-2 font-serif text-[2rem] leading-[1.08] font-semibold tracking-tight text-balance"
          >
            Your magazine lands here.
          </h1>
          <p className="mt-3 text-[0.95rem] leading-relaxed text-muted">
            Once stories are downloaded to this device, the newest cover story opens full-bleed
            with topics underneath.
          </p>
        </div>

        <div className="cover-skeleton relative aspect-4/5 max-h-[24rem] overflow-hidden rounded-card border border-line p-6 sm:aspect-3/2 sm:max-h-[26rem]">
          <div className="flex h-full flex-col justify-end">
            <span className="w-fit rounded-full border border-ink/15 bg-surface/70 px-2.5 py-1 text-[0.75rem] font-semibold uppercase tracking-[0.14em] backdrop-blur">
              Cover story
            </span>
            <p className="mt-3 max-w-[15ch] font-serif text-3xl leading-[1.04] font-semibold text-balance">
              No stories downloaded yet
            </p>
            <p className="mt-2 text-[0.82rem] leading-relaxed text-muted">
              Download from the Pre-Flight tab and this hero fills with the highest-value story in
              your reading list.
            </p>
          </div>
        </div>

        <div>
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="font-serif text-lg font-semibold">Topics</h2>
            <span className="eyebrow">0 topics</span>
          </div>
          <p className="mt-2 flex items-center gap-2 text-[0.85rem] text-muted">
            <BookOpen className="size-4" aria-hidden />
            Stories appear after your first download.
          </p>
        </div>
      </section>
    );
  }

  if (!view.hasContent) return <RepackNotice />;

  // The reader overlays the cover instead of replacing it, so the edition's own
  // scroll position survives a story being opened and closed.
  const readingStory = readingId
    ? (view.stories.find((story) => story.article.id === readingId) ??
      (heldStory?.article.id === readingId ? heldStory : null))
    : null;

  return (
    <section aria-labelledby="edition-heading" className="space-y-7 md:space-y-8">
      <header>
        {/* Issue #47 — a second "Your edition" eyebrow said the same thing
            twice, so the masthead opens on its own headline. */}
        <div className="flex items-end justify-between gap-3">
          <h1
            id="edition-heading"
            className="font-serif text-[1.9rem] leading-[1.08] font-semibold tracking-tight text-balance"
          >
            Your reading list
          </h1>
          <p data-testid="edition-time-left" className="shrink-0 text-right">
            <span className="block font-serif text-2xl leading-none font-semibold tabular-nums">
              {formatReadingTime(visibleRemainingMinutes)}
            </span>
            <span className="eyebrow">left</span>
          </p>
        </div>

        <p data-testid="edition-summary" className="mt-2 text-[0.82rem] leading-relaxed text-muted">
          {visibleStories.length} {plural(visibleStories.length, "story", "stories")} ·{" "}
          {visibleChapters.length} {plural(visibleChapters.length, "topic", "topics")} ·{" "}
          {formatReadingTime(visibleTotalMinutes)} of reading
          {visibleReadCount > 0 ? ` · ${visibleReadCount} read` : ""}
        </p>
        <PhotoBackfillLine />
        {hiddenByFiltersCount > 0 && (
          <p
            data-testid="filters-hidden-notice"
            className="mt-1 flex flex-wrap items-center gap-x-2 text-[0.78rem] leading-relaxed text-muted"
          >
            <span>
              {hiddenByFiltersCount} hidden by filters
            </span>
            {onOpenSettings && (
              <button
                type="button"
                data-testid="open-content-filters"
                onClick={onOpenSettings}
                className="inline-flex min-h-11 items-center font-semibold text-accent underline decoration-line underline-offset-4 transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                Change filters
              </button>
            )}
          </p>
        )}
      </header>

      {allSkipped ? (
        <AllSkippedRecovery skipped={skippedCount} onRestore={restoreSkipped} />
      ) : allFiltered ? (
        <AllFilteredRecovery
          hidden={hiddenByFiltersCount}
          onOpenSettings={onOpenSettings}
        />
      ) : hideRead && everythingRead && !photosOpen ? (
        <EndOfEdition
          stories={visibleReadCount}
          minutes={minutesRead}
          highlights={highlightCount ?? 0}
          hideRead={hideRead}
          onToggleHideRead={toggleHideRead}
          onShowStories={revealStories}
          onOpenHighlights={openSavedHighlights}
        />
      ) : (
        <>
          {/* T19-p1 — the Photos chapter opens straight onto the wall, so the
              cover steps aside rather than pushing the pictures down a screen. */}
          {unfinished && <ContinueReadingCard story={unfinished} onOpen={continueReading} />}

          {!photosOpen && cover && (
            <CoverStory
              story={cover}
              isLater={triageMap[cover.article.id] === "later"}
              onToggleRead={toggleRead}
              onOpen={openStory}
            />
          )}

          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-serif text-lg font-semibold">Topics</h2>
              <div className="flex flex-wrap items-center gap-2">
                {/* v2.1b — one compact entry point to the swipe deck. Kept
                    outside `chapter-rail` so the rail's fit/fade geometry is
                    untouched on a phone. */}
                {!photosOpen && (
                  <button
                    type="button"
                    data-testid="open-triage"
                    data-count={untriagedUnread.length}
                    onClick={openTriage}
                    className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-accent/50 bg-accent/10 px-3 text-[0.75rem] font-semibold text-accent transition-colors hover:bg-accent/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  >
                    <ListChecks className="size-3.5" aria-hidden />
                    Triage
                    <span className="text-[0.75rem] font-semibold tabular-nums">
                      {untriagedUnread.length}
                    </span>
                  </button>
                )}
                {/* Photos have no read state, so the toggle steps aside while the
                    chapter is open and returns with the story list. */}
                {!photosOpen && <HideReadSwitch hidden={hideRead} onToggle={toggleHideRead} />}
              </div>
            </div>

            <div className="relative">
              <div
                ref={chapterRail.ref}
                role="group"
                aria-label="Topics"
                data-testid="chapter-rail"
                className="-mx-5 mt-2 flex gap-2 overflow-x-auto px-5 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:-mx-8 md:gap-3 md:px-8"
              >
                <button
                  type="button"
                  aria-pressed={allStoriesActive}
                  data-active={allStoriesActive}
                  data-testid="chapter-all"
                  onClick={() => selectChapter(null)}
                  className={`inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-4 text-[0.78rem] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                    allStoriesActive
                      ? "border-ink bg-ink text-canvas"
                      : "border-line bg-surface text-muted hover:text-ink"
                  }`}
                >
                  All stories
                  {/* T14b — no opacity on a count: at 70% the muted tone dropped
                      to 4.2:1 on Cabin Dim's surface. Full muted is legible in
                      every cabin light; the size/weight already make it secondary. */}
                  <span className="text-[0.75rem] font-semibold tabular-nums">
                    {visibleStoryCount}
                  </span>
                </button>

                {/* T19-p1 — packed photography gets its own chapter pill, so a
                    six-hour flight can reach the pictures in one tap instead of
                    scrolling past every story card. Only rendered when the
                    flight really carries verified photos (an Image-lite pack has
                    none), so the rail never promises an empty page. */}
                {galleryPhotos.length > 0 && (
                  <button
                    type="button"
                    aria-pressed={photosOpen}
                    data-active={photosOpen}
                    data-testid="chapter-photos"
                    data-photo-count={galleryPhotos.length}
                    onClick={selectPhotos}
                    className={`inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-4 text-[0.78rem] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                      photosOpen
                        ? "border-ink bg-ink text-canvas"
                        : "border-line bg-surface text-muted hover:text-ink"
                    }`}
                  >
                    <Images className="size-3.5" aria-hidden />
                    Photos
                    <span className="text-[0.75rem] font-semibold tabular-nums">
                      {galleryPhotos.length}
                    </span>
                  </button>
                )}

                {visibleChapters.map((chapter) => (
                  <button
                    key={chapter.id}
                    type="button"
                    aria-pressed={activeTopic === chapter.id}
                    data-active={activeTopic === chapter.id}
                    data-testid={`chapter-${chapter.id}`}
                    onClick={() => selectChapter(chapter.id)}
                    className={`inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-4 text-[0.78rem] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                      activeTopic === chapter.id
                        ? "border-ink bg-ink text-canvas"
                        : "border-line bg-surface text-muted hover:text-ink"
                    }`}
                  >
                    {chapter.name}
                    <span className="text-[0.75rem] font-semibold tabular-nums">
                      {visibleChapterCounts.get(chapter.id) ?? 0}
                    </span>
                  </button>
                ))}
              </div>

              {/* T5d-b — "there are more chapters this way" (decoration only). */}
              {chapterRail.showHint && (
                <div
                  aria-hidden="true"
                  data-testid="chapter-fade"
                  className="pointer-events-none absolute inset-y-0 -right-5 w-12 bg-gradient-to-l from-canvas via-canvas/70 to-transparent md:-right-8 md:w-16"
                />
              )}
            </div>

            {/* T8b-a — story length: the same pool as chapters + Hide read.
                Pictures carry no reading length, so this strip only belongs on
                the story pages. */}
            {!photosOpen && (
              <div className="relative mt-2 flex items-center gap-1.5 md:gap-3">
                {/* Outside the rail, so scrolling the choices never clips it. */}
                <span
                  aria-hidden="true"
                  data-testid="length-label"
                  className="shrink-0 pb-1 text-[0.75rem] font-semibold uppercase tracking-[0.08em] text-muted"
                >
                  Length
                </span>
                <div
                  ref={lengthRail.ref}
                  role="group"
                  aria-label="Story length"
                  data-testid="length-filter"
                  className="-mr-5 flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto pr-5 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:-mr-8 md:gap-3 md:pr-8"
                >
                  {LENGTH_FILTERS.map((filter) => (
                    <button
                      key={filter.id}
                      type="button"
                      aria-pressed={lengthFilter === filter.id}
                      data-testid={`length-${filter.id}`}
                      onClick={() => selectLength(filter.id)}
                      className={`inline-flex min-h-11 shrink-0 items-center rounded-full border px-4 text-[0.75rem] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                        lengthFilter === filter.id
                          ? "border-accent/50 bg-accent/10 text-accent"
                          : "border-line bg-surface text-muted hover:text-ink"
                      }`}
                    >
                      {filter.label}
                    </button>
                  ))}
                </div>
                {lengthRail.showHint && (
                  <div
                    aria-hidden="true"
                    data-testid="length-filter-fade"
                    className="pointer-events-none absolute inset-y-0 -right-5 w-12 bg-gradient-to-l from-canvas via-canvas/70 to-transparent md:-right-8 md:w-16"
                  />
                )}
              </div>
            )}
          </div>

          {photosOpen ? (
            /* T19-p1 — the photo chapter: the same verified masonry wall, shown
               uncollapsed at the top of the edition instead of after every card. */
            <div data-testid="photos-chapter" className="border-t border-line pt-6">
              <PhotoGallery photos={galleryPhotos} variant="chapter" />
            </div>
          ) : (
            <>
              <div data-testid="edition-search">
                {searchOpen ? (
                  <div className="flex items-center gap-2 border-b border-line pb-2">
                    <Search className="size-4 shrink-0 text-muted" aria-hidden />
                    <input
                      ref={searchInput}
                      type="search"
                      value={query}
                      data-testid="search-input"
                      aria-label="Search downloaded stories"
                      placeholder="Title, source or topic"
                      onChange={(event) => setQuery(event.target.value)}
                      className="w-full min-w-0 rounded-sm bg-transparent text-sm placeholder:text-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    />
                    <button
                      type="button"
                      aria-label="Close search"
                      onClick={closeSearch}
                      className="grid size-11 shrink-0 place-items-center rounded-full text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    >
                      <X className="size-4" aria-hidden />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    data-testid="search-toggle"
                    onClick={openSearch}
                    className="flex min-h-11 w-full items-center gap-2 border-b border-line pb-2 text-left text-sm text-muted transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                  >
                    <Search className="size-4 shrink-0" aria-hidden />
                    Search downloaded stories — works offline
                  </button>
                )}

                {searchOpen && (
                  <p
                    aria-live="polite"
                    data-testid="search-count"
                    className="mt-2 text-[0.75rem] leading-relaxed text-muted"
                  >
                    {searching
                      ? searchSettled
                        ? `${visibleResults.length} ${plural(visibleResults.length, "story", "stories")} found`
                        : "Searching this device…"
                      : "Every story on this device is searchable, even in airplane mode."}
                  </p>
                )}
              </div>

              {/* While the debounced search is still in flight, show nothing instead
                  of a contradictory "No story…" line beside "Searching this device…". */}
              {searching && !searchSettled ? null : listStories.length > 0 ? (
                <ol data-testid="story-list" className="divide-y divide-line lg:grid lg:grid-cols-2 lg:gap-x-12">
                  {listStories.map((story, index) => {
                    // T19-p2 — a 2-photo interlude after every sixth card. The
                    // pair advances by two each time, so consecutive interludes
                    // never repeat the same two pictures. Once the gallery runs
                    // out of unseen pairs the pauses stop altogether, so a long
                    // edition never loops back to pictures it already showed.
                    const interludeStart = ((index + 1) / INTERLUDE_EVERY - 1) * 2;
                    const showInterlude =
                      interludesActive &&
                      (index + 1) % INTERLUDE_EVERY === 0 &&
                      interludeStart < galleryPhotos.length;

                    return (
                      <Fragment key={story.article.id}>
                        <li className="py-5 first:pt-0 last:pb-0 lg:nth-2:border-t-0 lg:nth-2:pt-0">
                          <StoryCard
                            story={story}
                            isLater={triageMap[story.article.id] === "later"}
                            onToggleRead={toggleRead}
                            onOpen={openStory}
                          />
                        </li>
                        {showInterlude && (
                          <li data-testid="story-interlude" className="py-5 lg:col-span-2">
                            <PhotoInterlude
                              photos={galleryPhotos}
                              start={interludeStart}
                              onOpen={openInterludePhoto}
                              onShowAll={selectPhotos}
                            />
                          </li>
                        )}
                      </Fragment>
                    );
                  })}
                </ol>
              ) : (
                <p
                  data-testid="story-list-empty"
                  className="rounded-2xl border border-dashed border-line px-4 py-6 text-center text-[0.85rem] leading-relaxed text-muted"
                >
                  {searching
                    ? `No story on this device mentions “${query.trim()}”.`
                    : lengthFilter !== "all"
                      ? "No story of that length in this topic. Try All."
                      : hideRead
                        ? "Every story here is read. Turn off Hide read to look back."
                        : "This topic is empty."}
                </p>
              )}
            </>
          )}
        </>
      )}

      {/* T9b/T9d — the back of the magazine: verified Wikimedia photos plus the
          flight's memes and comics. Deliberately outside the cover/list branch
          (a finished edition keeps its spread) and hidden entirely when empty.
          T19-p1: when the Photos chapter is open the wall already sits at the
          top, so the back-of-magazine copy steps aside instead of repeating. */}
      {galleryPhotos.length > 0 && !photosOpen && (
        <div className="border-t border-line pt-6">
          <PhotoGallery photos={galleryPhotos} />
        </div>
      )}

      {/* T19-p2 — the interlude's viewer. The pair lives in the story list, so
          the overlay is mounted here; it is the same `GalleryViewer` the
          back-page spread uses, showing the whole packed gallery. */}
      {interludeIndex !== null && (
        <GalleryViewer
          photos={galleryPhotos}
          index={interludeIndex}
          onChange={changeInterludePhoto}
          onClose={closeInterlude}
        />
      )}

      {/* T10a-b — the Puzzles spread closes the edition. A sibling of the
          cover/list branch (and of the colophon) so a finished flight keeps its
          puzzle, exactly like the photo spread above it.
          T14-0: hidden behind `ENABLE_PUZZLES` (currently off), so no section,
          heading or control renders and the chunk is never requested. */}
      {PuzzleSpread && (
        <div className="border-t border-line pt-6">
          <Suspense fallback={null}>
            <PuzzleSpread />
          </Suspense>
        </div>
      )}

      {/* T12b — the last page of the arc: reading, then night. A sibling of the
          colophon branch too, so a finished edition can still wind down. */}
      <div className="border-t border-line pt-6">
        <section aria-labelledby="wind-down-heading" className="space-y-2">
          <p className="eyebrow">Wind down</p>
          <h2
            id="wind-down-heading"
            className="font-serif text-lg font-semibold tracking-tight"
          >
            Two sounds for the lights going off.
          </h2>
          <p className="text-[0.85rem] leading-relaxed text-muted">
            Rain on the window or soft ambient music, already saved on this device. A sleep
            timer fades it out without downloading a thing.
          </p>
          <button
            type="button"
            data-testid="open-winddown"
            onClick={openWindDown}
            className="inline-flex min-h-11 items-center rounded-full border border-ink bg-ink px-4 text-[0.75rem] font-semibold text-canvas transition-opacity hover:opacity-85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            Wind Down →
          </button>
        </section>
      </div>

      {/* T18c-a — the last line of the magazine, and only when configured. */}
      <SupportFooter />

      {windDownOpen && <WindDownMode onClose={closeWindDown} />}

      {/* v2.1b — the triage deck sits above the edition and below its stacked
          reader. Both overlays own a chained history entry, so Back peels
          reader -> deck -> reading list without leaving the app. */}
      {triageOpen && !windDownOpen && (
        <TriageDeck
          stories={view.stories}
          readerOpen={Boolean(triageReadingStory)}
          onClose={() => closeTriage("control")}
          onOpenStory={openTriageStory}
          onOpenSettings={onOpenSettings}
        />
      )}

      {triageReadingStory && triageOpen && (
        <ArticleReader
          key={`triage-${triageReadingStory.article.id}`}
          story={triageReadingStory}
          stories={view.stories}
          isStoryHidden={isStoryHidden}
          onClose={() => closeTriageReader("control")}
          onNavigate={navigateTriageReader}
          onStoryPatch={patchStory}
          onPaceMeasured={handlePaceMeasured}
        />
      )}

      {readingStory && (
        <ArticleReader
          key={readingStory.article.id}
          story={readingStory}
          stories={view.stories}
          isStoryHidden={isStoryHidden}
          onClose={() => closeReader("control")}
          onNavigate={(next) => setReadingId(next.article.id)}
          onStoryPatch={patchStory}
          onPaceMeasured={handlePaceMeasured}
        />
      )}
    </section>
  );
}

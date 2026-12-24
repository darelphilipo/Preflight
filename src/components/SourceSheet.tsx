import { useEffect, useRef } from "react";
import { ChevronRight, Clock3, VolumeX, X } from "lucide-react";
import { formatReadingTime, type EditionStory } from "../lib/edition";

/**
 * v2.2c — the reader's Source sheet.
 *
 * The tappable source badge opens this quiet sheet over the story: it lists the
 * other stories from the same publisher already in the current pack and offers
 * a one-tap mute/unmute for that source. Everything reads from IndexedDB and
 * localStorage, so it works with the radios off.
 *
 * Dismissal and history ownership stay with `ArticleReader` (the sheet is
 * stateless, like `ReaderTypography` and `ReaderImageViewer`). A sample preview
 * never shows a story list or mute control because neither belongs to a packed
 * edition.
 */

type SourceSheetProps = {
  sourceName: string;
  /** Other stories from the same publisher in the current pack. */
  stories: EditionStory[];
  muted: boolean;
  preview?: boolean;
  onToggleMute: () => void;
  onOpenStory: (story: EditionStory) => void;
  onClose: () => void;
};

export default function SourceSheet({
  sourceName,
  stories,
  muted,
  preview = false,
  onToggleMute,
  onOpenStory,
  onClose,
}: SourceSheetProps) {
  const closeRef = useRef<HTMLButtonElement | null>(null);

  // Move focus into the sheet so a keyboard or screen-reader traveller lands on
  // its close control instead of the story underneath.
  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  const storyWord = stories.length === 1 ? "story" : "stories";

  return (
    <div className="fixed inset-0 z-[55] flex items-end justify-center sm:items-center">
      <div
        aria-hidden
        data-testid="source-sheet-backdrop"
        onClick={onClose}
        className="absolute inset-0 bg-ink/40 backdrop-blur-sm"
      />

      <div
        id="source-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="source-sheet-heading"
        data-testid="source-sheet"
        className="relative max-h-[88dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl border border-line bg-surface px-5 pt-4 pb-[calc(env(safe-area-inset-bottom,0px)+1.25rem)] text-ink shadow-[0_-18px_50px_-24px_rgba(0,0,0,0.55)] sm:mx-6 sm:rounded-card"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[0.75rem] font-semibold uppercase tracking-[0.16em] text-muted">
              Source
            </p>
            <h2
              id="source-sheet-heading"
              className="mt-1 font-serif text-[1.3rem] leading-tight font-semibold text-ink"
            >
              {sourceName}
            </h2>
            <p
              data-testid="source-sheet-count"
              className="mt-1 text-[0.78rem] leading-relaxed text-muted"
            >
              {preview
                ? "Sample previews show one story at a time."
                : stories.length === 0
                  ? "No other stories from this source in this edition."
                  : `${stories.length} more ${storyWord} from this source in your edition.`}
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            data-testid="source-sheet-close"
            aria-label="Close source sheet"
            onClick={onClose}
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-full border border-line bg-surface text-ink transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>

        {preview ? (
          <p
            data-testid="source-preview-note"
            className="mt-4 rounded-xl border border-dashed border-line bg-surface-2 px-3 py-3 text-[0.78rem] leading-relaxed text-muted"
          >
            This is a sample story. Download the flight to browse a publisher and mute
            sources.
          </p>
        ) : (
          <>
            {stories.length > 0 && (
              <section aria-labelledby="source-stories-heading" className="mt-4">
                <h3
                  id="source-stories-heading"
                  className="text-[0.75rem] font-semibold uppercase tracking-[0.14em] text-muted"
                >
                  More from this source
                </h3>
                <ul data-testid="source-stories-list" className="mt-2 space-y-2">
                  {stories.map((story) => {
                    const content = story.content;
                    if (!content) return null;
                    const minutes =
                      story.readMinutes ??
                      content.readMinutes ??
                      story.article.readMinutes ??
                      0;

                    return (
                      <li key={story.article.id}>
                        <button
                          type="button"
                          data-testid="source-story-row"
                          data-story-id={story.article.id}
                          aria-label={`Read ${content.title}`}
                          onClick={() => onOpenStory(story)}
                          className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl border border-line bg-surface px-3 py-2.5 text-left transition-colors hover:border-accent/50 hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block text-[0.75rem] font-semibold uppercase tracking-[0.12em] text-muted">
                              {content.topicName}
                            </span>
                            <span className="mt-0.5 line-clamp-2 block font-serif text-[1rem] leading-snug font-semibold text-ink">
                              {content.title}
                            </span>
                            <span className="mt-1 flex items-center gap-1.5 text-[0.75rem] font-medium text-muted">
                              <Clock3 className="size-3.5" aria-hidden />
                              {formatReadingTime(minutes)} read
                              {story.article.isRead ? " · Read" : ""}
                            </span>
                          </span>
                          <ChevronRight className="size-4 shrink-0 text-accent" aria-hidden />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            <section className="mt-5 border-t border-line pt-4">
              <button
                type="button"
                data-testid="source-mute-toggle"
                aria-pressed={muted}
                onClick={onToggleMute}
                className={`inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border px-4 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                  muted
                    ? "border-accent bg-accent text-accent-ink hover:opacity-90"
                    : "border-line bg-surface text-ink hover:bg-surface-2"
                }`}
              >
                <VolumeX className="size-4 shrink-0" aria-hidden />
                {muted ? "Unmute this source" : "Mute this source"}
              </button>
              <p
                data-testid="source-mute-note"
                className="mt-2 text-[0.75rem] leading-relaxed text-muted"
              >
                {muted
                  ? `${sourceName} is muted on this device. Its stories stay out of your edition and Triage deck.`
                  : `Hide stories from ${sourceName} in your edition and Triage deck. Stored on this device only.`}
              </p>
            </section>
          </>
        )}
      </div>
    </div>
  );
}

import { ArrowRight, ChevronDown, Loader2 } from "lucide-react";
import type { CatalogSample } from "../lib/flightPacker";
import { sampleReadMinutes } from "../lib/preview";

/**
 * Issue — "Peek inside before packing".
 *
 * Cold visitors cannot see what Preflight reads like before they commit to a
 * download. This quiet block sits under the primary CTA and shows three real
 * stories from the topics already selected — source, reading time, serif
 * headline, one line of standfirst and a `Preview →` affordance.
 *
 * Nothing is downloaded ahead of the tap. The teasers come from the catalog
 * `index.json`, so mounting `#preflight` never fetches a `/data/topics/*.json`
 * file; the body is read lazily only when a card is opened. An older deployed
 * index with no `samples` shows one quiet button instead, and only that tap
 * reads the topic files.
 *
 * Once an edition is on the device the block folds into one quiet row, so a
 * returning traveller's handoff stays the loudest thing on the card.
 */

export type SamplePreviewProps = {
  samples: CatalogSample[];
  /** A legacy index is being read after the traveller tapped the button. */
  loading: boolean;
  /** The catalog is ready and the device is online — a tap may fetch. */
  canFetch: boolean;
  /** An edition already exists on this device — the block waits folded. */
  collapsed: boolean;
  expanded: boolean;
  /** The sample whose body is being fetched right now, if any. */
  openingId?: string | null;
  onToggle: () => void;
  onFetch: () => void;
  onOpen: (sample: CatalogSample) => void;
};

export default function SamplePreview({
  samples,
  loading,
  canFetch,
  collapsed,
  expanded,
  openingId = null,
  onToggle,
  onFetch,
  onOpen,
}: SamplePreviewProps) {
  // Offline with nothing cached: say nothing rather than promise a peek.
  if (samples.length === 0 && !loading && !canFetch) return null;

  const showCards = !collapsed || expanded;

  return (
    <section
      aria-labelledby="sample-preview-heading"
      data-testid="sample-preview"
      data-collapsed={collapsed && !expanded ? "true" : "false"}
      data-state={loading && samples.length === 0 ? "loading" : "ready"}
      className="rounded-card border border-line bg-surface p-3"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2
            id="sample-preview-heading"
            className="font-serif text-[1.02rem] leading-tight font-semibold tracking-tight"
          >
            Peek inside before packing
          </h2>
          <p className="mt-0.5 text-[0.8rem] leading-snug text-muted">
            Three real stories from your topics — no download yet.
          </p>
        </div>

        {collapsed && (
          <button
            type="button"
            data-testid="preview-toggle"
            aria-expanded={expanded}
            aria-controls="sample-preview-cards"
            onClick={onToggle}
            className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-full border border-line px-3 text-[0.8rem] font-medium text-muted transition-colors hover:bg-surface-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            {expanded ? "Hide" : "Show"}
            <ChevronDown
              aria-hidden
              className={`size-4 transition-transform ${expanded ? "rotate-180" : ""}`}
            />
          </button>
        )}
      </div>

      {showCards && (
        <div id="sample-preview-cards" className="mt-2 space-y-1.5">
          {samples.length === 0 ? (
            loading ? (
              <p
                data-testid="preview-loading"
                className="flex items-center gap-2 px-1 py-2 text-[0.82rem] leading-relaxed text-muted"
              >
                <Loader2 className="size-4 animate-spin" aria-hidden />
                Choosing a few stories…
              </p>
            ) : (
              <button
                type="button"
                data-testid="preview-fetch"
                onClick={onFetch}
                className="inline-flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border border-dashed border-line bg-canvas px-3 text-[0.82rem] font-medium text-muted transition-colors hover:border-accent/50 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              >
                Preview sample stories
                <ArrowRight className="size-4 shrink-0" aria-hidden />
              </button>
            )
          ) : (
            samples.map((sample) => {
              const opening = openingId === sample.id;

              return (
                <button
                  key={sample.id}
                  type="button"
                  data-testid={`preview-card-${sample.id}`}
                  aria-label={`Preview ${sample.title}`}
                  aria-busy={opening || undefined}
                  disabled={opening}
                  onClick={() => onOpen(sample)}
                  className="group flex min-h-11 w-full items-start gap-3 rounded-xl border border-line bg-canvas px-3 py-2.5 text-left transition-colors hover:border-accent/50 hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-70"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-[0.75rem] font-semibold uppercase tracking-[0.12em] text-muted">
                      {sample.sourceName}
                      {" · "}
                      {sampleReadMinutes(sample)} min read
                    </span>
                    <span className="mt-1 block font-serif text-[0.98rem] leading-[1.25] font-semibold text-balance">
                      {sample.title}
                    </span>
                    {sample.excerpt && (
                      <span className="mt-1 block truncate text-[0.82rem] leading-snug text-muted">
                        {sample.excerpt}
                      </span>
                    )}
                  </span>
                  <span className="mt-0.5 inline-flex shrink-0 items-center gap-1 text-[0.75rem] font-semibold text-accent">
                    {opening ? "Opening" : "Preview"}
                    {opening ? (
                      <Loader2 className="size-3.5 animate-spin" aria-hidden />
                    ) : (
                      <ArrowRight className="size-3.5" aria-hidden />
                    )}
                  </span>
                </button>
              );
            })
          )}
        </div>
      )}
    </section>
  );
}

import type { MouseEvent } from "react";
import { trackEvent } from "../lib/analytics";

/** The static guides under `public/<slug>/`, shortest useful name first. */
const GUIDES = [
  { slug: "offline-reading-flights", label: "Flights" },
  { slug: "offline-commute-reading", label: "Commutes" },
  { slug: "offline-reading-without-wifi", label: "No Wi-Fi" },
  { slug: "distraction-free-reading", label: "Distraction-free" },
  { slug: "pocket-alternative", label: "Pocket alternative" },
  { slug: "omnivore-instapaper-alternative", label: "Omnivore alternative" },
] as const;

/** The longest a tap may wait for its anonymous count to be stored. */
const TRACK_WAIT_MS = 250;

/**
 * Leaving the page can drop a write that is still in flight, so a plain tap
 * stores its count first. New-tab clicks keep the browser's own behaviour.
 */
function openGuide(event: MouseEvent<HTMLAnchorElement>, slug: string): void {
  const tracked = trackEvent("guide_opened", { guide: slug });
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

  event.preventDefault();
  const { href } = event.currentTarget;
  const capped = new Promise((resolve) => window.setTimeout(resolve, TRACK_WAIT_MS));
  void Promise.race([tracked, capped]).then(() => window.location.assign(href));
}

/**
 * A quiet row of real links to the guides, so visitors and search engines can
 * reach them from the home page. They are plain page loads (Back returns to the
 * app), and the documents are precached, so they open offline too.
 */
export default function GuideLinks() {
  return (
    <ul
      aria-label="Reading guides"
      data-testid="guide-links"
      className="mt-8 flex flex-wrap justify-center gap-x-4"
    >
      {GUIDES.map(({ slug, label }) => (
        <li key={slug}>
          <a
            href={`${import.meta.env.BASE_URL}${slug}/`}
            onClick={(event) => openGuide(event, slug)}
            className="inline-flex min-h-11 items-center text-[0.75rem] text-muted transition-colors hover:text-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            {label}
          </a>
        </li>
      ))}
    </ul>
  );
}

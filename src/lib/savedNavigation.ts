/**
 * T8b-c — "straight to Saved highlights" intent.
 *
 * The End of Edition colophon lives on the Edition tab, but the kept passages
 * live on the Saved tab, and the two views are siblings that never share state
 * (App remounts the active view on every tab switch). A module-level one-shot
 * flag is enough: the colophon drops the request, switches tab, and the Saved
 * view consumes it on its first render with data — after which it is gone, so a
 * later visit to Saved starts at the top and never re-scrolls.
 */
let highlightsRequested = false;

export function requestSavedHighlights(): void {
  highlightsRequested = true;
}

/** True exactly once per request. */
export function consumeSavedHighlightsRequest(): boolean {
  const requested = highlightsRequested;
  highlightsRequested = false;
  return requested;
}

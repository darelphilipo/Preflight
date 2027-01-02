import { useEffect, useState } from "react";
import { IMAGE_CACHE_NAME, openCache, resolveCatalogUrl } from "./flightPacker";
import { subscribePhotosSaved } from "./photoBackfill";

/** The cover is blown up to the width of the page. */
const MIN_COVER_WIDTH = 600;
const LOAD_TIMEOUT_MS = 5_000;
/** Saved photos cost nothing to try; each one over the network may be slow. */
const MAX_NETWORK_TRIES = 3;

/** Loads, is wide enough, and is not upright. Never waits on a stalled request. */
function fitsCover(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const image = new Image();
    const done = (fits: boolean) => {
      window.clearTimeout(timer);
      image.onload = image.onerror = null;
      if (!fits) image.src = "";
      resolve(fits);
    };
    const timer = window.setTimeout(() => done(false), LOAD_TIMEOUT_MS);
    image.onload = () =>
      done(image.naturalWidth >= MIN_COVER_WIDTH && image.naturalWidth >= image.naturalHeight);
    image.onerror = () => done(false);
    image.src = url;
  });
}

async function findCover(photos: readonly string[], closed: () => boolean): Promise<string | null> {
  const cache = await openCache(IMAGE_CACHE_NAME);
  const missing: string[] = [];
  // The copy on the device first: the page's own image request can fail or stall
  // on a weak connection even though the photo is safely stored.
  for (const photo of photos) {
    if (closed()) return null;
    const blob = await cache
      ?.match(resolveCatalogUrl(photo))
      .then((hit) => hit?.blob())
      .catch(() => undefined);
    if (!blob || blob.size === 0) {
      missing.push(photo);
      continue;
    }
    const url = URL.createObjectURL(blob);
    if (await fitsCover(url)) return url;
    URL.revokeObjectURL(url);
  }
  for (const photo of missing.slice(0, MAX_NETWORK_TRIES)) {
    if (closed()) return null;
    const url = resolveCatalogUrl(photo);
    if (await fitsCover(url)) return url;
  }
  return null;
}

/**
 * The first of these downloaded photos that can fill the cover, ready to show.
 * `undefined` while still looking, `null` when none of them will do.
 */
export function useSavedCover(photos: readonly string[] | null): string | null | undefined {
  const [found, setFound] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    if (!photos) return;
    let closed = false;
    let looking = false;
    let current: string | null = null;
    const look = async () => {
      if (looking || current) return;
      looking = true;
      const url = await findCover(photos, () => closed).catch(() => null);
      looking = false;
      if (closed) {
        if (url?.startsWith("blob:")) URL.revokeObjectURL(url);
        return;
      }
      current = url;
      setFound(url);
    };
    void look();
    const stop = subscribePhotosSaved(() => void look());
    return () => {
      closed = true;
      stop();
      if (current?.startsWith("blob:")) URL.revokeObjectURL(current);
      setFound(undefined);
    };
  }, [photos]);

  return found;
}

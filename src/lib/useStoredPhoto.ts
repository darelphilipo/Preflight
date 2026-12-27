import { useEffect, useRef, useState } from "react";
import { IMAGE_CACHE_NAME, openCache, resolveCatalogUrl } from "./flightPacker";
import { subscribePhotosSaved } from "./photoBackfill";
import { subscribeOnlineStatus } from "./useOnlineStatus";

/**
 * A packed photo for an `<img>`, or `null` when there is nothing to show.
 *
 * On a first visit the service worker may not be answering yet, so the browser
 * asks the network, and one failure there used to hide a photo that is safely
 * stored. A failed load therefore reads the stored copy directly, and looks
 * again when more photos are saved or the connection returns.
 */
export function useStoredPhoto(source: string | null | undefined): {
  src: string | null;
  onError: () => void;
} {
  const url = source ? resolveCatalogUrl(source) : null;
  const [state, setState] = useState<{
    url: string | null;
    failed: boolean;
    /** The stored copy, once read. */
    stored?: string;
    /** Even the stored copy cannot be shown. */
    unusable?: boolean;
  }>({ url, failed: false });
  const current: typeof state = state.url === url ? state : { url, failed: false };
  const objectUrl = useRef<string | null>(null);

  useEffect(
    () => () => {
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
      objectUrl.current = null;
    },
    [url]
  );

  const { failed, stored, unusable } = current;
  useEffect(() => {
    if (!failed || stored || !url) return;
    let closed = false;
    const look = async () => {
      const cache = await openCache(IMAGE_CACHE_NAME);
      const blob = await cache
        ?.match(url)
        .then((hit) => hit?.blob())
        .catch(() => undefined);
      if (closed || !blob || blob.size === 0) return;
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
      objectUrl.current = URL.createObjectURL(blob);
      setState({ url, failed: true, stored: objectUrl.current });
    };
    void look();
    const stopSaved = subscribePhotosSaved(() => void look());
    const stopOnline = subscribeOnlineStatus(() => void look());
    return () => {
      closed = true;
      stopSaved();
      stopOnline();
    };
  }, [failed, stored, url]);

  return {
    src: unusable ? null : failed ? (stored ?? null) : url,
    onError: () => setState({ url, failed: true, stored, unusable: Boolean(stored) }),
  };
}

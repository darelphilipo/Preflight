import { expect, test } from "@playwright/test";
import {
  IMAGE_FETCH_ATTEMPTS,
  IMAGE_RETRY_BACKOFF_MS,
  IMAGE_TIMEOUT_MS,
  fetchImageWithRetry,
} from "../src/lib/flightPacker";

/**
 * Issue — resilient image downloads (pure Node, no browser).
 *
 * Airport Wi-Fi drops a socket at the worst moment, and the old packer gave a
 * photo exactly one attempt. The rule is now: 20 s per attempt, one automatic
 * retry after a ~400 ms backoff, then the ordinary "photo missing" verdict.
 *
 * These cases drive `fetchImageWithRetry()` with an injected fake so the retry
 * is proven without a real network, a real 20 s wait, or a deploy.
 */

test.describe("resilient image fetching", () => {
  test("the packer waits 20s per attempt and retries exactly once", () => {
    expect(IMAGE_TIMEOUT_MS).toBe(20_000);
    expect(IMAGE_FETCH_ATTEMPTS).toBe(2);
    expect(IMAGE_RETRY_BACKOFF_MS).toBe(400);
  });

  test("an image fetch that fails once succeeds cleanly on its retry", async () => {
    const photo = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]);
    const waits: number[] = [];
    let calls = 0;

    const result = await fetchImageWithRetry("https://cdn.example.com/photo.webp", {
      wait: async (ms) => {
        waits.push(ms);
      },
      fetchImpl: (async () => {
        calls += 1;
        if (calls === 1) throw new Error("connection reset");
        return new Response(photo, {
          status: 200,
          headers: { "content-type": "image/webp" },
        });
      }) as typeof fetch,
    });

    // The first attempt failed; the retry landed, so the photo is verified.
    expect(calls).toBe(2);
    expect(waits).toEqual([IMAGE_RETRY_BACKOFF_MS]);
    expect(result).not.toBeNull();
    expect(result?.blob.size).toBe(photo.byteLength);
    expect(result?.contentType).toBe("image/webp");
  });

  test("an abort at the deadline is retried once before the photo is skipped", async () => {
    const photo = new Uint8Array([82, 73, 70, 70, 5, 6, 7, 8]);
    const waits: number[] = [];
    let calls = 0;

    const result = await fetchImageWithRetry("https://cdn.example.com/slow.webp", {
      wait: async (ms) => {
        waits.push(ms);
      },
      fetchImpl: (async () => {
        calls += 1;
        if (calls === 1) throw new DOMException("aborted", "AbortError");
        return new Response(photo, {
          status: 200,
          headers: { "content-type": "image/webp" },
        });
      }) as typeof fetch,
    });

    expect(result?.blob.size).toBe(photo.byteLength);
    expect(calls).toBe(2);
    expect(waits).toEqual([IMAGE_RETRY_BACKOFF_MS]);
  });

  test("a permanent 404 is skipped without spending the retry", async () => {
    let calls = 0;
    let waited = 0;

    const result = await fetchImageWithRetry("https://cdn.example.com/gone.webp", {
      wait: async () => {
        waited += 1;
      },
      fetchImpl: (async () => {
        calls += 1;
        return new Response("not found", { status: 404 });
      }) as typeof fetch,
    });

    expect(result).toBeNull();
    expect(calls).toBe(1);
    expect(waited).toBe(0);
  });

  test("a server error earns the retry", async () => {
    const photo = new Uint8Array([82, 73, 70, 70, 9, 10, 11, 12]);
    let calls = 0;

    const result = await fetchImageWithRetry("https://cdn.example.com/flaky.webp", {
      wait: async () => {},
      fetchImpl: (async () => {
        calls += 1;
        if (calls === 1) return new Response("busy", { status: 503 });
        return new Response(photo, {
          status: 200,
          headers: { "content-type": "image/webp" },
        });
      }) as typeof fetch,
    });

    expect(result?.blob.size).toBe(photo.byteLength);
    expect(calls).toBe(2);
  });

  test("a photo that keeps failing is skipped after its one retry", async () => {
    const waits: number[] = [];
    let calls = 0;

    const result = await fetchImageWithRetry("https://cdn.example.com/dead.webp", {
      wait: async (ms) => {
        waits.push(ms);
      },
      fetchImpl: (async () => {
        calls += 1;
        throw new Error("hotspot dropped");
      }) as typeof fetch,
    });

    // Bounded: two attempts and one backoff, then the ordinary "missing photo".
    expect(result).toBeNull();
    expect(calls).toBe(2);
    expect(waits).toEqual([IMAGE_RETRY_BACKOFF_MS]);
  });
});

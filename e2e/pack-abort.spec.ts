import { expect, test } from "@playwright/test";
import {
  PackError,
  fetchImageWithRetry,
  isPackCancelled,
  runWithConcurrency,
  throwIfAborted,
} from "../src/lib/flightPacker";

/**
 * Issue — mid-pack cancel (pure Node, no browser).
 *
 * The boarding card can stop a download, and the packer must honour that
 * decision at every seam: before a phase, between queued images, and in the
 * middle of one image request. These cases prove the primitives without a
 * network, IndexedDB or a real 20 s deadline; the browser-level behaviour lives
 * in `pack-cancel.spec.ts`.
 */

test.describe("mid-pack cancel primitives", () => {
  test("a cancelled pack throws one quiet, recognisable PackError", () => {
    const controller = new AbortController();

    expect(() => throwIfAborted(controller.signal)).not.toThrow();
    expect(() => throwIfAborted(undefined)).not.toThrow();

    controller.abort();

    let caught: unknown;
    try {
      throwIfAborted(controller.signal);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(PackError);
    expect((caught as PackError).code).toBe("cancelled");
    expect((caught as PackError).message).toBe("Download cancelled.");
    expect(isPackCancelled(caught)).toBe(true);
    expect(isPackCancelled(new PackError("network", "offline"))).toBe(false);
    expect(isPackCancelled(new Error("cancelled"))).toBe(false);
  });

  test("runWithConcurrency stops dispatching once the signal aborts", async () => {
    const controller = new AbortController();
    const seen: number[] = [];

    await runWithConcurrency(
      Array.from({ length: 10 }, (_, index) => index),
      2,
      async (item) => {
        seen.push(item);
        if (item === 0) controller.abort();
        await new Promise((resolve) => setTimeout(resolve, 5));
      },
      controller.signal
    );

    expect(seen).toContain(0);
    expect(seen.length).toBeLessThanOrEqual(2);
    expect(seen).not.toContain(5);
    expect(seen).not.toContain(9);
  });

  test("an already-cancelled signal never starts an image request", async () => {
    const controller = new AbortController();
    controller.abort();

    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      return new Response();
    }) as typeof fetch;

    await expect(
      fetchImageWithRetry("https://example.test/a.webp", {
        signal: controller.signal,
        fetchImpl,
        wait: async () => {},
        backoffMs: 0,
      })
    ).rejects.toMatchObject({ code: "cancelled" });

    expect(calls).toBe(0);
  });

  test("cancelling mid-download aborts the request and skips the retry", async () => {
    const controller = new AbortController();

    let calls = 0;
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls += 1;
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        });
      });
    }) as typeof fetch;

    const pending = fetchImageWithRetry("https://example.test/a.webp", {
      signal: controller.signal,
      fetchImpl,
      wait: async () => {},
      backoffMs: 0,
    });

    // The first attempt is already in flight at this point.
    expect(calls).toBe(1);
    controller.abort();

    await expect(pending).rejects.toMatchObject({ code: "cancelled" });
    expect(calls).toBe(1);
  });
});

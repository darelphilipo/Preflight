import { expect, test } from "@playwright/test";
import { ALLOWED_ANALYTICS_EVENTS } from "../src/lib/analyticsEvents";
import {
  SHARE_COPIED_MESSAGE,
  SHARE_TEXT,
  SHARE_TITLE,
  SHARE_URL,
  shareData,
  sharePreflight,
  type ShareNavigator,
} from "../src/lib/share";

/**
 * Issue — "Share Preflight" policy (pure Node, no browser).
 *
 * Native Web Share first, clipboard second, and a dismissed OS sheet is a quiet
 * "nothing happened". Only the method and the surface are ever counted — never
 * the shared text or a recipient. The rendered buttons are graded on both
 * viewports in `share-preflight.spec.ts`.
 */

type Tracked = { name: string; props: Record<string, unknown> };

function recorder() {
  const events: Tracked[] = [];
  return {
    events,
    track: (name: string, props: Record<string, unknown>) => {
      events.push({ name, props });
    },
  };
}

test.describe("share preflight policy", () => {
  test("uses the native share sheet when the browser offers it", async () => {
    const { events, track } = recorder();
    const shared: Array<{ title: string; text: string; url: string }> = [];
    const navigator: ShareNavigator = {
      share: async (data) => {
        shared.push(data);
      },
    };

    await expect(sharePreflight("colophon", { navigator, track })).resolves.toBe("native");

    expect(shared).toEqual([shareData()]);
    expect(shared[0]).toMatchObject({
      title: SHARE_TITLE,
      text: SHARE_TEXT,
      url: SHARE_URL,
    });
    expect(SHARE_URL).toBe("https://pre-flight.in");
    expect(SHARE_TEXT).toContain("free, no ads, no sign-up");
    expect(events).toEqual([
      { name: "app_shared", props: { method: "native", surface: "colophon" } },
    ]);
  });

  test("a dismissed native sheet is quiet: no clipboard, no receipt", async () => {
    const { events, track } = recorder();
    let copied = 0;
    const navigator: ShareNavigator = {
      share: async () => {
        throw Object.assign(new Error("dismissed"), { name: "AbortError" });
      },
      clipboard: {
        writeText: async () => {
          copied += 1;
        },
      },
    };

    await expect(sharePreflight("settings", { navigator, track })).resolves.toBe(
      "cancelled"
    );
    expect(copied).toBe(0);
    expect(events).toEqual([]);
  });

  test("falls back to copying the product URL", async () => {
    const { events, track } = recorder();
    const copied: string[] = [];
    const navigator: ShareNavigator = {
      clipboard: {
        writeText: async (text) => {
          copied.push(text);
        },
      },
    };

    await expect(sharePreflight("settings", { navigator, track })).resolves.toBe(
      "clipboard"
    );
    expect(copied).toEqual(["https://pre-flight.in"]);
    expect(events).toEqual([
      { name: "app_shared", props: { method: "clipboard", surface: "settings" } },
    ]);
    expect(SHARE_COPIED_MESSAGE).toBe("Link copied — ready to share.");
  });

  test("a failed native call still tries the clipboard", async () => {
    const { events, track } = recorder();
    let copied = 0;
    const navigator: ShareNavigator = {
      share: async () => {
        throw new Error("share unavailable");
      },
      clipboard: {
        writeText: async () => {
          copied += 1;
        },
      },
    };

    await expect(sharePreflight("colophon", { navigator, track })).resolves.toBe(
      "clipboard"
    );
    expect(copied).toBe(1);
    expect(events).toEqual([
      { name: "app_shared", props: { method: "clipboard", surface: "colophon" } },
    ]);
  });

  test("reports a failure instead of pretending a link was copied", async () => {
    const { events, track } = recorder();
    const navigator: ShareNavigator = {
      clipboard: {
        writeText: async () => {
          throw new Error("blocked");
        },
      },
    };

    await expect(sharePreflight("settings", { navigator, track })).resolves.toBe("failed");
    expect(events).toEqual([]);
  });

  test("the share receipt is in the shared allow-list", () => {
    expect(ALLOWED_ANALYTICS_EVENTS).toContain("app_shared");
  });
});

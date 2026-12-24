import fs from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  CONTENT_FILTERS_STORAGE_KEY,
  addBlockedWord,
  isArticleFiltered,
  muteSource,
  normalizeSourceKey,
  readContentFilters,
  removeBlockedWord,
  subscribeContentFilters,
  unmuteSource,
  useContentFilters,
  type ContentFiltersStorage,
} from "../src/lib/contentFilters";

/**
 * v2.2a — Content filter store (pure Node, zero browser fixture).
 *
 * These cases pin the offline persistence and matching contract with an
 * in-memory `localStorage` stub: blocked words and muted sources round-trip
 * under `preflight:contentFilters` in canonical form, whole-word/phrase
 * matching only reads title + excerpt (`art` never hides `article`), source
 * keys normalize, subscriptions announce real writes only, and blocked or
 * corrupt storage degrades silently. No UI is mounted by design.
 */

class MemoryStorage implements ContentFiltersStorage {
  private readonly data = new Map<string, string>();

  getItem(key: string): string | null {
    return this.data.has(key) ? this.data.get(key)! : null;
  }

  setItem(key: string, value: string): void {
    this.data.set(key, String(value));
  }

  removeItem(key: string): void {
    this.data.delete(key);
  }
}

const ORIGINAL_LOCAL_STORAGE = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

function installStorage(storage: unknown): void {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: storage,
  });
}

function removeStorage(): void {
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: undefined,
  });
}

test.beforeEach(() => {
  installStorage(new MemoryStorage());
});

test.afterEach(() => {
  if (ORIGINAL_LOCAL_STORAGE) {
    Object.defineProperty(globalThis, "localStorage", ORIGINAL_LOCAL_STORAGE);
  } else {
    removeStorage();
  }
});

test.describe("content filter persistence", () => {
  test("stores normalized blocked words and muted sources under preflight:contentFilters", () => {
    const storage = new MemoryStorage();
    installStorage(storage);

    expect(CONTENT_FILTERS_STORAGE_KEY).toBe("preflight:contentFilters");
    expect(readContentFilters()).toEqual({ blockedWords: [], mutedSources: [] });

    expect(addBlockedWord("  Climate   Change ")).toBe(true);
    expect(addBlockedWord("climate change")).toBe(false);
    expect(addBlockedWord("ART")).toBe(true);
    expect(addBlockedWord("   ")).toBe(false);
    expect(addBlockedWord(undefined as never)).toBe(false);

    expect(muteSource("  The   Hindu ")).toBe(true);
    expect(muteSource("the hindu")).toBe(false);
    expect(muteSource("   ")).toBe(false);
    expect(muteSource(undefined as never)).toBe(false);

    expect(readContentFilters()).toEqual({
      blockedWords: ["climate change", "art"],
      mutedSources: ["the hindu"],
    });

    expect(JSON.parse(storage.getItem(CONTENT_FILTERS_STORAGE_KEY)!)).toEqual({
      blockedWords: ["climate change", "art"],
      mutedSources: ["the hindu"],
    });
    expect(storage.getItem(CONTENT_FILTERS_STORAGE_KEY)).not.toMatch(/https?:|@/);

    expect(removeBlockedWord("ART")).toBe(true);
    expect(removeBlockedWord("art")).toBe(false);
    expect(unmuteSource("THE HINDU")).toBe(true);
    expect(unmuteSource("the hindu")).toBe(false);
    expect(readContentFilters()).toEqual({
      blockedWords: ["climate change"],
      mutedSources: [],
    });

    // Emptying both lists retires the key cleanly.
    expect(removeBlockedWord("CLIMATE CHANGE")).toBe(true);
    expect(readContentFilters()).toEqual({ blockedWords: [], mutedSources: [] });
    expect(storage.getItem(CONTENT_FILTERS_STORAGE_KEY)).toBeNull();
  });

  test("normalizeSourceKey lowercases, trims and collapses whitespace", () => {
    expect(normalizeSourceKey("  The   Hindu  ")).toBe("the hindu");
    expect(normalizeSourceKey("BBC NEWS")).toBe("bbc news");
    expect(normalizeSourceKey("")).toBe("");
    expect(normalizeSourceKey("   ")).toBe("");
    expect(normalizeSourceKey(undefined as never)).toBe("");
  });

  test("corrupt or invalid storage reads as empty or a validated subset", () => {
    const storage = new MemoryStorage();
    installStorage(storage);

    storage.setItem(CONTENT_FILTERS_STORAGE_KEY, "{not valid json");
    expect(readContentFilters()).toEqual({ blockedWords: [], mutedSources: [] });

    storage.setItem(CONTENT_FILTERS_STORAGE_KEY, JSON.stringify(["art"]));
    expect(readContentFilters()).toEqual({ blockedWords: [], mutedSources: [] });

    storage.setItem(
      CONTENT_FILTERS_STORAGE_KEY,
      JSON.stringify({
        blockedWords: ["  Art  ", "art", "", 5, null, "C++"],
        mutedSources: ["The Hindu", "the   hindu", "", 7],
      }),
    );
    expect(readContentFilters()).toEqual({
      blockedWords: ["art", "c++"],
      mutedSources: ["the hindu"],
    });

    storage.setItem(
      CONTENT_FILTERS_STORAGE_KEY,
      JSON.stringify({ blockedWords: "art", mutedSources: {} }),
    );
    expect(readContentFilters()).toEqual({ blockedWords: [], mutedSources: [] });

    // The next real write heals the document.
    expect(addBlockedWord("science")).toBe(true);
    expect(readContentFilters()).toEqual({
      blockedWords: ["science"],
      mutedSources: [],
    });
  });
});

test.describe("content filter matching", () => {
  test("blocked words match title and excerpt case-insensitively on whole words", () => {
    expect(addBlockedWord("art")).toBe(true);

    expect(isArticleFiltered({ title: "The local ART fair", excerpt: "" })).toBe(true);
    expect(isArticleFiltered({ title: "A gallery", excerpt: "New art!" })).toBe(true);
    expect(isArticleFiltered({ title: "Art-class today" })).toBe(true);
    expect(isArticleFiltered({ title: "", excerpt: "ART" })).toBe(true);

    expect(isArticleFiltered({ title: "How to write an article" })).toBe(false);
    expect(isArticleFiltered({ title: "Smart ideas" })).toBe(false);
    expect(isArticleFiltered({ title: "Startup life" })).toBe(false);
    expect(isArticleFiltered({ title: "martial arts" })).toBe(false);
    expect(isArticleFiltered({ title: "Gone", excerpt: "article" })).toBe(false);
    expect(isArticleFiltered({})).toBe(false);
  });

  test("blocked phrases match across whitespace and escape regex characters", () => {
    expect(addBlockedWord("climate   change")).toBe(true);
    expect(addBlockedWord("a.b")).toBe(true);

    expect(isArticleFiltered({ title: "Climate Change is here" })).toBe(true);
    expect(isArticleFiltered({ title: "climate   change" })).toBe(true);
    expect(isArticleFiltered({ title: "The climate changed" })).toBe(false);
    // A phrase never bridges the title/excerpt boundary.
    expect(isArticleFiltered({ title: "Climate", excerpt: "change is here" })).toBe(false);

    expect(isArticleFiltered({ title: "Read a.b now" })).toBe(true);
    expect(isArticleFiltered({ title: "axb returns" })).toBe(false);

    // Explicit filters work without persisting first.
    expect(
      isArticleFiltered(
        { title: "Fresh music" },
        { blockedWords: ["MUSIC"], mutedSources: [] },
      ),
    ).toBe(true);
  });

  test("muted sources match normalized source names and ids only for that source", () => {
    expect(muteSource("  The   Hindu ")).toBe(true);

    expect(isArticleFiltered({ title: "Headline", sourceName: "THE HINDU" })).toBe(true);
    expect(isArticleFiltered({ title: "Headline", sourceName: "The Hindu" })).toBe(true);
    expect(
      isArticleFiltered({ title: "Headline", sourceName: "BBC", sourceId: "the hindu" }),
    ).toBe(true);
    expect(
      isArticleFiltered({ title: "Headline", sourceName: "BBC", source: "The Hindu" }),
    ).toBe(true);
    expect(isArticleFiltered({ title: "Headline", sourceName: "Hindu Times" })).toBe(false);
    // Muting a source never filters an article just because its headline names it.
    expect(isArticleFiltered({ title: "The Hindu" })).toBe(false);

    // Blocked words read title/excerpt only, never the source name.
    expect(addBlockedWord("bbc")).toBe(true);
    expect(isArticleFiltered({ title: "Headline", sourceName: "BBC News" })).toBe(false);
    expect(isArticleFiltered({ title: "BBC headline" })).toBe(true);

    expect(
      isArticleFiltered(
        { title: "Anything", sourceName: "The Hindu" },
        { blockedWords: [], mutedSources: [] },
      ),
    ).toBe(false);
  });
});

test.describe("content filter subscriptions", () => {
  test("announces only real persisted changes and tolerates a broken listener", () => {
    let calls = 0;
    const unsubscribe = subscribeContentFilters(() => {
      calls += 1;
    });
    const unsubscribeBroken = subscribeContentFilters(() => {
      throw new Error("listener failed");
    });

    expect(addBlockedWord("art")).toBe(true);
    expect(calls).toBe(1);

    expect(addBlockedWord("art")).toBe(false);
    expect(calls).toBe(1);

    expect(muteSource("BBC")).toBe(true);
    expect(calls).toBe(2);

    expect(removeBlockedWord("art")).toBe(true);
    expect(calls).toBe(3);

    expect(unmuteSource("bbc")).toBe(true);
    expect(calls).toBe(4);

    expect(removeBlockedWord("missing")).toBe(false);
    expect(unmuteSource("missing")).toBe(false);
    expect(calls).toBe(4);

    unsubscribe();
    unsubscribeBroken();
    expect(addBlockedWord("science")).toBe(true);
    expect(calls).toBe(4);

    expect(typeof useContentFilters).toBe("function");
  });
});

test.describe("content filters degrade silently", () => {
  test("blocked storage reads empty, writes no-op and never throws", () => {
    const blocked: ContentFiltersStorage = {
      getItem() {
        throw new Error("storage blocked");
      },
      setItem() {
        throw new Error("storage blocked");
      },
      removeItem() {
        throw new Error("storage blocked");
      },
    };
    installStorage(blocked);

    let notified = 0;
    const unsubscribe = subscribeContentFilters(() => {
      notified += 1;
    });

    expect(() => readContentFilters()).not.toThrow();
    expect(readContentFilters()).toEqual({ blockedWords: [], mutedSources: [] });
    expect(isArticleFiltered({ title: "Art" })).toBe(false);
    expect(addBlockedWord("art")).toBe(false);
    expect(removeBlockedWord("art")).toBe(false);
    expect(muteSource("BBC")).toBe(false);
    expect(unmuteSource("BBC")).toBe(false);
    expect(readContentFilters()).toEqual({ blockedWords: [], mutedSources: [] });
    expect(notified).toBe(0);

    unsubscribe();
  });

  test("read-only storage still reads filters but refuses writes quietly", () => {
    const backing = new MemoryStorage();
    backing.setItem(
      CONTENT_FILTERS_STORAGE_KEY,
      JSON.stringify({ blockedWords: ["art"], mutedSources: [] }),
    );
    const readOnly: ContentFiltersStorage = {
      getItem: (key) => backing.getItem(key),
      setItem() {
        throw new Error("quota exceeded");
      },
      removeItem() {
        throw new Error("quota exceeded");
      },
    };
    installStorage(readOnly);

    let notified = 0;
    const unsubscribe = subscribeContentFilters(() => {
      notified += 1;
    });

    expect(readContentFilters()).toEqual({ blockedWords: ["art"], mutedSources: [] });
    expect(addBlockedWord("science")).toBe(false);
    expect(removeBlockedWord("art")).toBe(false);
    expect(muteSource("BBC")).toBe(false);
    expect(readContentFilters()).toEqual({ blockedWords: ["art"], mutedSources: [] });
    expect(notified).toBe(0);

    unsubscribe();
  });

  test("missing or throwing localStorage accessor degrades without throwing", () => {
    removeStorage();
    expect(readContentFilters()).toEqual({ blockedWords: [], mutedSources: [] });
    expect(addBlockedWord("art")).toBe(false);
    expect(muteSource("BBC")).toBe(false);

    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("security error");
      },
    });
    expect(() => readContentFilters()).not.toThrow();
    expect(readContentFilters()).toEqual({ blockedWords: [], mutedSources: [] });
    expect(addBlockedWord("science")).toBe(false);
    expect(isArticleFiltered({ title: "Art" })).toBe(false);
  });
});

test.describe("content filter boundaries", () => {
  test("stays browser-only, PII-free and wiped by the existing reset prefix", async () => {
    const source = await fs.readFile(
      path.join(process.cwd(), "src", "lib", "contentFilters.ts"),
      "utf8",
    );
    expect(source).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|sendBeacon/);
    expect(source).not.toMatch(/from\s+["'][^"']*preflightDb/);
    expect(source).not.toMatch(/db\.version\s*\(/);
    expect(CONTENT_FILTERS_STORAGE_KEY).toBe("preflight:contentFilters");
    expect(CONTENT_FILTERS_STORAGE_KEY.startsWith("preflight:")).toBe(true);

    const localDataSource = await fs.readFile(
      path.join(process.cwd(), "src", "lib", "localData.ts"),
      "utf8",
    );
    expect(localDataSource).toMatch(/LOCAL_STORAGE_PREFIX\s*=\s*"preflight:"/);
    expect(localDataSource).toMatch(/const clearedKeys = clearLocalStorageKeys\(\)/);
  });
});

import fs from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  TRIAGE_STORAGE_KEY,
  TRIAGE_UNDO_LIMIT,
  clearSkipped,
  getTriageStatus,
  readTriageMap,
  setArticleTriage,
  subscribeTriageChange,
  undoLastTriage,
  useTriageMap,
  type TriageStorage,
} from "../src/lib/triage";

/**
 * v2.1a — Triage state store (pure Node, zero browser fixture).
 *
 * These cases pin the offline persistence contract with an in-memory
 * `localStorage` stub: statuses round-trip under `preflight:triage`, undo is
 * bounded and restores the exact previous state, skipped rows clear without
 * touching "later", subscriptions announce real writes only, and blocked or
 * corrupt storage degrades silently. No UI is mounted by design.
 */

class MemoryStorage implements TriageStorage {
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

function storedState(storage: MemoryStorage): {
  statuses: Record<string, string>;
  undo: Array<{ articleId: string; previous: string | null }>;
} {
  const raw = storage.getItem(TRIAGE_STORAGE_KEY);
  expect(raw, "triage state should be stored under preflight:triage").toBeTruthy();
  return JSON.parse(raw!);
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

test.describe("triage persistence", () => {
  test("stores later/skipped statuses under preflight:triage and clears with null", () => {
    const storage = new MemoryStorage();
    installStorage(storage);

    expect(readTriageMap()).toEqual({});
    expect(getTriageStatus("tech-1")).toBeNull();
    expect(TRIAGE_STORAGE_KEY).toBe("preflight:triage");

    expect(setArticleTriage("tech-1", "later")).toBe(true);
    expect(setArticleTriage("science-2", "skipped")).toBe(true);
    expect(getTriageStatus("tech-1")).toBe("later");
    expect(getTriageStatus("science-2")).toBe("skipped");
    expect(readTriageMap()).toEqual({ "tech-1": "later", "science-2": "skipped" });

    // The persisted document carries only ids, fixed status words and undo.
    expect(storedState(storage).statuses).toEqual({
      "tech-1": "later",
      "science-2": "skipped",
    });
    expect(storage.getItem(TRIAGE_STORAGE_KEY)).not.toMatch(/https?:|@/);

    // Setting the same status is a quiet no-op (no duplicate undo entry).
    const before = storage.getItem(TRIAGE_STORAGE_KEY);
    expect(setArticleTriage("tech-1", "later")).toBe(false);
    expect(storage.getItem(TRIAGE_STORAGE_KEY)).toBe(before);

    // null clears one row, leaving the rest alone.
    expect(setArticleTriage("tech-1", null)).toBe(true);
    expect(getTriageStatus("tech-1")).toBeNull();
    expect(readTriageMap()).toEqual({ "science-2": "skipped" });

    // Once both the map and undo stack are empty, the key itself is retired.
    const fresh = new MemoryStorage();
    installStorage(fresh);
    expect(setArticleTriage("solo", "later")).toBe(true);
    expect(setArticleTriage("solo", null)).toBe(true);
    expect(fresh.getItem(TRIAGE_STORAGE_KEY)).not.toBeNull();
    expect(undoLastTriage()).toBe(true); // restores solo -> later
    expect(getTriageStatus("solo")).toBe("later");
    expect(undoLastTriage()).toBe(true); // restores initial absent state
    expect(getTriageStatus("solo")).toBeNull();
    expect(fresh.getItem(TRIAGE_STORAGE_KEY)).toBeNull();
  });

  test("ignores invalid ids, unknown statuses and legacy plain-map corruption cleanly", () => {
    const storage = new MemoryStorage();
    installStorage(storage);

    for (const id of ["", "   ", "__proto__", "constructor", "prototype"]) {
      expect(setArticleTriage(id, "later")).toBe(false);
      expect(getTriageStatus(id)).toBeNull();
    }
    expect(setArticleTriage("tech-1", "bogus" as never)).toBe(false);
    expect(setArticleTriage("tech-1", undefined as never)).toBe(false);
    expect(readTriageMap()).toEqual({});

    // A corrupt JSON string never throws and reads as empty.
    storage.setItem(TRIAGE_STORAGE_KEY, "{not valid json");
    expect(readTriageMap()).toEqual({});
    expect(getTriageStatus("tech-1")).toBeNull();
    expect(undoLastTriage()).toBe(false);
    expect(clearSkipped()).toBe(0);

    // The next real write heals the document.
    expect(setArticleTriage("tech-1", "later")).toBe(true);
    expect(getTriageStatus("tech-1")).toBe("later");

    // Valid-but-hostile shapes keep only known values and never pollute prototypes.
    storage.setItem(
      TRIAGE_STORAGE_KEY,
      JSON.stringify({
        statuses: {
          good: "later",
          bad: "dismissed",
          "__proto__": "later",
          constructor: "skipped",
        },
        undo: [
          { articleId: "good", previous: "bogus" },
          { articleId: "legacy", previous: null },
          { articleId: "__proto__", previous: "later" },
          "nope",
        ],
      }),
    );
    expect(readTriageMap()).toEqual({ good: "later" });
    expect(({} as Record<string, unknown>).later).toBeUndefined();
    expect(undoLastTriage()).toBe(true);
    expect(getTriageStatus("legacy")).toBeNull();
    expect(readTriageMap()).toEqual({ good: "later" });

    // A plain `{ id: status }` map is still readable if an older copy wrote one.
    storage.setItem(TRIAGE_STORAGE_KEY, JSON.stringify({ "old-1": "skipped" }));
    expect(readTriageMap()).toEqual({ "old-1": "skipped" });
  });
});

test.describe("triage undo stack", () => {
  test("undo restores each previous status in order and stops when empty", () => {
    expect(setArticleTriage("a", "later")).toBe(true);
    expect(setArticleTriage("b", "skipped")).toBe(true);
    expect(setArticleTriage("a", "skipped")).toBe(true);
    expect(setArticleTriage("a", null)).toBe(true);
    expect(readTriageMap()).toEqual({ b: "skipped" });

    expect(undoLastTriage()).toBe(true);
    expect(getTriageStatus("a")).toBe("skipped");
    expect(getTriageStatus("b")).toBe("skipped");
    expect(undoLastTriage()).toBe(true);
    expect(getTriageStatus("a")).toBe("later");
    expect(undoLastTriage()).toBe(true);
    expect(getTriageStatus("a")).toBe("later");
    expect(getTriageStatus("b")).toBeNull();
    expect(undoLastTriage()).toBe(true);
    expect(readTriageMap()).toEqual({});
    expect(undoLastTriage()).toBe(false);
    expect(undoLastTriage()).toBe(false);
  });

  test("the undo stack is bounded and keeps the newest changes", () => {
    for (let index = 0; index < TRIAGE_UNDO_LIMIT + 7; index += 1) {
      const status = index % 2 === 0 ? "later" : "skipped";
      expect(setArticleTriage("loop", status)).toBe(true);
    }

    const storage = globalThis.localStorage as unknown as MemoryStorage;
    expect(storedState(storage).undo).toHaveLength(TRIAGE_UNDO_LIMIT);

    let undone = 0;
    while (undoLastTriage()) undone += 1;
    expect(undone).toBe(TRIAGE_UNDO_LIMIT);
    expect(undoLastTriage()).toBe(false);
  });

  test("clearSkipped drops only skipped stories and each clear can be undone", () => {
    expect(setArticleTriage("keep", "later")).toBe(true);
    expect(setArticleTriage("skip-1", "skipped")).toBe(true);
    expect(setArticleTriage("skip-2", "skipped")).toBe(true);

    expect(clearSkipped()).toBe(2);
    expect(readTriageMap()).toEqual({ keep: "later" });
    expect(clearSkipped()).toBe(0);

    expect(undoLastTriage()).toBe(true);
    expect(getTriageStatus("skip-2")).toBe("skipped");
    expect(undoLastTriage()).toBe(true);
    expect(getTriageStatus("skip-1")).toBe("skipped");
    expect(getTriageStatus("keep")).toBe("later");
  });
});

test.describe("triage subscriptions", () => {
  test("announces only real persisted writes and tolerates a broken listener", () => {
    let calls = 0;
    const unsubscribe = subscribeTriageChange(() => {
      calls += 1;
    });
    const unsubscribeBroken = subscribeTriageChange(() => {
      throw new Error("listener failed");
    });

    expect(setArticleTriage("tech-1", "later")).toBe(true);
    expect(calls).toBe(1);

    // Same-status write is not a change, so no notification fires.
    expect(setArticleTriage("tech-1", "later")).toBe(false);
    expect(calls).toBe(1);

    expect(setArticleTriage("tech-2", "skipped")).toBe(true);
    expect(calls).toBe(2);

    expect(clearSkipped()).toBe(1);
    expect(calls).toBe(3);

    expect(undoLastTriage()).toBe(true);
    expect(calls).toBe(4);

    unsubscribe();
    unsubscribeBroken();
    expect(setArticleTriage("tech-3", "later")).toBe(true);
    expect(calls).toBe(4);

    expect(typeof useTriageMap).toBe("function");
  });
});

test.describe("triage degrades silently", () => {
  test("blocked storage reads empty, writes no-op and never throws", () => {
    const blocked: TriageStorage = {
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
    const unsubscribe = subscribeTriageChange(() => {
      notified += 1;
    });

    expect(() => readTriageMap()).not.toThrow();
    expect(readTriageMap()).toEqual({});
    expect(getTriageStatus("tech-1")).toBeNull();
    expect(setArticleTriage("tech-1", "later")).toBe(false);
    expect(readTriageMap()).toEqual({});
    expect(undoLastTriage()).toBe(false);
    expect(clearSkipped()).toBe(0);
    expect(notified).toBe(0);
    unsubscribe();
  });

  test("missing or throwing localStorage accessor degrades without throwing", () => {
    removeStorage();
    expect(readTriageMap()).toEqual({});
    expect(setArticleTriage("tech-1", "later")).toBe(false);
    expect(undoLastTriage()).toBe(false);

    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("security error");
      },
    });
    expect(() => readTriageMap()).not.toThrow();
    expect(readTriageMap()).toEqual({});
    expect(setArticleTriage("tech-1", "skipped")).toBe(false);
    expect(undoLastTriage()).toBe(false);
  });
});

test.describe("triage boundaries", () => {
  test("stays browser-only, PII-free and wiped by the existing reset prefix", async () => {
    const triageSource = await fs.readFile(
      path.join(process.cwd(), "src", "lib", "triage.ts"),
      "utf8",
    );
    expect(triageSource).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|sendBeacon/);
    expect(triageSource).not.toMatch(/from\s+["'][^"']*preflightDb/);
    expect(triageSource).not.toMatch(/db\.version\s*\(/);
    expect(TRIAGE_STORAGE_KEY.startsWith("preflight:")).toBe(true);

    const localDataSource = await fs.readFile(
      path.join(process.cwd(), "src", "lib", "localData.ts"),
      "utf8",
    );
    expect(localDataSource).toMatch(/LOCAL_STORAGE_PREFIX\s*=\s*"preflight:"/);
    expect(localDataSource).toMatch(/const clearedKeys = clearLocalStorageKeys\(\)/);
  });
});

import fs from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  MAX_GUESSES,
  WORD_ALPHABET,
  WORD_LENGTH,
  answerForSeed,
  buildWordGuesses,
  createWordPuzzle,
  decodeWordGuesses,
  encodeWordGuesses,
  isValidGuess,
  keyboardStates,
  normalizeWord,
  scoreGuess,
  wordDateSeed,
  wordNewSeed,
  wordStatus,
} from "../src/lib/wordPuzzle";
import { WORD_LIST, WORD_LIST_SIZE, WORD_SET } from "../src/lib/wordList";
import {
  expectNoErrors,
  gotoApp,
  readStoreNames,
  watchForErrors,
} from "./support/harness";

/**
 * T10c-a — the Word puzzle engine, proven without a browser.
 *
 * The dictionary and the scoring rules have to be trustworthy before any board
 * is built on them: a guess the app itself would reject is a dead end in the
 * air, and a repeated letter that lights up twice makes the board lie. These
 * assertions run on both the mobile (390x844) and desktop (1280x800) projects,
 * so the shared gate also re-proves the `puzzles` table on both viewports.
 *
 * No UI exists yet — T10c-b renders the board — so this spec is deliberately
 * pure apart from the schema check.
 */

const ROOT = path.resolve(process.cwd());

test.describe("Word puzzle engine", () => {
  test("ships a compact, clean five-letter dictionary with no network path", async () => {
    const source = await fs.readFile(path.join(ROOT, "src/lib/wordList.ts"), "utf8");

    // The whole point is a bundle-sized list: it must stay well under the 20 KB
    // ceiling, or the offline puzzle starts costing more than a story photo.
    expect(source.length).toBeLessThanOrEqual(20 * 1024);
    expect(source.length).toBeGreaterThan(8 * 1024);

    // Data only: nothing here may reach for the network or for storage.
    expect(source).not.toMatch(/\bfetch\s*\(/);
    expect(source).not.toMatch(/https?:\/\//);
    expect(source).not.toMatch(/\bimport\b/);

    // A playable dictionary, not a stub.
    expect(WORD_LIST_SIZE).toBeGreaterThanOrEqual(1500);
    expect(WORD_LIST_SIZE).toBeLessThanOrEqual(2000);
    expect(WORD_LIST).toHaveLength(WORD_LIST_SIZE);

    // Every entry is exactly five lower-case letters, and none repeats.
    for (const word of WORD_LIST) {
      expect(word).toMatch(new RegExp(`^[a-z]{${WORD_LENGTH}}$`));
    }
    expect(new Set(WORD_LIST).size).toBe(WORD_LIST_SIZE);

    // The set the guess validator uses agrees with the list it was built from.
    expect(WORD_SET.size).toBe(WORD_LIST_SIZE);
    for (const word of ["about", "crane", "light", "world", "zebra"]) {
      expect(WORD_SET.has(word)).toBe(true);
    }

    // A known common word scores, a short word and a non-word do not.
    expect(isValidGuess("crane")).toBe(true);
    expect(isValidGuess("CRANE")).toBe(true);
    expect(isValidGuess("cran")).toBe(false);
    expect(isValidGuess("zzzzz")).toBe(false);
    expect(isValidGuess("alpha", new Set(["alpha"]))).toBe(true);

    // The on-screen keyboard is the plain alphabet, so a physical key needs no map.
    expect(WORD_ALPHABET).toHaveLength(26);
    expect(WORD_ALPHABET[0]).toBe("a");
    expect(WORD_ALPHABET[25]).toBe("z");
  });

  test("derives a deterministic answer from the seed", () => {
    const seed = wordDateSeed(new Date("2026-12-01T00:00:00Z"));
    expect(seed).toBe("word-2026-12-01");

    const puzzle = createWordPuzzle(seed);
    expect(puzzle.id).toBe(seed);
    expect(puzzle.seed).toBe(seed);
    expect(puzzle.answer).toHaveLength(WORD_LENGTH);
    expect(WORD_SET.has(puzzle.answer)).toBe(true);

    // Deterministic: a reload (or another device) rebuilds the same word…
    expect(createWordPuzzle(seed)).toEqual(puzzle);
    expect(answerForSeed(seed)).toBe(puzzle.answer);

    // …and the answer is always a word the app would accept as a guess.
    expect(isValidGuess(puzzle.answer)).toBe(true);

    // The daily seed changes with the date, and the unlimited counter is stable.
    expect(wordDateSeed(new Date("2026-11-30T23:59:59Z"))).toBe("word-2026-11-30");
    expect(wordNewSeed(3)).toBe("word-new-3");
    expect(wordNewSeed(0)).toBe("word-new-1");
    expect(wordNewSeed(2.9)).toBe("word-new-2");

    // Different days (and counters) are different puzzles.
    expect(answerForSeed("word-2026-12-01")).toBe("wooly");
    expect(answerForSeed("word-2026-12-02")).toBe("haunt");
    expect(answerForSeed("word-2026-12-01")).not.toBe(answerForSeed("word-new-1"));

    // A themed list is injectable, and an empty one degrades instead of throwing.
    expect(answerForSeed("anything", ["alpha"])).toBe("alpha");
    expect(answerForSeed("anything", [])).toBe("");
  });

  test("scores exact, misplaced and repeated letters honestly", () => {
    // A perfect guess.
    expect(scoreGuess("crane", "crane")).toEqual([
      "correct",
      "correct",
      "correct",
      "correct",
      "correct",
    ]);

    // An anagram: every letter is in the answer, none in its place but the last.
    expect(scoreGuess("crane", "nacre")).toEqual([
      "present",
      "present",
      "present",
      "present",
      "correct",
    ]);

    // A letter the answer does not hold at all.
    expect(scoreGuess("crane", "zzzzz")).toEqual([
      "absent",
      "absent",
      "absent",
      "absent",
      "absent",
    ]);

    // Duplicates: `bobby` has three Bs, `abbey` only two — the third is grey.
    expect(scoreGuess("abbey", "bobby")).toEqual([
      "present",
      "absent",
      "correct",
      "absent",
      "correct",
    ]);

    // Duplicates: `geese` has three Es, `eerie` three as well — one is misplaced.
    expect(scoreGuess("eerie", "geese")).toEqual([
      "absent",
      "correct",
      "present",
      "absent",
      "correct",
    ]);

    // Case never matters, and a whole row is scored oldest-first.
    expect(scoreGuess("CRANE", "NaCrE")).toEqual(scoreGuess("crane", "nacre"));
    const rows = buildWordGuesses(["nacre", "crane"], "crane");
    expect(rows.map((row) => row.word)).toEqual(["nacre", "crane"]);
    expect(rows[1].marks.every((mark) => mark === "correct")).toBe(true);
  });

  test("keeps the keyboard honest and knows when the puzzle is over", () => {
    const rows = buildWordGuesses(["nacre", "crack"], "crane");
    const states = keyboardStates(rows);

    // Exact beats misplaced, and misplaced beats absent, letter by letter:
    // C, R and A are pinned by `crack`, N is only ever misplaced by `nacre`,
    // E is exact in `nacre`, and K is in neither.
    expect(states.c).toBe("correct");
    expect(states.r).toBe("correct");
    expect(states.a).toBe("correct");
    expect(states.n).toBe("present");
    expect(states.e).toBe("correct");
    expect(states.k).toBe("absent");

    // An untouched keyboard has no opinions.
    expect(keyboardStates([])).toEqual({});

    // Status: playing until the answer lands or the sixth guess is spent.
    expect(wordStatus([], "crane")).toBe("playing");
    expect(wordStatus(["nacre"], "crane")).toBe("playing");
    expect(wordStatus(["crane"], "crane")).toBe("won");
    expect(wordStatus(["crane", "crane"], "crane")).toBe("won");
    expect(wordStatus(["nacre", "trace", "crate", "crane"], "crane")).toBe("won");

    const misses = ["nacre", "trace", "crate", "brace", "grace", "crape"];
    expect(misses).toHaveLength(MAX_GUESSES);
    expect(misses).not.toContain("crane");
    expect(wordStatus(misses.slice(0, MAX_GUESSES - 1), "crane")).toBe("playing");
    expect(wordStatus(misses, "crane")).toBe("lost");
    // A different cap is honoured (the UI may offer a shorter practice board).
    expect(wordStatus(misses.slice(0, 4), "crane", 4)).toBe("lost");
  });

  test("round-trips stored guesses and tolerates a hand-edited row", () => {
    expect(encodeWordGuesses(["crane", "slate"])).toBe("crane|slate");
    expect(decodeWordGuesses("crane|slate")).toEqual(["crane", "slate"]);

    // Only real five-letter guesses survive encoding, in order, capped at six.
    const tooMany = ["crane", "SLATE", "toolong", "ab", "trace", "crate", "crape", "grace"];
    expect(encodeWordGuesses(tooMany)).toBe("crane|slate|trace|crate|crape|grace");
    expect(decodeWordGuesses(encodeWordGuesses(tooMany))).toHaveLength(MAX_GUESSES);

    // A blank, missing or hand-edited row degrades to whatever is usable.
    expect(decodeWordGuesses(undefined)).toEqual([]);
    expect(decodeWordGuesses(null)).toEqual([]);
    expect(decodeWordGuesses("")).toEqual([]);
    expect(decodeWordGuesses("CRANE / slate | toolong | ab |")).toEqual(["crane", "slate"]);
    expect(decodeWordGuesses("crane|slate|trace|crate|crape|grace|bland")).toHaveLength(
      MAX_GUESSES
    );

    // The stored row is the guesses only — the answer is rebuilt from the seed,
    // so nothing on the device can spoil tomorrow's board.
    const answer = createWordPuzzle("word-2026-12-01").answer;
    const stored = encodeWordGuesses(["crane"]);
    expect(stored).not.toContain(answer);

    // `normalizeWord` is the typing helper: lower-case, letters only, one guess.
    expect(normalizeWord("CrAnE")).toBe("crane");
    expect(normalizeWord("c r a n e")).toBe("crane");
    expect(normalizeWord("cranezzz")).toBe("crane");
  });

  test("creates the puzzles table without disturbing the existing schema", async ({
    page,
  }) => {
    const errors = watchForErrors(page);
    await gotoApp(page);

    // The database is opened lazily by the first read (the boarding card's
    // preferences), so poll instead of assuming it exists on the first frame.
    await expect
      .poll(async () => readStoreNames(page), { message: "the Dexie schema should exist" })
      .not.toBeNull();

    const stores = await readStoreNames(page);
    expect(stores).not.toBeNull();
    // T10c adds no table of its own: Word shares the `puzzles` row.
    expect(stores).toEqual(
      expect.arrayContaining([
        "preferences",
        "editions",
        "articles",
        "articleContent",
        "highlights",
        "queuedLinks",
        "analyticsQueue",
        "puzzles",
      ])
    );

    expectNoErrors(errors);
  });
});

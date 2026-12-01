/**
 * T10c-a — Word, the calm five-letter puzzle at the back of the magazine.
 *
 * Six guesses, five letters, no timer and no scoreboard: the same timeless game
 * a seat-back magazine used to print. The whole thing has to work in the air, so
 * the dictionary is bundled (`./wordList`) and the answer is derived from a seed
 * rather than stored: the same seed always rebuilds the same word on every
 * device, which is what makes a reload the same puzzle and a test deterministic.
 *
 * Everything here is **pure** — no React, no Dexie, no network — so
 * `e2e/word-puzzle.spec.ts` can prove the scoring, the duplicate-letter rules
 * and the stored round-trip in Node on both viewports, and the board component
 * can stay a thin renderer.
 *
 * Scoring follows the rule every player already knows: an exact match is
 * `correct`; a letter that appears elsewhere is `present` only while the answer
 * still has an unmatched copy of it, so guessing `bobby` against `abbey` cannot
 * light up more Bs than the answer holds.
 */

import { hashSeed } from "./tango";
import { WORD_LIST, WORD_SET } from "./wordList";

/** How a guessed letter fared against the answer. */
export type LetterState = "correct" | "present" | "absent";

/** One scored guess: the word plus one mark per letter. */
export interface WordGuess {
  word: string;
  marks: LetterState[];
}

/** A generated puzzle: the seed is the id, the answer is derived from it. */
export interface WordPuzzle {
  id: string;
  seed: string;
  answer: string;
}

/** `playing` until the answer is found or the sixth guess is spent. */
export type WordPuzzleStatus = "playing" | "won" | "lost";

export const WORD_LENGTH = 5;
export const MAX_GUESSES = 6;

/** The rules, in the traveller's words. */
export const WORD_RULES = [
  "Guess any five-letter word in six tries.",
  "Green means the letter is in the right place.",
  "Amber means the letter is in the word, somewhere else.",
  "Grey means the letter is not in the word at all.",
] as const;

/** The keyboard is a plain alphabet, so a physical keyboard needs no mapping. */
export const WORD_ALPHABET = "abcdefghijklmnopqrstuvwxyz".split("");

/** Lower-case and drop anything that is not a letter; clamp to one guess. */
export function normalizeWord(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z]/g, "").slice(0, WORD_LENGTH);
}

/** A guess counts only if it is exactly five letters and in the dictionary. */
export function isValidGuess(
  raw: string,
  dictionary: ReadonlySet<string> = WORD_SET
): boolean {
  const word = raw.toLowerCase();

  return word.length === WORD_LENGTH && /^[a-z]+$/.test(word) && dictionary.has(word);
}

/**
 * Score one guess against the answer.
 *
 * Two passes on purpose: exact matches are claimed first, then the remaining
 * letters are matched against what the answer has left. A single pass would let
 * a repeated guess letter light up twice off one answer letter.
 */
export function scoreGuess(answer: string, guess: string): LetterState[] {
  const target = answer.toLowerCase();
  const attempt = guess.toLowerCase();
  const marks: LetterState[] = new Array(WORD_LENGTH).fill("absent");
  const remaining = new Map<string, number>();

  for (let index = 0; index < WORD_LENGTH; index += 1) {
    if (attempt[index] === target[index]) {
      marks[index] = "correct";
    } else {
      const letter = target[index] ?? "";
      remaining.set(letter, (remaining.get(letter) ?? 0) + 1);
    }
  }

  for (let index = 0; index < WORD_LENGTH; index += 1) {
    if (marks[index] === "correct") continue;

    const letter = attempt[index] ?? "";
    const left = remaining.get(letter) ?? 0;

    if (left > 0) {
      marks[index] = "present";
      remaining.set(letter, left - 1);
    }
  }

  return marks;
}

/** Score a whole row of accepted guesses, oldest first. */
export function buildWordGuesses(
  guesses: readonly string[],
  answer: string
): WordGuess[] {
  return guesses.map((word) => ({ word, marks: scoreGuess(answer, word) }));
}

const STATE_RANK: Record<LetterState, number> = {
  absent: 1,
  present: 2,
  correct: 3,
};

/**
 * The best state each guessed letter has earned so far, for the on-screen
 * keyboard. `correct` outranks `present`, which outranks `absent`, so a letter
 * that was once misplaced never loses its amber when a later guess misses.
 */
export function keyboardStates(guesses: readonly WordGuess[]): Record<string, LetterState> {
  const states: Record<string, LetterState> = {};

  for (const { word, marks } of guesses) {
    for (let index = 0; index < word.length; index += 1) {
      const letter = word[index];
      const state = marks[index];
      if (!state) continue;

      const previous = states[letter];
      if (!previous || STATE_RANK[state] > STATE_RANK[previous]) states[letter] = state;
    }
  }

  return states;
}

/** Won on the last accepted guess, lost after six misses, otherwise still playing. */
export function wordStatus(
  guesses: readonly string[],
  answer: string,
  maxGuesses: number = MAX_GUESSES
): WordPuzzleStatus {
  const last = guesses[guesses.length - 1];

  if (last && last.toLowerCase() === answer.toLowerCase()) return "won";
  if (guesses.length >= maxGuesses) return "lost";
  return "playing";
}

/** `word-2026-12-01` — the daily puzzle's stable seed. */
export function wordDateSeed(date: Date = new Date()): string {
  return `word-${date.toISOString().slice(0, 10)}`;
}

/** `word-new-3` — the unlimited "New word" counter, reproducible in tests. */
export function wordNewSeed(counter: number): string {
  return `word-new-${Math.max(1, Math.floor(counter))}`;
}

/**
 * The answer for a seed.
 *
 * A plain hash of the seed indexes the dictionary, so the pick is stable across
 * devices and reloads and needs nothing stored. `words` is injectable for tests
 * and for a future themed list; an empty list degrades to an empty answer rather
 * than throwing on the Puzzles screen.
 */
export function answerForSeed(
  seed: string,
  words: readonly string[] = WORD_LIST
): string {
  if (words.length === 0) return "";
  return words[hashSeed(seed) % words.length];
}

/**
 * T10c-a — a Word row is its accepted guesses, not a grid of cells.
 *
 * Only the guesses are stored: the marks are re-derived from the answer (which
 * the seed rebuilds) and the answer itself is never written down, so a stored row
 * cannot spoil the puzzle for the next launch. `|` is the separator because it
 * can never appear inside a guess.
 *
 * The codec lives here rather than in `./puzzles` so that importing the puzzle
 * writer (as the Tango and Queens boards do) never pulls the 13 KB dictionary
 * into the bundle.
 */
export function encodeWordGuesses(guesses: readonly string[]): string {
  return guesses
    .map((guess) => guess.toLowerCase())
    .filter((guess) => guess.length === WORD_LENGTH && /^[a-z]+$/.test(guess))
    .slice(0, MAX_GUESSES)
    .join("|");
}

/** The inverse, tolerant of a short/hand-edited row: only real five-letter runs survive. */
export function decodeWordGuesses(raw: string | null | undefined): string[] {
  const source = typeof raw === "string" ? raw : "";

  return source
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((guess) => guess.length === WORD_LENGTH)
    .slice(0, MAX_GUESSES);
}

/** Build the puzzle a seed describes. */
export function createWordPuzzle(
  seed: string,
  words: readonly string[] = WORD_LIST
): WordPuzzle {
  return { id: seed, seed, answer: answerForSeed(seed, words) };
}

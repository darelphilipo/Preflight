import { expect, test, type Page } from "@playwright/test";
import { ENABLE_PUZZLES } from "../src/lib/features";
import {
  MAX_GUESSES,
  WORD_LENGTH,
  answerForSeed,
  keyboardStates,
  scoreGuess,
} from "../src/lib/wordPuzzle";
import { WORD_LIST } from "../src/lib/wordList";
import { mockCatalog, packAndOpenMagazine, waitForBoardingCard } from "./support/catalogFixture";
import {
  expectNoErrors,
  expectNoHorizontalOverflow,
  gotoApp,
  primaryNav,
  readTable,
  waitForAnalyticsEvent,
  watchForErrors,
} from "./support/harness";

/**
 * T10c-b — the Word board on the back-of-the-magazine Puzzles spread.
 *
 * The dictionary, the scoring rules and the stored-guess codec were proven in
 * `e2e/word-puzzle.spec.ts` (T10c-a). These tests prove the part a traveller
 * actually touches: the spread opens, the on-screen and physical keyboards both
 * fill the row, a word the dictionary does not hold is refused honestly, a real
 * seeded answer can be found, six misses reveal the word gently, and the rows
 * survive a reload (and a New word).
 *
 * "New word" is seeded from its counter, so the spec can compute the exact
 * answer the browser is holding with the same engine.
 *
 * Runs on both the `mobile` (390x844) and `desktop` (1280x800) projects.
 */

test.use({ serviceWorkers: "block" });

// T14-0 — the Puzzles spread is feature-flagged off (`src/lib/features.ts`).
test.skip(!ENABLE_PUZZLES, "Puzzles are feature-flagged off (T14-0).");

const FIRST_ANSWER = answerForSeed("word-new-1");

/** A real dictionary word that is not the answer, with five distinct letters. */
const FIRST_GUESS =
  WORD_LIST.find((word) => word !== FIRST_ANSWER && new Set(word).size === WORD_LENGTH) ??
  "crane";

async function openWord(page: Page): Promise<void> {
  await mockCatalog(page);
  await gotoApp(page);
  await waitForBoardingCard(page);
  await packAndOpenMagazine(page);

  // The spread sits at the back of the edition, below the photo gallery.
  await expect(page.getByTestId("puzzle-section")).toBeVisible();
  await page.getByTestId("open-word").click();
  await expect(page.getByTestId("word-board")).toBeVisible();
}

async function startSeededWord(page: Page): Promise<string> {
  await page.getByTestId("word-new-board").click();
  await expect(page.getByTestId("word-guesses")).toContainText(`0 of ${MAX_GUESSES}`);

  return FIRST_ANSWER;
}

async function submitGuess(page: Page, word: string): Promise<void> {
  await page.keyboard.type(word);
  await page.keyboard.press("Enter");
}

async function reopenWord(page: Page): Promise<void> {
  await page.reload({ waitUntil: "domcontentloaded" });
  await primaryNav(page).getByRole("button", { name: "Edition" }).click();
  await expect(page.getByTestId("puzzle-section")).toBeVisible();
  await page.getByTestId("open-word").click();
  await expect(page.getByTestId("word-board")).toBeVisible();
}

test.describe("Word on the Puzzles spread", () => {
  test("opens from the Edition with a full board and a reachable keyboard", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await openWord(page);

    // Six rows of five, every tile reachable and labelled.
    await expect(page.locator('[data-testid^="word-cell-"]')).toHaveCount(
      MAX_GUESSES * WORD_LENGTH
    );
    await expect(page.getByTestId("word-cell-0-0")).toHaveAttribute("data-state", "empty");
    await expect(page.getByTestId(`word-cell-${MAX_GUESSES - 1}-${WORD_LENGTH - 1}`)).toBeVisible();

    // All 26 letters plus Enter and Backspace, each a real 44px+ target.
    for (const letter of "abcdefghijklmnopqrstuvwxyz") {
      await expect(page.getByTestId(`word-key-${letter}`)).toBeVisible();
    }
    await expect(page.getByTestId("word-key-enter")).toBeVisible();
    await expect(page.getByTestId("word-key-backspace")).toBeVisible();

    for (const id of ["word-key-q", "word-key-m", "word-key-enter", "word-key-backspace"]) {
      const box = await page.getByTestId(id).boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }

    // The puzzle is the calm end of the edition — nothing overflows.
    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("fills a row from the on-screen keyboard, backspaces, and refuses a non-word", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await openWord(page);
    await startSeededWord(page);

    // Tap the first guess one letter at a time, as a thumb would.
    for (let index = 0; index < FIRST_GUESS.length; index += 1) {
      await page.getByTestId(`word-key-${FIRST_GUESS[index]}`).click();
      await expect(page.getByTestId(`word-cell-0-${index}`)).toHaveAttribute(
        "data-letter",
        FIRST_GUESS[index]
      );
    }

    // Backspace takes the last letter back, and it can be typed again.
    await page.getByTestId("word-key-backspace").click();
    await expect(page.getByTestId(`word-cell-0-${WORD_LENGTH - 1}`)).toHaveAttribute(
      "data-letter",
      ""
    );
    await page.getByTestId(`word-key-${FIRST_GUESS[WORD_LENGTH - 1]}`).click();
    await expect(page.getByTestId(`word-cell-0-${WORD_LENGTH - 1}`)).toHaveAttribute(
      "data-letter",
      FIRST_GUESS[WORD_LENGTH - 1]
    );

    // Enter accepts a real word and scores it honestly against the answer.
    await page.getByTestId("word-key-enter").click();
    await expect(page.getByTestId("word-guesses")).toContainText(`1 of ${MAX_GUESSES}`);

    const marks = scoreGuess(FIRST_ANSWER, FIRST_GUESS);
    for (let index = 0; index < WORD_LENGTH; index += 1) {
      await expect(page.getByTestId(`word-cell-0-${index}`)).toHaveAttribute(
        "data-state",
        marks[index]
      );
    }

    // The keyboard keeps the best state each letter has earned.
    const states = keyboardStates([{ word: FIRST_GUESS, marks }]);
    for (const [letter, state] of Object.entries(states)) {
      await expect(page.getByTestId(`word-key-${letter}`)).toHaveAttribute("data-state", state);
    }

    // A word the bundled dictionary does not hold is refused, not scored.
    await page.keyboard.type("zzzzz");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("word-message")).toContainText("Not in this dictionary.");
    await expect(page.getByTestId("word-guesses")).toContainText(`1 of ${MAX_GUESSES}`);
    await expect(page.getByTestId("word-cell-1-0")).toHaveAttribute("data-state", "empty");

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("solves a seeded word, reports it once, and keeps the receipt across a reload", async ({
    page,
  }) => {
    const errors = watchForErrors(page);

    await openWord(page);
    const answer = await startSeededWord(page);

    await submitGuess(page, answer);

    await expect(page.getByTestId("word-solved")).toBeVisible();
    await expect(page.getByTestId("word-solved")).toContainText("Solved in 1 guess");
    await expect(page.getByTestId("word-guesses")).toContainText(`1 of ${MAX_GUESSES}`);

    const completed = await waitForAnalyticsEvent(page, "puzzle_completed");
    expect(completed.props).toMatchObject({ puzzle: "word", guesses: 1, solved: true });

    // The rows and the receipt survive a reload, and the event is not re-sent.
    await reopenWord(page);
    await expect(page.getByTestId("word-solved")).toBeVisible();
    await expect(page.getByTestId("word-cell-0-0")).toHaveAttribute(
      "data-letter",
      answer[0]
    );

    const rows = (await readTable<{ name: string }>(page, "analyticsQueue")) ?? [];
    expect(rows.filter((row) => row.name === "puzzle_completed")).toHaveLength(1);

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("resumes a half-played board and New word retires it", async ({ page }) => {
    const errors = watchForErrors(page);

    await openWord(page);
    await startSeededWord(page);
    await submitGuess(page, FIRST_GUESS);
    await expect(page.getByTestId("word-guesses")).toContainText(`1 of ${MAX_GUESSES}`);

    // The guess is already in Dexie, so a reload resumes the exact rows.
    await expect
      .poll(async () => {
        const rows =
          (await readTable<{ id: string; seed: string; board: string }>(page, "puzzles")) ?? [];
        return rows.find((entry) => entry.id === "word");
      })
      .toMatchObject({ seed: "word-new-1", board: FIRST_GUESS });

    await reopenWord(page);
    await expect(page.getByTestId("word-guesses")).toContainText(`1 of ${MAX_GUESSES}`);
    await expect(page.getByTestId("word-resumed")).toBeVisible();
    for (let index = 0; index < WORD_LENGTH; index += 1) {
      await expect(page.getByTestId(`word-cell-0-${index}`)).toHaveAttribute(
        "data-letter",
        FIRST_GUESS[index]
      );
    }

    // New word clears the board, and the counter resumes from the stored seed
    // (word-new-1 → word-new-2), so a reload can never hand back the old board.
    await page.getByTestId("word-new-board").click();
    await expect(page.getByTestId("word-guesses")).toContainText(`0 of ${MAX_GUESSES}`);
    await expect(page.getByTestId("word-cell-0-0")).toHaveAttribute("data-letter", "");
    await expect(page.getByTestId("word-resumed")).toHaveCount(0);

    await expect
      .poll(async () => {
        const rows = (await readTable<{ id: string; seed: string; board: string }>(
          page,
          "puzzles"
        )) ?? [];
        return rows.find((entry) => entry.id === "word");
      })
      .toMatchObject({ seed: "word-new-2", board: "" });

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });

  test("six misses end the board gently by naming the word", async ({ page }) => {
    const errors = watchForErrors(page);

    await openWord(page);
    const answer = await startSeededWord(page);

    // Six distinct real words, none of them the answer.
    const misses = WORD_LIST.filter((word) => word !== answer).slice(0, MAX_GUESSES);
    expect(misses).toHaveLength(MAX_GUESSES);

    for (let index = 0; index < misses.length; index += 1) {
      await submitGuess(page, misses[index]);
      await expect(page.getByTestId("word-guesses")).toContainText(
        `${index + 1} of ${MAX_GUESSES}`
      );
    }

    await expect(page.getByTestId("word-lost")).toBeVisible();
    // The answer is rendered in caps by CSS, so compare the DOM text case-insensitively.
    await expect(page.getByTestId("word-lost")).toContainText(new RegExp(answer, "i"));
    await expect(page.getByTestId("word-solved")).toHaveCount(0);

    const completed = await waitForAnalyticsEvent(page, "puzzle_completed");
    expect(completed.props).toMatchObject({
      puzzle: "word",
      guesses: MAX_GUESSES,
      solved: false,
    });

    // A spent board refuses further guesses.
    await page.keyboard.type("crane");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("word-guesses")).toContainText(
      `${MAX_GUESSES} of ${MAX_GUESSES}`
    );

    await expectNoHorizontalOverflow(page);
    expectNoErrors(errors);
  });
});

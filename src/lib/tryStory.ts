import type { CatalogSample } from "./flightPacker";

/**
 * Which story the "Try one story" card shows.
 *
 * Every visit gets the teaser this device has gone longest without seeing, and
 * stories already opened are passed over until all of them have been. The pick
 * holds for the whole visit, so the card never changes under a thumb. The ids
 * stay on this device, under a key "Clear everything" removes.
 */
export const TRY_STORY_STORAGE_KEY = "preflight:tryStory";
/** Coming back to a tab left alone this long counts as a new visit. */
export const NEW_VISIT_AFTER_MS = 30 * 60_000;
const MAX_IDS = 200;

export interface TryStoryHistory {
  /** Story ids, the most recently shown last. */
  shown: string[];
  opened: string[];
}

function idsOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((id): id is string => typeof id === "string").slice(-MAX_IDS)
    : [];
}

export function readTryStoryHistory(): TryStoryHistory {
  try {
    const raw = JSON.parse(localStorage.getItem(TRY_STORY_STORAGE_KEY) ?? "{}");
    return { shown: idsOf(raw?.shown), opened: idsOf(raw?.opened) };
  } catch {
    return { shown: [], opened: [] };
  }
}

function remember(list: keyof TryStoryHistory, id: string): void {
  const history = readTryStoryHistory();
  if (history[list].at(-1) === id) return;
  history[list] = [...history[list].filter((entry) => entry !== id), id].slice(-MAX_IDS);
  try {
    localStorage.setItem(TRY_STORY_STORAGE_KEY, JSON.stringify(history));
  } catch {
    // Blocked storage: the card simply starts from the top again next time.
  }
}

/** `candidates` come best first; that order decides between unseen stories. */
export function chooseTryStory(
  candidates: readonly CatalogSample[],
  { shown, opened }: TryStoryHistory
): CatalogSample | null {
  const unopened = candidates.filter((sample) => !opened.includes(sample.id));
  const pool = unopened.length > 0 ? unopened : candidates;
  let choice: CatalogSample | null = null;
  for (const sample of pool) {
    if (!choice || shown.lastIndexOf(sample.id) < shown.lastIndexOf(choice.id)) choice = sample;
  }
  return choice;
}

// One visit is one page load, so these survive a switch between tabs of the app.
let visitHistory: TryStoryHistory | null = null;
let held: { choices: string; id: string } | null = null;

export function startNewVisit(): void {
  visitHistory = null;
  held = null;
}

/**
 * The story for this visit. `choices` names the topics and region: changing them
 * picks again, while a refreshed catalog keeps the story if it still has it.
 */
export function tryStoryFor(
  choices: string,
  candidates: readonly CatalogSample[]
): CatalogSample | null {
  const kept =
    held?.choices === choices ? candidates.find((sample) => sample.id === held?.id) : undefined;
  if (kept) return kept;

  visitHistory ??= readTryStoryHistory();
  const choice = chooseTryStory(candidates, visitHistory);
  held = choice && { choices, id: choice.id };
  return choice;
}

export const markTryStoryShown = (id: string): void => remember("shown", id);
export const markStoryOpened = (id: string): void => remember("opened", id);

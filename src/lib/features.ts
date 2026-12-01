/**
 * T14-0 — build-time feature flags.
 *
 * These are plain constants (never preferences, never storage) so Rollup can
 * prove the value at build time: a `false` flag lets the guarded UI — and every
 * module only it imports — fall out of the production bundle entirely, while the
 * code stays in the repository for a future revisit.
 *
 * `ENABLE_PUZZLES` is off on purpose: Preflight's core promise is a calm offline
 * *reading* companion, and the back-of-the-magazine puzzles are being parked for
 * a possible v2. The Tango / Queens / Word engines, their Dexie table and their
 * pure spec coverage all stay intact — flip this to `true` and the spread (plus
 * its `puzzle-section`, `open-puzzle`, `open-queens` and `open-word` controls)
 * returns exactly as it was, with the UI specs in `e2e/` re-enabled by the same
 * flag.
 */
export const ENABLE_PUZZLES = false;

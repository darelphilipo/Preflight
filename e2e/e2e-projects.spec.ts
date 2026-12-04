import fs from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import config from "../playwright.config";

/**
 * E2E project routing (pure Node).
 *
 * The full gate is expensive, so viewport-independent logic specs run exactly
 * once in the `unit` project instead of twice under `mobile` + `desktop`. That
 * split is only safe while the `unit` list stays honest: a spec that touches
 * `page` (and therefore a viewport, Chromium or IndexedDB) must never be
 * parked there, or its phone/laptop coverage silently disappears.
 *
 * These cases pin the contract in `playwright.config.ts` so a later edit cannot
 * quietly re-duplicate the suite, drop a browser project, or drag a browser
 * spec into `unit`.
 */

const REPO_ROOT = path.resolve(process.cwd());
const CONFIG_PATH = path.join(REPO_ROOT, "playwright.config.ts");

/** Files that DO use the `page` fixture — the issue calls these out by name. */
const MIXED_SPEC_FILES = [
  "reading-speed.spec.ts",
  "wind-down-audio.spec.ts",
  "queens.spec.ts",
  "tango.spec.ts",
  "word-puzzle.spec.ts",
];

/** Patterns that prove a spec reaches for a browser fixture. */
const PAGE_FIXTURE_PATTERNS = [
  /\(\{\s*page\b/, // a test body that destructures the page fixture
  /\bpage\.(?:goto|getBy|locator|keyboard|evaluate|reload|waitFor)/,
];

function projectNamed(name: string) {
  const project = config.projects?.find((entry) => entry.name === name);
  expect(project, `playwright.config.ts must declare a "${name}" project`).toBeTruthy();
  return project!;
}

function asList(value: string | RegExp | Array<string | RegExp> | undefined): string[] {
  if (!value) return [];
  return (Array.isArray(value) ? value : [value]).map(String);
}

test("the unit project owns the pure-Node specs and both viewports skip them", () => {
  const unitMatch = asList(projectNamed("unit").testMatch);
  expect(unitMatch.length).toBeGreaterThan(0);

  for (const glob of unitMatch) {
    expect(glob).toMatch(/\.spec\.ts$/);
  }

  const expectedIgnore = [...unitMatch].sort();

  for (const viewport of ["mobile", "desktop"]) {
    const project = projectNamed(viewport);
    expect(asList(project.testIgnore).sort(), `${viewport} must skip every unit spec`).toEqual(
      expectedIgnore,
    );
  }
});

test("every unit spec is genuinely viewport-free", async () => {
  const unitGlobs = asList(projectNamed("unit").testMatch);
  expect(unitGlobs.length).toBeGreaterThan(0);

  for (const glob of unitGlobs) {
    const file = glob.replace(/^\*\*\//, "");
    const source = await fs.readFile(path.join(REPO_ROOT, "e2e", file), "utf8");

    for (const pattern of PAGE_FIXTURE_PATTERNS) {
      expect(source, `${file} uses a browser fixture but is parked in "unit"`).not.toMatch(pattern);
    }
  }
});

test("specs that drive a page stay in the dual-viewport projects", async () => {
  const unitGlobs = asList(projectNamed("unit").testMatch).join(" ");

  for (const file of MIXED_SPEC_FILES) {
    expect(unitGlobs, `${file} needs both viewports`).not.toContain(file);

    const source = await fs.readFile(path.join(REPO_ROOT, "e2e", file), "utf8");
    expect(source, `${file} was expected to use the page fixture`).toMatch(PAGE_FIXTURE_PATTERNS[0]);
  }
});

test("CI gets four workers while local runs keep the default", async () => {
  const source = await fs.readFile(CONFIG_PATH, "utf8");

  expect(source).toMatch(/workers:\s*process\.env\.CI\s*\?\s*4\s*:\s*undefined/);
  expect(source).not.toMatch(/workers:\s*process\.env\.CI\s*\?\s*2\b/);
});

import fs from "node:fs/promises";
import path from "node:path";

/**
 * E2E catalog fixture.
 *
 * `public/data/` is generated (and gitignored) by `npm run sync:feeds`, which CI
 * only runs in the Pages deploy job. Without a catalog the app's boarding card
 * would request `./data/index.json`, get a 404, and trip the "zero console
 * errors" regression gate for a reason that has nothing to do with the code.
 *
 * This writes an empty-but-valid catalog when none exists, so `vite preview`
 * serves a real 200 during E2E runs. Feature specs still mock their own fixtures
 * via `page.route(...)`; an existing catalog (local `sync:feeds` output) is left
 * untouched.
 */

const DATA_DIR = path.join(process.cwd(), "public", "data");
const INDEX_FILE = path.join(DATA_DIR, "index.json");
const GALLERY_FILE = path.join(DATA_DIR, "gallery.json");

const EMPTY_CATALOG = {
  version: 2,
  generatedAt: new Date(0).toISOString(),
  totalArticles: 0,
  totalImagesBytes: 0,
  topics: [],
};

/**
 * T9a: an empty-but-valid gallery, so a build that ships no photos is a calm
 * "no gallery" state instead of a 404 in the console. Gallery specs mock their
 * own payload with `page.route`.
 */
const EMPTY_GALLERY = {
  version: 1,
  generatedAt: new Date(0).toISOString(),
  source: "Wikimedia Commons",
  entries: [],
};

async function exists(file) {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

if (await exists(INDEX_FILE)) {
  console.log("[e2e-catalog] existing public/data/index.json kept");
} else {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(INDEX_FILE, JSON.stringify(EMPTY_CATALOG, null, 2), "utf-8");
  console.log("[e2e-catalog] wrote empty public/data/index.json");
}

if (await exists(GALLERY_FILE)) {
  console.log("[e2e-catalog] existing public/data/gallery.json kept");
} else {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(GALLERY_FILE, JSON.stringify(EMPTY_GALLERY, null, 2), "utf-8");
  console.log("[e2e-catalog] wrote empty public/data/gallery.json");
}

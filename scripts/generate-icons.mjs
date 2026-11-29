/**
 * Generates the Preflight PWA icon set from a single vector source.
 * Run with `npm run icons` after changing the mark.
 */
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const ROOT = process.cwd();
const PUBLIC_DIR = path.join(ROOT, "public");
const ICON_DIR = path.join(PUBLIC_DIR, "icons");

const INK = "#101418";
const GOLD = "#f5c86b";
const GOLD_DEEP = "#dca94b";

/**
 * A paper plane lifting off. `pad` is expressed in the 64-unit design grid so the
 * maskable variant can keep its glyph inside Android's 80% safe zone.
 */
function markSvg(size, { pad = 0, rounded = true } = {}) {
  const scale = (64 - pad * 2) / 64;
  const radius = rounded ? 14 : 0;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="${radius}" fill="${INK}"/>
  <g transform="translate(${pad} ${pad}) scale(${scale})">
    <path d="M52 12 12 31.5l15.2 5.6L33 52 52 12Z" fill="${GOLD}"/>
    <path d="M52 12 27.2 37.1 33 52 52 12Z" fill="${GOLD_DEEP}"/>
  </g>
</svg>`;
}

async function renderPng(svg, size, filename) {
  await sharp(Buffer.from(svg))
    .resize(size, size)
    .png({ compressionLevel: 9 })
    .toFile(path.join(ICON_DIR, filename));
  console.log(`  icons/${filename}`);
}

async function main() {
  await fs.mkdir(ICON_DIR, { recursive: true });

  await fs.writeFile(
    path.join(PUBLIC_DIR, "favicon.svg"),
    markSvg(64, { rounded: true }) + "\n",
    "utf-8"
  );
  console.log("  favicon.svg");

  await renderPng(markSvg(192), 192, "icon-192.png");
  await renderPng(markSvg(512), 512, "icon-512.png");
  await renderPng(markSvg(512, { pad: 10, rounded: false }), 512, "icon-maskable-512.png");

  // iOS masks the touch icon itself, so ship it square and full-bleed.
  await sharp(Buffer.from(markSvg(180, { rounded: false })))
    .resize(180, 180)
    .png({ compressionLevel: 9 })
    .toFile(path.join(PUBLIC_DIR, "apple-touch-icon.png"));
  console.log("  apple-touch-icon.png");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

import sharp from "sharp";

/** The home page shows a teaser's photo about this large, so smaller ones blur. */
const MIN_WIDTH = 600;
const MIN_HEIGHT = 330;
/** Charts, maps, screenshots and tweets sit on one flat colour; photos do not. */
const MAX_FLAT_SHARE = 0.38;
/** A row of printed text flips between light and dark dozens of times. */
const TEXT_WIDTH = 600;
const TEXT_FLIPS = 40;
const TEXT_STEP = 40;
const MAX_TEXT_ROWS = 0.15;
const SAMPLE = 48;

/**
 * Some sites show a blurred copy, at full size, until the real photo loads.
 * Real photos step by 27 or more somewhere; blurred copies stay below 14, and so
 * do very dark, soft stills, which make a poor cover anyway.
 */
const MIN_EDGE = 20;
const EDGE_SHARE = 0.998;

/** Whether a photo has no sharp edge anywhere, so it is only a blurred preview. */
export async function isBlurredPhoto(file) {
  const { data, info } = await sharp(file)
    .flatten({ background: "#fff" })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const steps = new Uint32Array(256);
  let total = 0;
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 1; x < info.width; x += 1) {
      const at = (y * info.width + x) * info.channels;
      steps[Math.abs(data[at] - data[at - info.channels])] += 1;
      total += 1;
    }
  }
  let below = 0;
  for (let step = 0; step < MIN_EDGE; step += 1) below += steps[step];
  return total > 0 && below / total > EDGE_SHARE;
}

/** The share of the picture's rows that look like lines of printed text. */
async function textRowShare(file) {
  const { data, info } = await sharp(file)
    .flatten({ background: "#fff" })
    .greyscale()
    .resize(TEXT_WIDTH)
    .raw()
    .toBuffer({ resolveWithObject: true });
  let rows = 0;
  for (let y = 0; y < info.height; y += 1) {
    const at = (x) => data[(y * info.width + x) * info.channels];
    let flips = 0;
    let direction = 0;
    for (let x = 1; x < info.width; x += 1) {
      const step = at(x) - at(x - 1);
      if (Math.abs(step) <= TEXT_STEP) continue;
      if (Math.sign(step) !== direction) flips += 1;
      direction = Math.sign(step);
    }
    if (flips > TEXT_FLIPS) rows += 1;
  }
  return rows / info.height;
}

/**
 * Whether a saved photo is good enough to fill the top of the home page: sharp,
 * wider than tall, and a picture rather than a chart or a screenshot of text.
 */
export async function isCoverPhoto(file) {
  try {
    const { width = 0, height = 0 } = await sharp(file).metadata();
    if (width < MIN_WIDTH || height < MIN_HEIGHT || width / height < 1.15) return false;
    if (await isBlurredPhoto(file)) return false;

    const { data } = await sharp(file)
      .flatten({ background: "#fff" })
      .toColourspace("srgb")
      .removeAlpha()
      .resize(SAMPLE, SAMPLE, { fit: "fill", kernel: "nearest" })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const counts = new Map();
    let light = 0;
    for (let i = 0; i < data.length; i += 3) {
      const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (Math.min(r, g, b) > 228) light += 1;
    }
    const pixels = SAMPLE * SAMPLE;
    if (Math.max(...counts.values()) / pixels > MAX_FLAT_SHARE) return false;
    if (light / pixels > MAX_FLAT_SHARE) return false;
    return (await textRowShare(file)) <= MAX_TEXT_ROWS;
  } catch {
    return false;
  }
}

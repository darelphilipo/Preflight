import { expect, test } from "@playwright/test";
import sharp from "sharp";
import { isCalmStory } from "../scripts/calm-cover.mjs";
import { isBlurredPhoto, isCoverPhoto } from "../scripts/cover-photo.mjs";

/** Varied colour with a few crisp shapes, like a photo. */
const photo = (width: number, height: number) => {
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = (y * width + x) * 3;
      pixels[at] = (x / width) * 220;
      pixels[at + 1] = (y / height) * 200;
      pixels[at + 2] = 90 + 60 * Math.sin(x / 60);
      if (x % 210 < 40) pixels[at] = pixels[at + 1] = 20;
    }
  }
  return sharp(pixels, { raw: { width, height, channels: 3 } }).webp().toBuffer();
};

const drawing = (body: string) =>
  sharp(
    Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="840" height="480">${body}</svg>`)
  )
    .webp()
    .toBuffer();

test("a wide, sharp photo can fill the home page's cover", async () => {
  expect(await isCoverPhoto(await photo(840, 480))).toBe(true);
});

test("a small or upright photo cannot", async () => {
  expect(await isCoverPhoto(await photo(480, 270))).toBe(false);
  expect(await isCoverPhoto(await photo(640, 800))).toBe(false);
});

test("a chart on a plain background cannot", async () => {
  const chart = `<rect width="840" height="480" fill="#fff"/><path d="M40 400L300 200L800 90" stroke="#d33" stroke-width="6" fill="none"/>`;
  expect(await isCoverPhoto(await drawing(chart))).toBe(false);
});

test("a picture full of printed text cannot", async () => {
  const bands = Array.from(
    { length: 24 },
    (_, y) => `<rect y="${y * 20}" width="840" height="20" fill="hsl(${y * 15} 60% 75%)"/>`
  );
  const strokes = Array.from(
    { length: 12 },
    (_, y) =>
      `<path d="M0 ${y * 40 + 20}H840" stroke="#111" stroke-width="16" stroke-dasharray="7 7"/>`
  );
  const posts = `<path d="M100 0h40v480h-40zM400 0h40v480h-40zM700 0h40v480h-40z" fill="#234"/>`;
  expect(await isCoverPhoto(await drawing([...bands, posts].join("")))).toBe(true);
  expect(await isCoverPhoto(await drawing([...bands, posts, ...strokes].join("")))).toBe(false);
});

test("a file that is not a picture cannot", async () => {
  expect(await isCoverPhoto(Buffer.from("not a picture"))).toBe(false);
  expect(await isCoverPhoto("/no/such/file.webp")).toBe(false);
});

test("a blurred preview cannot, even at full size", async () => {
  const shapes = `<rect width="840" height="480" fill="#68a"/><circle cx="300" cy="220" r="140" fill="#e94"/><path d="M500 60h260v330H500z" fill="#263"/>`;
  const sharpPhoto = await drawing(shapes);
  expect(await isBlurredPhoto(sharpPhoto)).toBe(false);
  expect(await isBlurredPhoto(await sharp(sharpPhoto).blur(14).webp().toBuffer())).toBe(true);
  expect(await isCoverPhoto(await sharp(sharpPhoto).blur(14).webp().toBuffer())).toBe(false);
});

test("news and grim stories stay off the top of the home page", () => {
  expect(isCalmStory({ topicId: "world", title: "A new park opens" })).toBe(false);
  for (const title of ["2015 Garland tornado", "Three killed in crash", "The war at sea"]) {
    expect(isCalmStory({ topicId: "light", title }), title).toBe(false);
  }
  expect(isCalmStory({ topicId: "life", title: "A walk", excerpt: "After the funeral" })).toBe(false);
  for (const title of ["Star Wars turns 50", "Why cats purr", "A warm soup", "How to meet a deadline"]) {
    expect(isCalmStory({ topicId: "light", title }), title).toBe(true);
  }
});

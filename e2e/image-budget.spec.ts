import { Readability } from "@mozilla/readability";
import fs from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { JSDOM } from "jsdom";
import sharp from "sharp";
import {
  describeImagePipeline,
  IMAGE_MAX_WIDTH_PX,
  IMAGE_WEBP_OPTIONS,
  LEGACY_IMAGE_PIPELINE,
} from "../scripts/image-budget.mjs";
import {
  MIN_IMAGE_WIDTH_PX,
  WP_IMAGE_TARGET_WIDTH_PX,
  bestImageUrlFromSrcset,
  isAcceptableImageContentType,
  isImageWideEnough,
  pageImageUrlFromDocument,
  promoteImageSources,
  resolveImageSource,
  withWpImageWidth,
} from "../scripts/image-source.mjs";
import { shouldDropImageOnlyStory } from "../scripts/comic-feeds.mjs";

/**
 * Issue fix — sharp, honest catalog photos.
 *
 * The catalog used to encode 640px / quality-62 WebP and read `img.src` before
 * any lazy/responsive alternative, so a news site's ~150px placeholder arrived
 * stretched across the reader. This spec proves, without a deploy:
 *
 *  1. the builder really uses the 840px / quality-74 pipeline and cannot be
 *     widened by feed config;
 *  2. `data-src` / the widest real `srcset` entry beats a tiny placeholder
 *     `src` (before Readability and inside `localizeImages`);
 *  3. pictures narrower than 280px are rejected by the stretch guard.
 *
 * `public/data/` is generated in CI, so nothing here touches the network or the
 * real catalog — every fixture is synthesized locally.
 */

const ROOT = path.resolve(process.cwd());

type Pipeline = {
  resize: { width: number; withoutEnlargement: boolean };
  webp: { quality: number } & Record<string, unknown>;
};

/** A noisy 1600x1000 photo stand-in: noise compresses like real photography. */
async function encodeFixture(pipeline: Pipeline) {
  const source = sharp({
    create: {
      width: 1600,
      height: 1000,
      channels: 3,
      background: { r: 128, g: 128, b: 128 },
      noise: { type: "gaussian", mean: 128, sigma: 32 },
    },
  });

  return source.resize(pipeline.resize).webp(pipeline.webp).toBuffer({ resolveWithObject: true });
}

/** Parse one `<figure>` fragment and hand back its `<img>` element. */
function imageFrom(html: string) {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, {
    url: "https://news.example.com/story",
  });
  return dom.window.document.querySelector("img") as HTMLImageElement;
}

test.describe("offline image budget", () => {
  test("the feed builder uses the 840px / quality 74 clarity pipeline", async () => {
    const pipeline = describeImagePipeline();

    expect(IMAGE_MAX_WIDTH_PX).toBe(840);
    expect(IMAGE_WEBP_OPTIONS).toEqual({ quality: 74, effort: 6, smartSubsample: true });
    expect(pipeline.resize).toEqual({ width: 840, withoutEnlargement: true });
    expect(pipeline.webp).toEqual({ quality: 74, effort: 6, smartSubsample: true });

    // A feed config may ask for smaller images, never wider ones.
    expect(describeImagePipeline(480).resize.width).toBe(480);
    expect(describeImagePipeline(1600).resize.width).toBe(840);
    expect(describeImagePipeline(Number.NaN).resize.width).toBe(840);

    // `feeds.json` asks for the same width, so the deploy really packs 840px.
    const config = JSON.parse(await fs.readFile(path.join(ROOT, "feeds.json"), "utf8"));
    expect(config.maxImageWidthPx).toBe(840);

    const builder = await fs.readFile(path.join(ROOT, "scripts/build-feeds.mjs"), "utf8");
    expect(builder).toContain("describeImagePipeline");
    expect(builder).toContain("promoteImageSources");
    // The old inline pipeline must be gone, or the shared helper is bypassed.
    expect(builder).not.toMatch(/\.webp\(\{\s*quality:\s*75/);
    expect(builder).not.toMatch(/resize\(\{\s*width:\s*maxWidthPx/);
  });

  test("the clarity pipeline keeps more detail than the retired 640px encode", async () => {
    const retired = await encodeFixture(LEGACY_IMAGE_PIPELINE);
    const clarity = await encodeFixture(describeImagePipeline());

    // Width is capped before encoding, not after.
    expect(retired.info.width).toBe(640);
    expect(clarity.info.width).toBe(840);

    // 1.72x the pixels and a sharper encoder: more detail, not a rounding
    // difference. The payload still stays far from a whole-flight ceiling.
    expect(clarity.data.byteLength).toBeGreaterThan(retired.data.byteLength);
    expect(clarity.data.byteLength).toBeLessThan(1_500_000);
  });
});

test.describe("high-resolution image promotion", () => {
  test("a lazy `data-src` beats a tiny placeholder `src`", async () => {
    const img = imageFrom(`
      <figure>
        <img
          src="https://cdn.example.com/photos/150x200/airport.jpg"
          data-src="https://cdn.example.com/photos/1200/airport.jpg"
          alt=""
        />
      </figure>
    `);

    expect(resolveImageSource(img)).toBe("https://cdn.example.com/photos/1200/airport.jpg");
  });

  test("the widest real `srcset` entry beats a 1x1 data-URI placeholder", async () => {
    const img = imageFrom(`
      <figure>
        <img
          src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"
          srcset="
            https://cdn.example.com/photos/320/runway.jpg 320w,
            https://cdn.example.com/photos/800/runway.jpg 800w,
            https://cdn.example.com/photos/2400/runway.jpg 2400w
          "
          sizes="100vw"
          alt=""
        />
      </figure>
    `);

    // 800w is the largest descriptor at or under the 1600w promotion ceiling,
    // so the 2400w original is never downloaded just to be resized again.
    expect(bestImageUrlFromSrcset(img.getAttribute("srcset") ?? "")).toBe(
      "https://cdn.example.com/photos/800/runway.jpg"
    );
    expect(resolveImageSource(img)).toBe("https://cdn.example.com/photos/800/runway.jpg");
  });

  test("`<picture><source>` wins when the `<img>` only carries a placeholder", async () => {
    const img = imageFrom(`
      <picture>
        <source data-srcset="https://cdn.example.com/photos/1000/terminal.webp 1000w" />
        <img src="https://cdn.example.com/blank.gif" alt="" />
      </picture>
    `);

    expect(resolveImageSource(img)).toBe("https://cdn.example.com/photos/1000/terminal.webp");
  });

  test("Deutsche Welle's unfilled photo size is filled in", async () => {
    const wanted = "https://static.dw.com/image/80293495_605.jpg";
    for (const slot of ["${formatId}", "$%7BformatId%7D"]) {
      const address = `https://static.dw.com/image/80293495_${slot}.jpg`;
      expect(resolveImageSource(imageFrom(`<img src="${address}" alt="" />`))).toBe(wanted);
      expect(
        resolveImageSource(imageFrom(`<img src="data:image/gif;base64,R0" data-url="${address}" alt="" />`))
      ).toBe(wanted);
    }
    // Another site's unfilled slot is never requested; a real copy still wins.
    expect(resolveImageSource(imageFrom('<img src="https://a.example/${size}.jpg" alt="" />'))).toBe("");
    expect(
      resolveImageSource(
        imageFrom('<img data-src="https://a.example/${size}.jpg" src="https://a.example/b.jpg" alt="" />')
      )
    ).toBe("https://a.example/b.jpg");
  });

  test("commas inside an address do not split it (Substack, IndieWire)", async () => {
    const base = "https://substackcdn.com/image/fetch/$s_!a!,w_";
    const tail = ",c_limit,f_webp,q_auto:good,fl_progressive:steep/https%3A%2F%2Fcdn.example%2Fa.png";
    expect(bestImageUrlFromSrcset(`${base}424${tail} 424w, ${base}1456${tail} 1456w`)).toBe(
      `${base}1456${tail}`
    );
    const resized = "https://cdn.example.com/a.jpg?resize=";
    expect(bestImageUrlFromSrcset(`${resized}300,200 300w, ${resized}1024,683 1024w`)).toBe(
      `${resized}1024,683`
    );
    // Written without spaces, entries still end after their size.
    expect(bestImageUrlFromSrcset("https://a.example/1.jpg 400w,https://a.example/2.jpg 900w")).toBe(
      "https://a.example/2.jpg"
    );
  });

  test("a real `src` is never downgraded to a smaller srcset entry", async () => {
    const img = imageFrom(`
      <img
        src="https://cdn.example.com/photos/1600/cabin.jpg"
        srcset="https://cdn.example.com/photos/400/cabin.jpg 400w"
        alt=""
      />
    `);

    expect(resolveImageSource(img)).toBe("https://cdn.example.com/photos/1600/cabin.jpg");
  });

  test("a large srcset overrides an unsized but real-looking `src`", async () => {
    const img = imageFrom(`
      <img
        src="https://www.thehindu.com/story/alternates/FREE_320/airport.jpg"
        srcset="
          https://www.thehindu.com/story/alternates/FREE_320/airport.jpg 320w,
          https://www.thehindu.com/story/alternates/FREE_1200/airport.jpg 1200w
        "
        alt=""
      />
    `);

    expect(resolveImageSource(img)).toBe(
      "https://www.thehindu.com/story/alternates/FREE_1200/airport.jpg"
    );
  });

  test("promotion rewrites `src` before Readability and drops lazy attributes", async () => {
    const dom = new JSDOM(
      `<!doctype html><html><body><article>
        <img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"
             data-src="https://cdn.example.com/photos/1200/gate.jpg" />
      </article></body></html>`,
      { url: "https://news.example.com/story" }
    );

    expect(promoteImageSources(dom.window.document)).toBe(1);
    const img = dom.window.document.querySelector("img") as HTMLImageElement;
    expect(img.getAttribute("src")).toBe("https://cdn.example.com/photos/1200/gate.jpg");
    expect(img.getAttribute("data-src")).toBeNull();
  });

  test("a lazy photo's blurred copy cannot come back during extraction", () => {
    const photo = "https://cdn.example.com/gloves.jpg?width=1200";
    const words = "<p>" + "A long enough paragraph about gloves, with commas, and more. ".repeat(12) + "</p>";
    const dom = new JSDOM(
      `<article>${words}<p><img class="lazy" src="${photo}" data-blursrc="${photo}&blur=70&q=20" data-src="${photo}" alt="Gloves, old.jpg"></p>${words}</article>`,
      { url: "https://example.com/story" }
    );
    promoteImageSources(dom.window.document);
    const html = new Readability(dom.window.document).parse()!.content!;
    expect(html).toContain(photo);
    expect(html).not.toContain("blur=");
    expect(html).toContain("Gloves, old.jpg");
  });
});

test.describe("stretch guard", () => {
  test("thumbnails under 280px are rejected, real photos are kept", async () => {
    expect(MIN_IMAGE_WIDTH_PX).toBe(280);
    expect(isImageWideEnough(279)).toBe(false);
    expect(isImageWideEnough(200)).toBe(false);
    expect(isImageWideEnough(281)).toBe(true);
    expect(isImageWideEnough(960)).toBe(true);
    // Comics/visuals and the gallery opt out of the floor.
    expect(isImageWideEnough(200, 0)).toBe(true);
    expect(isImageWideEnough(0, 0)).toBe(false);

    const tiny = await sharp({
      create: { width: 180, height: 120, channels: 3, background: { r: 90, g: 90, b: 90 } },
    })
      .png()
      .toBuffer();
    const thumb = await sharp(tiny).metadata();
    expect(isImageWideEnough(thumb.width)).toBe(false);

    const builder = await fs.readFile(path.join(ROOT, "scripts/build-feeds.mjs"), "utf8");
    expect(builder).toContain("await sharp(rawBuf, { limitInputPixels: false })");
    expect(builder).toContain("isImageWideEnough(meta.width");
  });
});

/**
 * Issue fix — NASA's Image of the Day had no thumbnail in Discover.
 *
 * Two causes: the full-resolution upload timed out, and an image-only story was
 * still published when its photo failed (its caption is long enough to pass the
 * word floor). The builder now asks WordPress for a 1600px copy, gives pictures
 * a 25s leash, opens huge originals with `limitInputPixels: false`, and drops
 * any image-only item that ends up with no packed picture.
 */
test.describe("image-only story pictures", () => {
  test("asks a WordPress upload for one web-sized copy", () => {
    const raw = "https://www.nasa.gov/wp-content/uploads/2026/01/jwst.png";

    expect(WP_IMAGE_TARGET_WIDTH_PX).toBe(1600);
    expect(withWpImageWidth(raw)).toBe(`${raw}?w=1600`);
    // Never added twice, even when the publisher already chose a size.
    const sized = "https://www.nasa.gov/wp-content/uploads/2026/01/jwst.png?w=2400";
    expect(withWpImageWidth(sized)).toBe(sized);
    // An existing query string is preserved.
    expect(withWpImageWidth("https://www.nasa.gov/wp-content/uploads/a.jpg?quality=82")).toBe(
      "https://www.nasa.gov/wp-content/uploads/a.jpg?quality=82&w=1600"
    );
    // Every other host is left exactly as the feed declared it.
    expect(withWpImageWidth("https://cdn.example.com/photos/airport.jpg")).toBe(
      "https://cdn.example.com/photos/airport.jpg"
    );
    expect(withWpImageWidth("")).toBe("");
  });

  test("an image-only story with no packed picture is never published", async () => {
    expect(shouldDropImageOnlyStory("nasa-iotd", [])).toBe(true);
    expect(shouldDropImageOnlyStory("nasa-iotd", undefined)).toBe(true);
    expect(shouldDropImageOnlyStory("nasa-iotd", ["  "])).toBe(true);
    expect(shouldDropImageOnlyStory("nasa-iotd", ["./data/images/jwst.webp"])).toBe(false);
    // A text story is allowed to be text-only.
    expect(shouldDropImageOnlyStory("ars-technica", [])).toBe(false);

    const builder = await fs.readFile(path.join(ROOT, "scripts/build-feeds.mjs"), "utf8");
    expect(builder).toContain("shouldDropImageOnlyStory(feed.id, localized.imageUrls)");
    expect(builder).toContain("IMAGE_FETCH_TIMEOUT_MS = 25000");
    expect(builder).toContain("withWpImageWidth(imgUrl)");
    // A dropped photo must be visible in the CI log, never silent.
    expect(builder).toContain("[image-failed]");
  });

  test("accepts NASA's generic image content types and falls back to the page lead image", async () => {
    // A real picture declared as generic bytes is fine; an HTML error page is not.
    expect(isAcceptableImageContentType("image/jpeg", "https://www.nasa.gov/a.jpg")).toBe(true);
    expect(isAcceptableImageContentType("image/webp; charset=binary", "https://cdn.test/a")).toBe(
      true
    );
    expect(isAcceptableImageContentType("image/svg+xml", "https://cdn.test/a.svg")).toBe(false);
    expect(
      isAcceptableImageContentType(
        "application/octet-stream",
        "https://www.nasa.gov/wp-content/uploads/2026/12/lmc-bar.jpg?w=1600"
      )
    ).toBe(true);
    expect(
      isAcceptableImageContentType("application/octet-stream", "https://www.nasa.gov/feed")
    ).toBe(false);
    expect(isAcceptableImageContentType("", "https://www.nasa.gov/wp-content/uploads/a.png")).toBe(
      true
    );
    expect(isAcceptableImageContentType("text/html", "https://www.nasa.gov/a.jpg")).toBe(false);

    const fromMeta = new JSDOM(
      `<!doctype html><html><head>
        <meta property="og:image" content="/wp-content/uploads/2026/12/lmc-bar.jpg" />
        <meta name="twitter:image" content="https://www.nasa.gov/twitter.jpg" />
      </head><body></body></html>`,
      { url: "https://www.nasa.gov/image-detail/lmc-bar/" }
    );
    expect(pageImageUrlFromDocument(fromMeta.window.document, "https://www.nasa.gov/image-detail/lmc-bar/")).toBe(
      "https://www.nasa.gov/wp-content/uploads/2026/12/lmc-bar.jpg"
    );

    const fromImg = new JSDOM(
      `<!doctype html><html><head>
        <meta property="og:image" content="data:image/gif;base64,AAA" />
      </head><body>
        <img src="/blank.gif" data-src="/wp-content/uploads/2026/12/nebula.jpg" alt="" />
      </body></html>`,
      { url: "https://www.nasa.gov/image-detail/nebula/" }
    );
    expect(pageImageUrlFromDocument(fromImg.window.document, "https://www.nasa.gov/image-detail/nebula/")).toBe(
      "https://www.nasa.gov/wp-content/uploads/2026/12/nebula.jpg"
    );

    const builder = await fs.readFile(path.join(ROOT, "scripts/build-feeds.mjs"), "utf8");
    expect(builder).toContain("isAcceptableImageContentType(contentType");
    expect(builder).toContain("extractPageHeroImage(link)");
    expect(builder).toContain("IMAGE_RETRY_DELAY_MS");
  });
});

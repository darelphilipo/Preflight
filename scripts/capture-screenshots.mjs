import { chromium, webkit, devices } from "@playwright/test";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const BASE_URL = process.env.PREVIEW_URL || "http://127.0.0.1:4173/";
const OUT_ROOT = "screenshots";

const PROFILES = [
  { name: "iphone-se-webkit", browserType: webkit, options: { ...devices["iPhone SE"] } },
  { name: "iphone15-webkit", browserType: webkit, options: { ...devices["iPhone 15"] } },
  { name: "android-pixel7", browserType: chromium, options: { ...devices["Pixel 7"] } },
  { name: "ipad-mini-webkit", browserType: webkit, options: { ...devices["iPad Mini"] } },
  { name: "desktop-1280x800", browserType: chromium, options: { viewport: { width: 1280, height: 800 } } },
];

async function safe(label, fn) {
  try {
    await fn();
  } catch (err) {
    console.warn(`[skip] ${label}: ${err?.message || err}`);
  }
}

async function setTheme(page, targetId) {
  for (let i = 0; i < 4; i++) {
    const cur = await page.locator("html").getAttribute("data-theme");
    if (cur === targetId) return;
    const btn = page.locator("header").getByRole("button", { name: /theme/i }).first();
    if (await btn.isVisible().catch(() => false)) {
      await btn.click();
    } else {
      const readerTheme = page.getByRole("button", { name: /theme|light|sepia|cabin/i }).first();
      await readerTheme.click();
    }
    await page.waitForTimeout(200);
  }
}

async function captureProfile({ name, browserType, options }) {
  const dir = join(OUT_ROOT, name);
  mkdirSync(dir, { recursive: true });
  console.log(`\n=== Capturing ${name} ===`);

  const browser = await browserType.launch();
  const context = await browser.newContext({ ...options, serviceWorkers: "block" });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);

  const snap = async (file, fullPage = false) => {
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(dir, file), fullPage, type: "jpeg", quality: 82 });
    console.log(`  saved ${name}/${file}`);
  };

  await page.goto(BASE_URL + "#preflight", { waitUntil: "networkidle" });
  await page.waitForTimeout(600);
  await snap("01-preflight-unpacked.jpg", false);

  await safe("more-options", async () => {
    const more = page.getByRole("button", { name: /more options/i }).first();
    if (await more.isVisible()) {
      await more.click();
      await snap("02-preflight-more-options.jpg", true);
      await more.click();
    }
  });

  await safe("pack-edition", async () => {
    const packBtn = page.getByRole("button", { name: /pack for flight/i }).first();
    await packBtn.click();
    await page.getByRole("button", { name: /open edition/i }).first().waitFor({ timeout: 30000 });
    await snap("03-preflight-packed.jpg", false);
  });

  await safe("open-edition", async () => {
    await page.getByRole("button", { name: /open edition/i }).first().click();
    await page.waitForTimeout(600);
    await snap("04-edition-top.jpg", false);
    await snap("05-edition-full.jpg", true);
  });

  await safe("photo-gallery", async () => {
    const photosPill = page.getByRole("button", { name: /^photos/i }).first();
    if (await photosPill.isVisible().catch(() => false)) {
      await photosPill.click();
      await page.waitForTimeout(400);
    } else {
      const heading = page.getByRole("heading", { name: /photo gallery/i }).first();
      await heading.scrollIntoViewIfNeeded();
      await page.waitForTimeout(400);
    }
    await snap("06-photo-gallery.jpg", false);

    const firstPhoto = page.locator("img").first();
    await firstPhoto.click();
    await page.waitForTimeout(400);
    await snap("07-photo-lightbox.jpg", false);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);

    const allPill = page.getByRole("button", { name: /all stories/i }).first();
    if (await allPill.isVisible().catch(() => false)) {
      await allPill.click();
      await page.waitForTimeout(300);
    }
  });

  await safe("article-reader", async () => {
    const openStory = page.getByTestId("open-cover-story").or(page.locator('main [data-testid^="open-"]')).first();
    await openStory.click();
    await page.waitForTimeout(500);

    const saveBtn = page.getByRole("button", { name: /^save$/i }).first();
    if (await saveBtn.isVisible().catch(() => false)) {
      await saveBtn.click();
      await page.waitForTimeout(200);
    }

    await setTheme(page, "light");
    await snap("08-article-light.jpg", false);
    await setTheme(page, "sepia");
    await snap("09-article-sepia.jpg", false);
    await setTheme(page, "oled");
    await snap("10-article-oled.jpg", false);
    await setTheme(page, "light");

    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
  });

  await safe("wind-down", async () => {
    const windDownBtn = page.getByTestId("open-winddown").or(page.getByRole("button", { name: /wind down/i })).first();
    await windDownBtn.scrollIntoViewIfNeeded();
    await windDownBtn.click();
    await page.waitForTimeout(600);
    await snap("11-wind-down.jpg", false);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
  });

  await safe("settings-modal", async () => {
    const settingsBtn = page.locator("header").getByRole("button", { name: /settings|about/i }).first();
    await settingsBtn.click();
    await page.waitForTimeout(400);
    await snap("12-settings-modal.jpg", false);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
  });

  await safe("saved-tab", async () => {
    await page.getByRole("button", { name: /saved/i }).first().click();
    await page.waitForTimeout(500);
    await snap("13-saved.jpg", true);
  });

  await browser.close();
}

rmSync(OUT_ROOT, { recursive: true, force: true });
for (const profile of PROFILES) {
  await captureProfile(profile);
}
console.log("\nAll screenshot captures finished.");

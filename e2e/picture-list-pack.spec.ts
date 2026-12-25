import { expect, test } from "@playwright/test";
import { CATALOG_TOPICS, mockCatalog, packAndOpenMagazine, waitForBoardingCard } from "./support/catalogFixture";
import { expectNoErrors, gotoApp, watchForErrors } from "./support/harness";

/** A long picture list on the device. Runs on BOTH viewports. */

test.use({ serviceWorkers: "block" });

const path = (name: string) => `./data/images/${name}.webp`;

test("every story gets its first photos before a list gets the rest, and all of them open", async ({
  page,
}) => {
  const errors = watchForErrors(page);
  await mockCatalog(page);

  const photos = Array.from({ length: 30 }, (_, i) => path(`list-${i + 1}`));
  await page.route("**/data/topics/tech.json", (route) => {
    const [first, second] = CATALOG_TOPICS.tech.articles;
    return route.fulfill({
      json: {
        ...CATALOG_TOPICS.tech,
        articles: [
          {
            ...first,
            heroImage: photos[0],
            imageUrls: photos,
            html: photos.map((src, i) => `<h2>#${i + 1} Item</h2><img src="${src}">`).join(""),
          },
          { ...second, heroImage: path("other"), imageUrls: [path("other")] },
        ],
      },
    });
  });

  await gotoApp(page);
  await waitForBoardingCard(page);

  const requested: string[] = [];
  page.on("request", (request) => {
    const name = /\/data\/images\/([^/]+)\.webp$/.exec(request.url())?.[1];
    if (name && request.resourceType() === "fetch") requested.push(name);
  });
  await packAndOpenMagazine(page);

  await expect.poll(() => requested.filter((name) => name.startsWith("list-")).length).toBe(30);
  expect(requested.indexOf("other")).toBeGreaterThan(-1);
  expect(requested.indexOf("other")).toBeLessThan(requested.indexOf("list-7"));

  await page.getByTestId("open-cover-story").click();
  await expect(page.getByTestId("reader-body").locator("img")).toHaveCount(30);
  await page.goBack();
  await expect(page.getByTestId("reader-title")).toHaveCount(0);
  expectNoErrors(errors);
});

import { expect, test } from "@playwright/test";
import { JSDOM } from "jsdom";
import { fixStoryLinks, storyLinkAddress } from "../scripts/story-links.mjs";

/** Links inside a story must lead somewhere once they are saved on a phone. */

const PAGE = "https://www.thisiscolossal.com/2026/12/story/";

function fixed(html: string): string {
  const body = new JSDOM(`<body>${html}</body>`).window.document.body;
  fixStoryLinks(body, PAGE);
  return body.innerHTML;
}

test("an address without its website is completed", () => {
  expect(storyLinkAddress("/tags/zhongwen-hu", PAGE)).toBe(
    "https://www.thisiscolossal.com/tags/zhongwen-hu"
  );
  expect(storyLinkAddress("cambridge.org/core/books", PAGE)).toBe(
    "https://cambridge.org/core/books"
  );
  expect(storyLinkAddress("//example.org/a", PAGE)).toBe("https://example.org/a");
  expect(storyLinkAddress("page.html/", PAGE)).toBe(`${PAGE}page.html/`);
});

test("footnotes and mail links stay, unusable links become text", () => {
  expect(storyLinkAddress("#fn1", PAGE)).toBe("#fn1");
  expect(storyLinkAddress("mailto:a@example.org", PAGE)).toBe("mailto:a@example.org");
  for (const href of ["", "  ", "javascript:alert(1)", "https://", null]) {
    expect(storyLinkAddress(href, PAGE)).toBeNull();
  }
  expect(fixed('<p>See <a href="">the <em>file</em></a>.</p>')).toBe(
    "<p>See the <em>file</em>.</p>"
  );
});

test("complete links are not rewritten", () => {
  const html = '<p><a href="https://example.org/a?b=1&amp;c=%20x">x</a></p>';
  expect(fixed(html)).toBe(html);
});

test("newsletter skip notes are removed", () => {
  expect(
    fixed(
      '<p>One</p><a href="#skip-10">skip past newsletter promotion</a><p id="skip-10">after newsletter promotion</p><p>Two</p>'
    )
  ).toBe("<p>One</p><p>Two</p>");
});

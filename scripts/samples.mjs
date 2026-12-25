import { REGION_CODES } from "./feed-regions.mjs";

/** Teasers per chapter that any one visitor can be shown. */
export const TEASERS_PER_TOPIC = 5;

/** Words that make a good first story: more than a brief, short of an evening. */
const GOOD_READ = { min: 500, max: 3_000 };

const tagsOf = (article) => (Array.isArray(article.regions) ? article.regions : []);
const isGlobal = (article) => tagsOf(article).length === 0 || tagsOf(article).includes("global");

/** 0 is best: a photo and a proper read, then any photo, then text only. */
function rank(article) {
  if (!article.heroImage) return 2;
  const words = Number(article.wordCount) || 0;
  return words >= GOOD_READ.min && words <= GOOD_READ.max ? 0 : 1;
}

/**
 * Pick the teasers a chapter puts in the index, for "Try one story" and the peek.
 *
 * The best global story comes first, then one for each region that has stories,
 * so an India visitor finds The Hindu near the top. After that every visitor's
 * own set is filled up to five. A Global visitor only ever matches global ones.
 * Within a rank the newest story wins, and a publisher not yet picked goes first.
 */
export function sampleArticlesOf(articles) {
  const pool = [...articles].sort((a, b) => rank(a) - rank(b)); // stable: stays newest-first
  const picked = [];
  const titles = new Set();
  const sources = new Set();

  const take = (matches) => {
    const open = pool.filter(
      (article) => matches(article) && !picked.includes(article) && !titles.has(article.title)
    );
    const best = open.filter((article) => rank(article) === rank(open[0]));
    const choice = best.find((article) => !sources.has(article.sourceName)) ?? best[0];
    if (!choice) return false;
    picked.push(choice);
    titles.add(choice.title);
    sources.add(choice.sourceName);
    return true;
  };

  const regions = REGION_CODES.filter(
    (code) => code !== "global" && articles.some((article) => tagsOf(article).includes(code))
  );
  const sees = (code) => (article) =>
    isGlobal(article) || (code !== "global" && tagsOf(article).includes(code));

  take(isGlobal);
  for (const code of regions) {
    // One story can serve several regions (CNA is APAC, IN and AU).
    if (!picked.some((article) => tagsOf(article).includes(code))) {
      take((article) => tagsOf(article).includes(code));
    }
  }
  for (const code of ["global", ...regions]) {
    while (picked.filter(sees(code)).length < TEASERS_PER_TOPIC && take(sees(code)));
  }
  return picked;
}

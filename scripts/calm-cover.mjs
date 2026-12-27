/**
 * Which stories may fill the top of the home page.
 *
 * It is the first thing a new visitor sees, so hard news stays off it: nothing
 * from the News chapter, and no story about death, violence or disaster from
 * any other. Those stories are still in the reading list as usual.
 */

const NEWS_TOPIC = "world";
const GRIM = new RegExp(
  `\\b(?:${[
    "kill(?:s|ed|er|ers|ing|ings)?",
    "die[sd]?|dying|dead|deadly|deaths?|fatal(?:ly|ities)?|funerals?|corpses?",
    "murder(?:s|ed|er|ers)?|massacres?|genocide|holocaust|suicide|execut(?:ed|ions?)",
    "shootings?|gunm[ae]n|stabb(?:ed|ing)|bomb(?:s|ed|ing|ings)?|missiles?|air ?strikes?",
    "wars?|warfare|militants?|terror(?:ism|ist|ists)?|hostages?|troops|invasion",
    "rap(?:e|ed|ist)|abus(?:e|ed|er)|assault(?:s|ed)?|tortur(?:e|ed)|violen(?:t|ce)",
    "tornado(?:es)?|earthquakes?|tsunamis?|avalanches?|landslides?|floods?|flooding|wildfires?",
    "crash(?:es|ed)?|disasters?|victims?|cancer",
  ].join("|")})\\b`,
  "i"
);
/** Titles that only sound grim. */
const HARMLESS = /\bstar wars\b|\bthe dead sea\b|\bdeadlines?\b/gi;

export function isCalmStory({ topicId, title, excerpt }) {
  if (topicId === NEWS_TOPIC) return false;
  return !GRIM.test(`${title ?? ""} ${excerpt ?? ""}`.replace(HARMLESS, ""));
}

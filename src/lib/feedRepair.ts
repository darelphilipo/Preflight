/**
 * Second chances for feeds that are not quite valid XML.
 *
 * The browser's XML parser is strict: one bare `&` in a headline rejects the
 * whole document. Real feeds make a handful of such mistakes over and over, so
 * they are repaired here as text and parsed again. A valid feed never reaches
 * this file. Nothing here makes markup trusted: every story is still sanitized.
 *
 * Plain `indexOf` scans rather than lazy regexes, so a large hostile feed full of
 * unclosed tags cannot stall the page.
 */

/** Prefixes feeds use without declaring, which is an error in strict XML. */
const KNOWN_NAMESPACES: Record<string, string> = {
  atom: "http://www.w3.org/2005/Atom",
  content: "http://purl.org/rss/1.0/modules/content/",
  dc: "http://purl.org/dc/elements/1.1/",
  itunes: "http://www.itunes.com/dtds/podcast-1.0.dtd",
  media: "http://search.yahoo.com/mrss/",
  rdf: "http://www.w3.org/1999/02/22-rdf-syntax-ns#",
};

const ROOT_OPEN = /<(rss|feed|rdf:RDF|RDF)(?=[\s>])[^>]*>/i;
const TEXT_FIELDS = ["title", "description", "summary", "content:encoded", "content"];
const MAX_SALVAGED_ITEMS = 200;

/** Run `fix` on everything except CDATA sections and comments. */
function outsideCdata(xml: string, fix: (text: string) => string): string {
  let out = "";
  let position = 0;

  while (position < xml.length) {
    const cdata = xml.indexOf("<![CDATA[", position);
    const comment = xml.indexOf("<!--", position);
    const isCdata = cdata !== -1 && (comment === -1 || cdata < comment);
    const start = isCdata ? cdata : comment;
    if (start === -1) break;

    const closer = isCdata ? "]]>" : "-->";
    const end = xml.indexOf(closer, start + 4);
    if (end === -1) break;

    out += fix(xml.slice(position, start)) + xml.slice(start, end + closer.length);
    position = end + closer.length;
  }
  return out + fix(xml.slice(position));
}

function isXmlCodePoint(code: number): boolean {
  return (
    code === 0x9 ||
    code === 0xa ||
    code === 0xd ||
    (code >= 0x20 && code <= 0xd7ff) ||
    (code >= 0xe000 && code <= 0xfffd) ||
    (code >= 0x10000 && code <= 0x10ffff)
  );
}

function repairReference(
  match: string,
  body: string | undefined,
  decodeEntity: (entity: string) => string
): string {
  if (!body) return "&amp;";
  if (/^(?:amp|lt|gt|quot|apos);$/.test(body)) return match;
  if (body.startsWith("#")) {
    const code = /^#x/i.test(body)
      ? Number.parseInt(body.slice(2), 16)
      : Number.parseInt(body.slice(1), 10);
    return isXmlCodePoint(code) ? `&#${code};` : "";
  }
  // `&nbsp;` and friends exist in HTML only. An unknown name stays visible text.
  const decoded = decodeEntity(match);
  return decoded === match ? `&amp;${body}` : decoded.replace(/&/g, "&amp;").replace(/</g, "&lt;");
}

/** Fix what can be fixed without knowing where one story ends. */
export function repairFeedXml(xml: string, decodeEntity: (entity: string) => string): string {
  const root = ROOT_OPEN.exec(xml);
  if (!root) return xml;

  // Drop whatever precedes the feed (blank lines, a PHP warning, a DOCTYPE) and
  // whatever trails it (analytics snippets, a second document).
  const closing = `</${root[1]}>`;
  const end = xml.lastIndexOf(closing);
  let body = xml.slice(root.index, end === -1 ? undefined : end + closing.length);

  // eslint-disable-next-line no-control-regex
  body = body.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "");
  body = outsideCdata(body, (text) =>
    text.replace(
      /&(#\d{1,7};|#x[\da-f]{1,6};|[a-z][\da-z]{1,31};)?/gi,
      (match: string, reference?: string) => repairReference(match, reference, decodeEntity)
    )
  );

  const openTag = root[0];
  const missing = new Set<string>();
  outsideCdata(body, (text) => {
    for (const [, prefix] of text.matchAll(/<([a-z_][\w.-]*):[a-z_]/gi)) missing.add(prefix);
    for (const [, prefix] of text.matchAll(/\s([a-z_][\w.-]*):[a-z_][\w.-]*\s*=\s*["']/gi)) {
      missing.add(prefix);
    }
    return text;
  });
  const declarations = [...missing]
    .filter((prefix) => !/^xml/i.test(prefix) && !openTag.includes(`xmlns:${prefix}=`))
    .map((prefix) => ` xmlns:${prefix}="${KNOWN_NAMESPACES[prefix] ?? `urn:undeclared:${prefix}`}"`)
    .join("");

  return openTag.replace(/^<[\w:]+/, (name) => name + declarations) + body.slice(openTag.length);
}

/** Every `<name …>…</name>` block, by position. */
function blocksOf(xml: string, name: string): { start: number; end: number }[] {
  const blocks: { start: number; end: number }[] = [];
  let position = 0;

  while (blocks.length < MAX_SALVAGED_ITEMS) {
    const start = xml.indexOf(`<${name}`, position);
    if (start === -1) break;
    if (!/[\s>]/.test(xml[start + name.length + 1] ?? "")) {
      position = start + 1;
      continue;
    }
    const close = xml.indexOf(`</${name}>`, start);
    if (close === -1) break;
    position = close + name.length + 3;
    blocks.push({ start, end: position });
  }
  return blocks;
}

/** HTML pasted into a text field without escaping becomes CDATA, i.e. text. */
function wrapTextFields(item: string): string {
  let out = item;
  for (const field of TEXT_FIELDS) {
    const block = blocksOf(out, field)[0];
    if (!block) continue;

    const bodyStart = out.indexOf(">", block.start) + 1;
    const bodyEnd = block.end - field.length - 3;
    const body = out.slice(bodyStart, bodyEnd);
    if (!body.includes("<") || body.includes("<![CDATA[")) continue;
    out = `${out.slice(0, bodyStart)}<![CDATA[${body.replace(/]]>/g, "]]&gt;")}]]>${out.slice(bodyEnd)}`;
  }
  return out;
}

/**
 * Last resort, on already repaired XML: judge every story alone, so that one
 * broken story, or a feed cut off half way, costs only the broken part.
 */
export function salvageFeedXml(
  xml: string,
  isWellFormed: (candidate: string) => boolean
): string | null {
  const root = ROOT_OPEN.exec(xml);
  if (!root) return null;

  const isAtom = root[1].toLowerCase() === "feed";
  const open = root[0] + (isAtom ? "" : "<channel>");
  const close = `${isAtom ? "" : "</channel>"}</${root[1]}>`;
  const usable = (part: string) =>
    [part, wrapTextFields(part)].find((candidate) => isWellFormed(open + candidate + close)) ?? "";

  const blocks = blocksOf(xml, isAtom ? "entry" : "item");
  const items = blocks.map(({ start, end }) => usable(xml.slice(start, end))).filter(Boolean);
  if (items.length === 0) return null;

  const head = xml.slice(0, blocks[0].start);
  const title = blocksOf(head, "title")[0];
  return open + (title ? usable(head.slice(title.start, title.end)) : "") + items.join("") + close;
}

/** Options for `htmlToText`. */
export interface HtmlToTextOptions {
  /** Drop `<blockquote>` elements and `.gmail_quote` elements (quoted replies). */
  dropQuotes?: boolean;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  copy: "©",
  reg: "®",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  eacute: "é",
  egrave: "è",
  agrave: "à",
  ccedil: "ç",
  euro: "€",
};

const BLOCK_TAGS = new Set([
  "p",
  "div",
  "tr",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "table",
]);

const RAW_TEXT_TAGS = new Set(["head", "script", "style"]);

/** Anchored: applied to one tag's own text only. */
const TAG_NAME = /^<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9]*)/;

const CLASS_ATTRIBUTE = /\bclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;

const HREF_ATTRIBUTE = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;

/** Reads an attribute value from one tag's text, or null when the tag lacks it. */
function attributeValue(tag: string, pattern: RegExp): string | null {
  const match = pattern.exec(tag);
  return match ? (match[1] ?? match[2] ?? match[3] ?? "") : null;
}

/** Whether an opening tag starts a quoted-reply element. */
function isQuoteOpening(name: string, tag: string): boolean {
  if (name === "blockquote") {
    return true;
  }
  return attributeValue(tag, CLASS_ATTRIBUTE)?.includes("gmail_quote") ?? false;
}

/** Renders a closed link: its text and its URL, or only the URL when they match. */
function renderLink(text: string, url: string): string {
  if (!url) {
    return text;
  }
  return !text || text === url ? url : `${text} (${url})`;
}

/**
 * Walks the HTML once, left to right, dropping comments, head/script/style, quoted
 * replies (with `dropQuotes`) and tags, and rendering line structure and links.
 * Every search starts where the previous one ended, so the walk is linear.
 */
function renderTags(html: string, dropQuotes: boolean): string {
  const lower = html.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
  const parts: string[] = [];
  let skip: { name: string; depth: number } | null = null;
  let anchor: { url: string; start: number } | null = null;
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt === -1) {
      if (!skip) {
        parts.push(html.slice(i));
      }
      break;
    }
    if (!skip) {
      parts.push(html.slice(i, lt));
    }
    if (html.startsWith("<!--", lt)) {
      const end = html.indexOf("-->", lt + 4);
      if (end === -1) {
        break;
      }
      i = end + 3;
      continue;
    }
    const gt = html.indexOf(">", lt);
    if (gt === -1) {
      if (!skip) {
        parts.push(html.slice(lt));
      }
      break;
    }
    const tag = html.slice(lt, gt + 1);
    i = gt + 1;
    const match = TAG_NAME.exec(tag);
    if (!match) {
      continue;
    }
    const closing = match[1] === "/";
    const name = (match[2] ?? "").toLowerCase();
    const selfClosing = tag.endsWith("/>");
    if (!closing && RAW_TEXT_TAGS.has(name)) {
      const close = lower.indexOf(`</${name}`, i);
      const closeEnd = close === -1 ? -1 : html.indexOf(">", close);
      if (closeEnd === -1) {
        break;
      }
      i = closeEnd + 1;
      continue;
    }
    if (skip) {
      if (name === skip.name && !selfClosing) {
        skip.depth += closing ? -1 : 1;
        if (skip.depth === 0) {
          skip = null;
        }
      }
      continue;
    }
    if (dropQuotes && !closing && !selfClosing && isQuoteOpening(name, tag)) {
      skip = { name, depth: 1 };
      continue;
    }
    if (name === "a") {
      if (closing && anchor) {
        const text = parts.splice(anchor.start).join("").trim();
        parts.push(renderLink(text, anchor.url));
        anchor = null;
      } else if (!closing) {
        const href = attributeValue(tag, HREF_ATTRIBUTE);
        if (href !== null) {
          anchor = { url: href.trim(), start: parts.length };
        }
      }
      continue;
    }
    if (name === "br") {
      parts.push("\n");
    } else if (name === "li") {
      parts.push(closing ? "\n" : "\n- ");
    } else if (BLOCK_TAGS.has(name)) {
      parts.push("\n");
    }
  }
  return parts.join("");
}

/** Decodes numeric entities and a fixed set of named ones; unknown names stay as written. */
function decodeEntities(text: string): string {
  return text.replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (entity, body: string) => {
    if (body.startsWith("#")) {
      const hex = body[1] === "x" || body[1] === "X";
      const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) {
        return entity;
      }
      return code === 0xa0 ? " " : String.fromCodePoint(code);
    }
    return NAMED_ENTITIES[body] ?? entity;
  });
}

/** Converts an HTML email body into readable plain text. */
export function htmlToText(html: string, options: HtmlToTextOptions = {}): string {
  const text = renderTags(html.replace(/\s+/g, " "), options.dropQuotes ?? false);
  return decodeEntities(text)
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

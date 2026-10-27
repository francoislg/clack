import type { RichTextBlock, RichTextElement } from "@slack/types";

/** A rich_text block holding one section of plain text. */
export function toRichText(text: string): RichTextBlock {
  return {
    type: "rich_text",
    elements: [{ type: "rich_text_section", elements: [{ type: "text", text }] }],
  };
}

// The digit lookarounds and the all-digit check keep times like `10:30:45` as text.
const EMOJI_TOKEN = /(?<![0-9]):([a-z0-9_+'-]+):(?![0-9])/g;
const ALL_DIGITS = /^[0-9]+$/;

/**
 * A rich_text block holding one section, with each `:name:` emoji token rendered as an emoji
 * element and the text between tokens as text elements.
 */
export function toRichTextWithEmoji(text: string): RichTextBlock {
  const elements: Array<{ type: "text"; text: string } | { type: "emoji"; name: string }> = [];
  let last = 0;
  for (const match of text.matchAll(EMOJI_TOKEN)) {
    if (ALL_DIGITS.test(match[1])) continue;
    const start = match.index;
    if (start > last) elements.push({ type: "text", text: text.slice(last, start) });
    elements.push({ type: "emoji", name: match[1] });
    last = start + match[0].length;
  }
  if (last < text.length) elements.push({ type: "text", text: text.slice(last) });
  return { type: "rich_text", elements: [{ type: "rich_text_section", elements }] };
}

function inlineText(el: RichTextElement): string {
  if (el.type === "text") return el.text;
  if (el.type === "emoji") return `:${el.name}:`;
  return "";
}

/**
 * The visible text of a rich_text block's sections, quotes and preformatted runs: text elements
 * as-is, emoji as `:name:`. Lists and non-text elements contribute nothing.
 */
export function richTextPlainText(block: RichTextBlock): string {
  const parts: string[] = [];
  for (const el of block.elements) {
    if (el.type === "rich_text_list") continue;
    for (const inner of el.elements) parts.push(inlineText(inner));
  }
  return parts.join("");
}

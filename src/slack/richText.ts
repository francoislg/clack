import type { RichTextBlock, RichTextElement } from "@slack/types";
import { z } from "zod";
import {
  CHANNEL_MENTION_SOURCE,
  LINK_MARKUP_SOURCE,
  USER_MENTION_SOURCE,
} from "./mrkdwnPatterns.js";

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

// `<url|label>`, `<url>`, `<@U…|name>`, `<#C…|name>`; the `|name` suffix on mentions is ignored.
const MRKDWN_TOKEN = new RegExp(
  `${LINK_MARKUP_SOURCE}|${USER_MENTION_SOURCE}|${CHANNEL_MENTION_SOURCE}`,
  "g",
);

/**
 * A rich_text block holding one section, with each Slack mrkdwn link, user mention and channel
 * mention rendered as its rich_text element and the text between tokens as text elements.
 */
export function mrkdwnToRichText(text: string): RichTextBlock {
  const elements: RichTextElement[] = [];
  let last = 0;
  for (const match of text.matchAll(MRKDWN_TOKEN)) {
    const start = match.index;
    if (start > last) elements.push({ type: "text", text: text.slice(last, start) });
    const [, url, label, userId, channelId] = match;
    if (url !== undefined) {
      elements.push(
        label === undefined ? { type: "link", url } : { type: "link", url, text: label },
      );
    } else if (userId !== undefined) {
      elements.push({ type: "user", user_id: userId });
    } else if (channelId !== undefined) {
      elements.push({ type: "channel", channel_id: channelId });
    }
    last = start + match[0].length;
  }
  if (last === 0) return toRichText(text);
  if (last < text.length) elements.push({ type: "text", text: text.slice(last) });
  return { type: "rich_text", elements: [{ type: "rich_text_section", elements }] };
}

function inlineMrkdwn(el: RichTextElement): string {
  switch (el.type) {
    case "text":
      return el.text;
    case "link":
      return el.text ? `<${el.url}|${el.text}>` : `<${el.url}>`;
    case "user":
      return `<@${el.user_id}>`;
    case "channel":
      return `<#${el.channel_id}>`;
    case "emoji":
      return `:${el.name}:`;
    default:
      return "";
  }
}

/**
 * Slack mrkdwn for a rich_text block: sections, quotes and preformatted runs concatenate their
 * inline elements, each list item sits on its own line, and top-level blocks are joined by "\n".
 */
export function richTextToMrkdwn(block: RichTextBlock): string {
  return block.elements
    .map((el) => {
      if (el.type === "rich_text_list") {
        return el.elements.map((item) => item.elements.map(inlineMrkdwn).join("")).join("\n");
      }
      return el.elements.map(inlineMrkdwn).join("");
    })
    .join("\n");
}

const inlineStyleZod = z
  .object({
    bold: z.boolean().optional(),
    code: z.boolean().optional(),
    italic: z.boolean().optional(),
    strike: z.boolean().optional(),
    underline: z.boolean().optional(),
  })
  .optional();

const textZod = z.object({ type: z.literal("text"), text: z.string(), style: inlineStyleZod });
const linkZod = z.object({
  type: z.literal("link"),
  url: z.string(),
  text: z.string().optional(),
  style: inlineStyleZod,
});
const userZod = z.object({ type: z.literal("user"), user_id: z.string(), style: inlineStyleZod });
const channelZod = z.object({
  type: z.literal("channel"),
  channel_id: z.string(),
  style: inlineStyleZod,
});
const emojiZod = z.object({ type: z.literal("emoji"), name: z.string(), style: inlineStyleZod });

const INLINE_TYPES: readonly string[] = ["text", "link", "user", "channel", "emoji"];

/** An inline element of a type this parser does not model; parsed only so it can be dropped. */
const unknownInlineZod = z
  .object({ type: z.string().refine((type) => !INLINE_TYPES.includes(type)) })
  .transform(() => undefined);

function dropUnknown<T>(items: Array<T | undefined>): T[] {
  return items.filter((item): item is T => item !== undefined);
}

const inlineListZod = z
  .array(
    z.union([
      z.discriminatedUnion("type", [textZod, linkZod, userZod, channelZod, emojiZod]),
      unknownInlineZod,
    ]),
  )
  .transform(dropUnknown);

const preformattedListZod = z
  .array(z.union([z.discriminatedUnion("type", [textZod, linkZod]), unknownInlineZod]))
  .transform(dropUnknown);

const sectionZod = z.object({
  type: z.literal("rich_text_section"),
  elements: inlineListZod,
});

const richTextBlockZod = z.object({
  type: z.literal("rich_text"),
  block_id: z.string().optional(),
  elements: z.array(
    z.discriminatedUnion("type", [
      sectionZod,
      z.object({ type: z.literal("rich_text_quote"), elements: inlineListZod }),
      z.object({ type: z.literal("rich_text_preformatted"), elements: preformattedListZod }),
      z.object({
        type: z.literal("rich_text_list"),
        style: z.enum(["bullet", "ordered"]),
        indent: z.number().optional(),
        elements: z.array(sectionZod),
      }),
    ]),
  ),
});

/** A rich_text block parsed from an unknown value; inline elements of other types are dropped. */
export function parseRichTextBlock(raw: unknown): RichTextBlock | undefined {
  const result = richTextBlockZod.safeParse(raw);
  return result.success ? result.data : undefined;
}

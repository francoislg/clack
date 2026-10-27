import type {
  SectionBlock,
  ContextBlock,
  MarkdownBlock,
  PlainTextElement,
  MrkdwnElement,
  RawTextElement,
  CardBlock,
  CarouselBlock,
} from "@slack/types";
import { convertMarkdownToSlack, splitForSlack } from "../claude/formatting.js";
import type {
  AuthoredContainerBlock,
  AuthoredRichTextCell,
  AuthoredTableBlock,
  AuthoredTableCell,
  Block,
  ContainerChildBlock,
  PreparedBlock,
  PreparedContainerBlock,
} from "./blockSchema.js";
import { toRichTextWithEmoji } from "./richText.js";

const SECTION_TEXT_LIMIT = 3000;

// ============================================================================
// Per-type preparers
// ============================================================================

type TextObject = PlainTextElement | MrkdwnElement;

function prepareTextObject(t: TextObject): TextObject {
  if (t.type === "mrkdwn") {
    return { ...t, text: convertMarkdownToSlack(t.text) };
  }
  return t;
}

/**
 * Split a section block whose mrkdwn text exceeds the 3000-char Slack limit
 * into multiple section blocks. Fields are paired with the first chunk only
 * (Slack pairs fields with a single section).
 */
function splitOversizeSection(block: SectionBlock, chunks: readonly string[]): SectionBlock[] {
  const originalText = block.text;
  if (!originalText) {
    // No text to split; caller should not have invoked this path.
    return [block];
  }
  const convertedFields = block.fields?.map((f) => prepareTextObject(f));

  return chunks.map((chunk, ci) => {
    const clone: SectionBlock = {
      ...block,
      text: { ...originalText, text: chunk },
    };
    if (ci === 0) {
      if (convertedFields) clone.fields = convertedFields;
    } else {
      // Strip fields on non-first chunks.
      delete clone.fields;
    }
    return clone;
  });
}

function prepareSection(block: SectionBlock): SectionBlock[] {
  const convertedFields = block.fields?.map((f) => prepareTextObject(f));

  if (block.text === undefined) {
    // Fields-only section (or malformed — validator flags it downstream).
    const prepared: SectionBlock = { ...block };
    if (convertedFields) prepared.fields = convertedFields;
    return [prepared];
  }

  const isMrkdwn = block.text.type === "mrkdwn";
  const converted = isMrkdwn ? convertMarkdownToSlack(block.text.text) : block.text.text;
  const chunks = isMrkdwn ? splitForSlack(converted, SECTION_TEXT_LIMIT) : [converted];

  if (chunks.length === 1) {
    const prepared: SectionBlock = {
      ...block,
      text: { ...block.text, text: chunks[0] },
    };
    if (convertedFields) prepared.fields = convertedFields;
    return [prepared];
  }

  return splitOversizeSection(block, chunks);
}

function prepareContext(block: ContextBlock): ContextBlock {
  const convertedElements = block.elements.map((el) => {
    if (el.type === "mrkdwn") {
      return { ...el, text: convertMarkdownToSlack(el.text) };
    }
    return el;
  });
  return { ...block, elements: convertedElements };
}

// Markdown blocks are passthrough: Slack handles markdown rendering AND
// oversize-text splitting server-side (per the spec, "passing a single block
// may result in multiple blocks after translation"). We only enforce the
// 12k cumulative cap at validation time.
function prepareMarkdown(block: MarkdownBlock): MarkdownBlock {
  return { ...block };
}

// Authoring sugar: a bare-string cell is normalized into a RawTextElement.
function normalizeTableCell(cell: AuthoredTableCell): RawTextElement | AuthoredRichTextCell {
  if (typeof cell === "string") {
    return { type: "raw_text", text: cell };
  }
  return cell;
}

/**
 * Normalize the standalone `table` parameter for delivery: walk `rows[][]`,
 * normalize bare-string cells into `{ type: "raw_text", text }`, and pass
 * `raw_text` and `rich_text` cell objects through. Preserves
 * `column_settings` and any passthrough fields. Tables are atomic — no
 * row/column splitting.
 */
export function prepareTable(block: AuthoredTableBlock): AuthoredTableBlock {
  const rows = block.rows.map((row) => row.map(normalizeTableCell));
  return { ...block, rows };
}

// Card text fields (title/subtitle/body) are documented as mrkdwn-text.
// Convert internal markdown to Slack mrkdwn on each. The 200-char body cap
// is well below the 3000-char split threshold, so no splitting is needed —
// oversize content fails validation and Claude shortens on retry.
function prepareCard(block: CardBlock): CardBlock {
  const out: CardBlock = { ...block };
  if (block.title?.type === "mrkdwn") {
    out.title = { ...block.title, text: convertMarkdownToSlack(block.title.text) };
  }
  if (block.subtitle?.type === "mrkdwn") {
    out.subtitle = { ...block.subtitle, text: convertMarkdownToSlack(block.subtitle.text) };
  }
  if (block.body?.type === "mrkdwn") {
    out.body = { ...block.body, text: convertMarkdownToSlack(block.body.text) };
  }
  return out;
}

function prepareCarousel(block: CarouselBlock): CarouselBlock {
  return { ...block, elements: block.elements.map(prepareCard) };
}

/**
 * Prepare a container for delivery: each child goes through the same per-type
 * preparation as a top-level block (a section child may split into several),
 * the mrkdwn `subtitle` is converted to Slack mrkdwn, and the plain-string
 * `title` is replaced by `rich_text_title` with `:emoji:` tokens rendered.
 * Every other field passes through unchanged.
 */
export function prepareContainer(block: AuthoredContainerBlock): PreparedContainerBlock {
  const { title, ...rest } = block;
  const out: PreparedContainerBlock = {
    ...rest,
    child_blocks: block.child_blocks.flatMap(prepareChildBlock),
    rich_text_title: toRichTextWithEmoji(title),
  };
  if (block.subtitle) {
    out.subtitle = { ...block.subtitle, text: convertMarkdownToSlack(block.subtitle.text) };
  }
  return out;
}

function prepareChildBlock(block: ContainerChildBlock): ContainerChildBlock[] {
  switch (block.type) {
    case "section":
      return prepareSection(block);
    case "context":
      return [prepareContext(block)];
    case "divider":
    case "header":
    case "image":
      // No markdown conversion: header uses plain_text, image has no mrkdwn
      // text fields, and divider has nothing. Shallow-copy preserves any
      // passthrough optional fields verbatim.
      return [{ ...block }];
  }
}

function prepareBlock(block: Block): PreparedBlock[] {
  switch (block.type) {
    case "section":
    case "context":
    case "divider":
    case "header":
    case "image":
      return prepareChildBlock(block);
    case "markdown":
      return [prepareMarkdown(block)];
    case "card":
      return [prepareCard(block)];
    case "carousel":
      return [prepareCarousel(block)];
    case "container":
      return [prepareContainer(block)];
  }
}

// ============================================================================
// Public API
// ============================================================================

/**
 * Prepare a Claude-authored blocks array for delivery to Slack:
 *   - Convert internal markdown to Slack mrkdwn on schema-known text fields
 *     (section.text of type mrkdwn, context elements of type mrkdwn,
 *     section.fields items of type mrkdwn, card and container subtitles).
 *   - Split oversize section text (> 3000 chars) into multiple section blocks,
 *     inside containers too.
 *   - Turn a container's `title` into its `rich_text_title`.
 *   - Leave header text (plain_text), image fields, and any passthrough
 *     optional fields (block_id, confirm, accessibility_label, …) untouched.
 *
 * Returns a NEW array — does not mutate the input.
 */
export function prepareBlocks(blocks: readonly Block[]): PreparedBlock[] {
  return blocks.flatMap(prepareBlock);
}

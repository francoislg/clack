import { z } from "zod";
import type {
  DividerBlock,
  HeaderBlock,
  SectionBlock,
  ContextBlock,
  MarkdownBlock,
  PlainTextElement,
  TableBlock,
  RawTextElement,
  CardBlock,
  CarouselBlock,
  ContainerBlock,
  MrkdwnElement,
  RichTextBlock,
} from "@slack/types";

// ============================================================================
// Text object shapes (plain_text / mrkdwn)
// ============================================================================
// Loose objects so optional Slack fields (verbatim, emoji, etc.) carry through.

const plainTextSchema = z.looseObject({
  type: z.literal("plain_text"),
  text: z.string(),
  emoji: z.boolean().optional(),
});

const mrkdwnTextSchema = z.looseObject({
  type: z.literal("mrkdwn"),
  text: z.string(),
  verbatim: z.boolean().optional(),
});

const sectionTextSchema = z.union([plainTextSchema, mrkdwnTextSchema]);

// Image element that can appear inside a context block's elements array.
const contextImageElementSchema = z.looseObject({
  type: z.literal("image"),
  image_url: z.string(),
  alt_text: z.string(),
});

const contextElementSchema = z.union([
  plainTextSchema,
  mrkdwnTextSchema,
  contextImageElementSchema,
]);

// ============================================================================
// Curated block schemas
// ============================================================================
// Loose objects so optional Slack fields (block_id, accessibility_label, etc.)
// survive validation unchanged. These are runtime validators; the canonical
// TypeScript types come from @slack/types.

const dividerBlockSchema = z.looseObject({ type: z.literal("divider") });

const headerBlockSchema = z.looseObject({
  type: z.literal("header"),
  text: plainTextSchema,
});

const sectionBlockSchema = z.looseObject({
  type: z.literal("section"),
  text: sectionTextSchema.optional(),
  fields: z.array(sectionTextSchema).optional(),
});

const contextBlockSchema = z.looseObject({
  type: z.literal("context"),
  elements: z.array(contextElementSchema),
});

// Reference to a stored Slack file by `id` or `url` (its `url_private`/`permalink`).
// Renders a private file inline without a public URL. The exactly-one-of-id/url rule
// lives in `validateImage` so the error is actionable.
const slackFileSchema = z.looseObject({
  id: z.string().optional(),
  url: z.string().optional(),
});

// An image is either a public `image_url` or a `slack_file` reference; both optional
// here so either variant parses, with the one-of rule enforced in `validateImage`.
const imageBlockSchema = z.looseObject({
  type: z.literal("image"),
  image_url: z.string().optional(),
  slack_file: slackFileSchema.optional(),
  alt_text: z.string(),
  title: plainTextSchema.optional(),
});

// Markdown block: full GitHub-flavored markdown rendered server-side. See
// design.md decision (2): passthrough preparer, cumulative 12k-char cap
// enforced at validation time.
const markdownBlockSchema = z.looseObject({
  type: z.literal("markdown"),
  text: z.string().min(1),
});

// ----------------------------------------------------------------------------
// Table block — cells are RawTextElement or RichTextBlock (per @slack/types)
// ----------------------------------------------------------------------------
// Authoring sugar: a bare string in a cell position is auto-wrapped as
// `{ type: "raw_text", text }` during prepareBlocks.

const tableRawTextCellSchema = z.looseObject({
  type: z.literal("raw_text"),
  text: z.string(),
});

// rich_text cell elements have many subtypes (sections, lists, quotes,
// preformatted, with styled spans / links / mentions / emoji). We don't
// validate them deeply — server-side rendering enforces shape — we just
// require each element to be a tagged object so basic typos surface here.
// `z.custom` cannot be serialized to JSON Schema (Zod v4 throws), which
// breaks the agent SDK's `tools/list` handler and silently drops the
// entire Clack tool registry. `z.looseObject` is the JSON-Schema-safe
// equivalent that still requires a `type` tag.
const richTextElementSchema = z.looseObject({
  type: z.string(),
});

const tableRichTextCellSchema = z.looseObject({
  type: z.literal("rich_text"),
  elements: z.array(richTextElementSchema),
});

const tableCellSchema = z.union([z.string(), tableRawTextCellSchema, tableRichTextCellSchema]);

const tableColumnSettingSchema = z.looseObject({
  align: z.enum(["left", "center", "right"]).optional(),
  is_wrapped: z.boolean().optional(),
});

/**
 * Standalone schema for the top-level `table` parameter on `submit_response`
 * and `post_to`. Tables are NOT members of the curated `Block` union — Slack
 * always renders them at the bottom of the message regardless of position in
 * `blocks`, and rejects payloads with more than one. The MCP-tool surface
 * encodes both constraints structurally by exposing tables as a sibling
 * parameter (single optional field) rather than a block type.
 *
 * `variant` selects the emitted Slack block at delivery: `"table"` (default)
 * keeps the legacy static table with `column_settings` alignment/wrap; `"data_table"`
 * emits Slack's interactive `data_table` (pagination + sorting, 200-row cap). Slack's
 * `data_table` has no per-column alignment, so `column_settings` is ignored under that
 * variant; `caption` (screen-reader/HTML label) applies to `data_table` only.
 */
export const tableBlockSchema = z
  .looseObject({
    type: z.literal("table"),
    variant: z.enum(["table", "data_table"]).optional(),
    caption: z.string().optional(),
    rows: z.array(z.array(tableCellSchema)).min(1),
    column_settings: z.array(tableColumnSettingSchema).optional(),
  })
  .meta({ id: "SlackTableBlock" });

// ----------------------------------------------------------------------------
// Chart block (data_visualization) — top-level `chart` sibling parameter
// ----------------------------------------------------------------------------
// Curated shape mapping onto Slack's `data_visualization` block. Like `table`,
// it is a sibling parameter (single optional field), NOT a member of the
// `blocks` union — Slack renders one chart per block and validation caps are
// easier to enforce structurally. `chart_type` selects pie (segments) vs
// bar/area/line (series); the pie⇄series exclusivity and all caps live in
// `validateChart` (not zod refinements — a refine-wrapped schema breaks
// JSON-Schema generation and drops the whole tool registry).

const chartSegmentSchema = z.looseObject({
  label: z.string(),
  value: z.number(),
});

const chartDataPointSchema = z.looseObject({
  label: z.string(),
  value: z.number(),
});

const chartSeriesSchema = z.looseObject({
  name: z.string(),
  data: z.array(chartDataPointSchema),
});

const chartAxisConfigSchema = z.looseObject({
  categories: z.array(z.string()).optional(),
  x_label: z.string().optional(),
  y_label: z.string().optional(),
});

export const chartBlockSchema = z
  .looseObject({
    chart_type: z.enum(["pie", "bar", "area", "line"]),
    title: z.string().optional(),
    segments: z.array(chartSegmentSchema).optional(),
    series: z.array(chartSeriesSchema).optional(),
    axis_config: chartAxisConfigSchema.optional(),
  })
  .meta({ id: "SlackChartBlock" });

export interface AuthoredChartSegment {
  label: string;
  value: number;
}

export interface AuthoredChartDataPoint {
  label: string;
  value: number;
}

export interface AuthoredChartSeries {
  name: string;
  data: AuthoredChartDataPoint[];
}

export interface AuthoredChartAxisConfig {
  categories?: string[];
  x_label?: string;
  y_label?: string;
}

/**
 * Chart as Claude may author it in the top-level `chart` parameter. Maps at
 * delivery onto a Slack `data_visualization` block (`chart_type` → `chart.type`,
 * `segments`/`series`/`axis_config` under `chart`). Pie uses `segments`; the
 * other three use `series` + `axis_config`.
 */
export interface AuthoredChartBlock {
  chart_type: "pie" | "bar" | "area" | "line";
  title?: string;
  segments?: AuthoredChartSegment[];
  series?: AuthoredChartSeries[];
  axis_config?: AuthoredChartAxisConfig;
}

// ----------------------------------------------------------------------------
// Card and Carousel blocks
// ----------------------------------------------------------------------------
// Slack's card / carousel block types — newer Block Kit additions for entity
// summaries (PR cards, repo cards, etc). Clack's v1 disallows the card-level
// `actions` field — interactive buttons go through the top-level
// `actions: Action[]` field on `submit_response`. `@slack/types`'s `CardBlock`
// permits `actions`, so the Zod schema below accepts it as a passthrough and
// `validateCard` rejects it at validation time. See design.md for
// `add-card-and-carousel-blocks`.

const cardImageObjectSchema = z.looseObject({
  type: z.literal("image"),
  image_url: z.string(),
  alt_text: z.string(),
});

// Card schema. `looseObject` lets the `actions` field pass through Zod parse;
// `validateCard` rejects its presence at validation time with an actionable
// error. We deliberately don't use `.refine()` here because wrapping a
// discriminated-union member in a refine breaks Zod's narrowing (the variant
// becomes a `ZodPipe` rather than a `ZodObject`).
const cardBlockSchema = z.looseObject({
  type: z.literal("card"),
  hero_image: cardImageObjectSchema.optional(),
  icon: cardImageObjectSchema.optional(),
  title: mrkdwnTextSchema.optional(),
  subtitle: mrkdwnTextSchema.optional(),
  body: mrkdwnTextSchema.optional(),
});

const carouselBlockSchema = z.looseObject({
  type: z.literal("carousel"),
  // Carousel children are validated as cards by both the Zod schema and
  // `validateCarousel` (which delegates to `validateCard` per child).
  elements: z
    .array(
      z.looseObject({
        type: z.literal("card"),
        hero_image: cardImageObjectSchema.optional(),
        icon: cardImageObjectSchema.optional(),
        title: mrkdwnTextSchema.optional(),
        subtitle: mrkdwnTextSchema.optional(),
        body: mrkdwnTextSchema.optional(),
      }),
    )
    .min(1)
    .max(10),
});

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

interface MaybeTaggedInput {
  type?: JsonValue;
}

function readTypeTag(input: JsonValue | undefined): JsonValue | undefined {
  if (input && typeof input === "object" && !Array.isArray(input)) {
    return (input as MaybeTaggedInput).type;
  }
  return undefined;
}

// ----------------------------------------------------------------------------
// Container block
// ----------------------------------------------------------------------------
// Groups child blocks under a title, optionally collapsible. Children are a
// curated subset (no nested containers, no actions, no markdown). The title is
// authored as a plain string and converted to Slack's `rich_text_title` (with
// `:emoji:` tokens rendered) by `prepareContainer`. Length and child-count
// limits live in `validateContainer` so the errors are actionable.

/** The block types allowed inside a container's `child_blocks`. */
export const ALLOWED_CONTAINER_CHILD_TYPES = [
  "divider",
  "header",
  "section",
  "context",
  "image",
] as const;

const containerChildBlockSchema = z
  .discriminatedUnion(
    "type",
    [
      dividerBlockSchema,
      headerBlockSchema,
      sectionBlockSchema,
      contextBlockSchema,
      imageBlockSchema,
    ],
    {
      error: (issue) => {
        if (issue.code === "invalid_union") {
          const actualType = readTypeTag(issue.input as JsonValue | undefined);
          if (actualType === "actions") {
            return "Buttons can't go inside a container — use the top-level `actions: Action[]` field instead.";
          }
          if (actualType === "markdown") {
            return "Markdown blocks can't go inside a container — use a `section` block with mrkdwn text instead.";
          }
          const allowed = ALLOWED_CONTAINER_CHILD_TYPES.join(", ");
          return `Block type ${JSON.stringify(actualType)} is not allowed inside a container. Allowed child types: ${allowed}.`;
        }
        return undefined;
      },
    },
  )
  .meta({ id: "SlackContainerChildBlock" });

const containerBlockSchema = z.looseObject({
  type: z.literal("container"),
  title: z.string(),
  subtitle: mrkdwnTextSchema.optional(),
  child_blocks: z.array(containerChildBlockSchema),
  is_collapsible: z.boolean().optional(),
  default_collapsed: z.boolean().optional(),
  width: z.enum(["narrow", "standard", "wide", "full"]).optional(),
  has_header_divider: z.boolean().optional(),
});

/**
 * Runtime validator for the curated Slack Block Kit subset Claude may author
 * inside the `blocks` array on `submit_response` and `post_to` actions:
 * `divider`, `header`, `section`, `context`, `image`, `markdown`, `card`,
 * `carousel`, and `container` (whose `child_blocks` take `divider`, `header`,
 * `section`, `context` and `image`).
 *
 * Explicitly NOT included: `actions` (driven by the structured
 * `actions: Action[]` field on `submit_response`, not authored in `blocks`),
 * `table` and `data_visualization` (top-level sibling parameters), and
 * non-message block types like `input`, `rich_text` (top-level — note that
 * rich_text appears as a CELL type inside `table`), `file`, `video`, `alert`,
 * `context_actions`, `plan`, `task_card`.
 */
// Custom error message for unknown block types — makes the Zod error
// actionable at the source (names the offending type and lists allowed
// types) so the model doesn't have to infer what went wrong from a generic
// "Invalid input" message. The discriminated-union variants below still
// own their own per-field errors via standard Zod messages.
//
// The `id` (like those on `tableBlockSchema` / `chartBlockSchema`) makes JSON-Schema
// generation emit the schema once under `definitions` and `$ref` it from every other use.
// `submit_response` embeds these in ~6 places (primary, additional_messages, thread_replies,
// and the same three inside each post_to), and each inlined copy is a few thousand characters
// of tool schema Claude reads on every turn.
export const BlockSchema = z
  .discriminatedUnion(
    "type",
    [
      dividerBlockSchema,
      headerBlockSchema,
      sectionBlockSchema,
      contextBlockSchema,
      imageBlockSchema,
      markdownBlockSchema,
      cardBlockSchema,
      carouselBlockSchema,
      containerBlockSchema,
    ],
    {
      error: (issue) => {
        if (issue.code === "invalid_union") {
          const actualType = readTypeTag(issue.input as JsonValue | undefined);
          if (actualType === "table") {
            return 'Block type "table" is not a member of `blocks` — it is a top-level sibling parameter on `submit_response` (and on each `post_to` action). Move the table object to the `table` field next to `blocks`.';
          }
          const allowed = ALLOWED_BLOCK_TYPES.join(", ");
          return `Block type ${JSON.stringify(actualType)} is not supported. Allowed block types: ${allowed}.`;
        }
        return undefined;
      },
    },
  )
  .meta({ id: "SlackBlock" });

/**
 * Rich-text cell elements: each element must be a tagged object. We don't
 * encode Slack's full RichTextBlockElement schema here — Slack enforces it
 * server-side. The wider shape matches the Zod looseObject parse output and
 * keeps JSON Schema generation MCP-friendly.
 */
export interface AuthoredRichTextElement {
  type: string;
}

/** Rich-text cell variant of an authored table cell. */
export interface AuthoredRichTextCell {
  type: "rich_text";
  elements: AuthoredRichTextElement[];
}

/**
 * Authoring-time table cell shape: bare strings are sugar for raw_text and
 * are normalized into RawTextElement during prepareBlocks.
 */
export type AuthoredTableCell = string | RawTextElement | AuthoredRichTextCell;

/**
 * Table block as Claude may author it, before prepareBlocks normalizes
 * bare-string cells. Slack's own TableBlock has the narrower post-prep shape.
 * `variant` selects the emitted block at delivery (`"table"` default vs
 * `"data_table"`); `caption` is the screen-reader/HTML label used only by the
 * `data_table` variant.
 */
export type AuthoredTableBlock = Omit<TableBlock, "rows"> & {
  variant?: "table" | "data_table";
  caption?: string;
  rows: AuthoredTableCell[][];
};

/**
 * Image block as Claude may author it: an `image_url` OR a `slack_file`
 * reference. Slack's own `ImageBlock` models that as a strict url-XOR-slack_file
 * union, but the curated zod schema keeps both fields optional and defers the
 * one-of rule to `validateImage`, so we mirror that looser shape here (the same
 * authored-vs-Slack split as `AuthoredTableBlock`).
 */
export interface AuthoredImageBlock {
  type: "image";
  image_url?: string;
  slack_file?: { id?: string; url?: string };
  alt_text: string;
  title?: PlainTextElement;
  block_id?: string;
}

/** A block allowed inside a container's `child_blocks`. */
export type ContainerChildBlock =
  | DividerBlock
  | HeaderBlock
  | SectionBlock
  | ContextBlock
  | AuthoredImageBlock;

/**
 * Container block as Claude may author it: a plain-string `title` (with
 * `:emoji:` tokens) that `prepareContainer` turns into Slack's `rich_text_title`.
 */
export interface AuthoredContainerBlock extends Omit<
  ContainerBlock,
  "title" | "rich_text_title" | "subtitle" | "child_blocks" | "icon"
> {
  title: string;
  subtitle?: MrkdwnElement;
  child_blocks: ContainerChildBlock[];
}

/** Container block as delivered to Slack: `title` replaced by `rich_text_title`. */
export type PreparedContainerBlock = Omit<AuthoredContainerBlock, "title"> & {
  rich_text_title: RichTextBlock;
};

/**
 * The curated subset of Slack Block Kit blocks Claude may author inside
 * `blocks`. Types are Slack's own — the Zod schema above validates runtime
 * shape. Tables are deliberately NOT members of this union: see
 * `tableBlockSchema` and `AuthoredTableBlock` for the standalone parameter.
 */
export type Block =
  | DividerBlock
  | HeaderBlock
  | SectionBlock
  | ContextBlock
  | AuthoredImageBlock
  | MarkdownBlock
  | CardBlock
  | CarouselBlock
  | AuthoredContainerBlock;

/** A block after `prepareBlocks`: the authored types, with containers in their delivered shape. */
export type PreparedBlock = Exclude<Block, AuthoredContainerBlock> | PreparedContainerBlock;

/** The curated type names as a runtime list — useful for error messages. */
export const ALLOWED_BLOCK_TYPES = [
  "divider",
  "header",
  "section",
  "context",
  "image",
  "markdown",
  "card",
  "carousel",
  "container",
] as const;

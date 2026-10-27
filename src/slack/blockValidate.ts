import type {
  AuthoredChartBlock,
  AuthoredContainerBlock,
  AuthoredTableBlock,
  AuthoredTableCell,
  Block,
  ContainerChildBlock,
} from "./blockSchema.js";

// ============================================================================
// Slack Block Kit limits
// ============================================================================

const HEADER_TEXT_LIMIT = 150;
const CONTEXT_MAX_ELEMENTS = 10;
// Slack allows 3000 chars per text object; Clack caps context lines lower so they stay a short
// secondary line. Measured on the visible text: a link counts as its label, not its URL.
const CONTEXT_TEXT_LIMIT = 200;
const SECTION_TEXT_LIMIT = 3000;
const SECTION_FIELDS_MIN = 2;
const SECTION_FIELDS_MAX = 10;
const SECTION_FIELD_TEXT_LIMIT = 2000;
export const TOTAL_BLOCKS_LIMIT = 50;
// Slack documents a 12,000-char cap across all markdown blocks per payload.
const MARKDOWN_CUMULATIVE_TEXT_LIMIT = 12_000;
// Slack table block constraints. The legacy `table` block caps at 100 rows; the interactive
// `data_table` variant raises the data-row cap to 200.
const TABLE_MAX_ROWS_LEGACY = 100;
const TABLE_MAX_ROWS_DATA_TABLE = 200;
const TABLE_MAX_CELLS_PER_ROW = 20;
const TABLE_MAX_COLUMN_SETTINGS = 20;
// Per-cell text cap (Slack does not publish a hard limit; mirroring the
// section-field cap as a conservative starting point).
const TABLE_CELL_TEXT_LIMIT = 2000;
// Card / Carousel limits per Slack's documented Block Kit shape.
const CARD_TITLE_LIMIT = 150;
const CARD_SUBTITLE_LIMIT = 150;
const CARD_BODY_LIMIT = 200;
const CAROUSEL_MIN_ELEMENTS = 1;
const CAROUSEL_MAX_ELEMENTS = 10;
// Slack container block limits.
const CONTAINER_TITLE_LIMIT = 150;
const CONTAINER_SUBTITLE_LIMIT = 150;
const CONTAINER_MIN_CHILDREN = 1;
export const CONTAINER_MAX_CHILDREN = 10;
// Slack data_visualization (chart) constraints.
const CHART_TITLE_LIMIT = 50;
const CHART_LABEL_LIMIT = 20;
const CHART_AXIS_LABEL_LIMIT = 50;
const CHART_MIN_SEGMENTS = 1;
const CHART_MAX_SEGMENTS = 12;
const CHART_MIN_SERIES = 1;
const CHART_MAX_SERIES = 12;
const CHART_MIN_POINTS = 1;
const CHART_MAX_POINTS = 20;

export interface BlockValidationError {
  field: string;
  message: string;
  currentLength: number;
  limit: number;
}

// Replaces Slack `<url|label>` and markdown `[label](url)` links with their label, the text the
// reader sees. A bare `<url>` stays, since Slack shows the URL itself. A markdown URL may hold one
// level of parentheses, as Wikipedia-style URLs do.
function withLinksAsLabels(text: string): string {
  return text
    .replace(/<[^|>]+\|([^>]*)>/g, "$1")
    .replace(/\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, "$1");
}

// ============================================================================
// Per-type validators
// ============================================================================

function validateHeader(
  block: Extract<Block, { type: "header" }>,
  path: string,
): BlockValidationError[] {
  const text = block.text.text;
  if (text.length <= HEADER_TEXT_LIMIT) return [];
  return [
    {
      field: `${path}.text.text`,
      message: `${path} (header) text.text (${text.length} chars) exceeds the ${HEADER_TEXT_LIMIT}-char limit. Shorten the header.`,
      currentLength: text.length,
      limit: HEADER_TEXT_LIMIT,
    },
  ];
}

function validateContext(
  block: Extract<Block, { type: "context" }>,
  path: string,
): BlockValidationError[] {
  const errors: BlockValidationError[] = [];
  const elements = block.elements;

  if (elements.length > CONTEXT_MAX_ELEMENTS) {
    errors.push({
      field: `${path}.elements`,
      message: `${path} (context) has ${elements.length} elements, exceeding the ${CONTEXT_MAX_ELEMENTS}-element limit.`,
      currentLength: elements.length,
      limit: CONTEXT_MAX_ELEMENTS,
    });
  }

  elements.forEach((el, ei) => {
    if (el.type === "plain_text" || el.type === "mrkdwn") {
      const visibleLength = (el.type === "mrkdwn" ? withLinksAsLabels(el.text) : el.text).length;
      if (visibleLength > CONTEXT_TEXT_LIMIT) {
        errors.push({
          field: `${path}.elements[${ei}].text`,
          message:
            `${path} (context) element[${ei}] text (${visibleLength} visible chars) exceeds ` +
            `the ${CONTEXT_TEXT_LIMIT}-char limit. Keep context to a short secondary line; ` +
            "move longer text into a section block.",
          currentLength: visibleLength,
          limit: CONTEXT_TEXT_LIMIT,
        });
      }
    }
  });

  return errors;
}

function validateSection(
  block: Extract<Block, { type: "section" }>,
  path: string,
): BlockValidationError[] {
  const errors: BlockValidationError[] = [];
  const text = block.text?.text ?? "";

  if (text.length > SECTION_TEXT_LIMIT) {
    errors.push({
      field: `${path}.text.text`,
      message: `${path} (section) text.text (${text.length} chars) exceeds the ${SECTION_TEXT_LIMIT}-char limit. Shorten it or split it across several section blocks.`,
      currentLength: text.length,
      limit: SECTION_TEXT_LIMIT,
    });
  }

  const fields = block.fields;
  if (fields !== undefined) {
    if (fields.length < SECTION_FIELDS_MIN || fields.length > SECTION_FIELDS_MAX) {
      errors.push({
        field: `${path}.fields`,
        message: `${path} (section) has ${fields.length} fields — must be between ${SECTION_FIELDS_MIN} and ${SECTION_FIELDS_MAX} inclusive.`,
        currentLength: fields.length,
        limit: SECTION_FIELDS_MAX,
      });
    }
    fields.forEach((f, fi) => {
      const ft = f.text;
      if (ft.length > SECTION_FIELD_TEXT_LIMIT) {
        errors.push({
          field: `${path}.fields[${fi}].text`,
          message: `${path} (section) fields[${fi}] text (${ft.length} chars) exceeds the ${SECTION_FIELD_TEXT_LIMIT}-char limit.`,
          currentLength: ft.length,
          limit: SECTION_FIELD_TEXT_LIMIT,
        });
      }
    });
  }

  if (block.text === undefined && fields === undefined) {
    errors.push({
      field: path,
      message: `${path} (section) must have either a \`text\` field or a \`fields\` array.`,
      currentLength: 0,
      limit: 0,
    });
  }

  return errors;
}

// ----------------------------------------------------------------------------
// Markdown — per-block has nothing to validate beyond the schema parse; the
// 12k cumulative cap is enforced as a payload-scope check inside validateBlocks.
// ----------------------------------------------------------------------------

/**
 * Length of a table cell's plain text. For string and raw_text cells the
 * length is the rendered text. For rich_text cells we return null —
 * walking Slack's rich_text element tree to sum text would require
 * encoding its full schema here, which we explicitly chose not to. The
 * per-cell text cap is only enforced where measurement is straightforward.
 */
function tableCellTextLength(cell: AuthoredTableCell): number | null {
  if (typeof cell === "string") return cell.length;
  if (cell.type === "raw_text") return cell.text.length;
  return null;
}

/**
 * Validate the standalone `table` parameter on `submit_response` or `post_to`.
 * `pathPrefix` is used to namespace error field paths for the caller (e.g.,
 * `"table"` for the top-level field, `"actions[2].table"` for a `post_to`
 * action's table). Returns an empty array on success.
 */
export function validateTable(
  block: AuthoredTableBlock,
  pathPrefix: string,
): BlockValidationError[] {
  const errors: BlockValidationError[] = [];
  const rows = block.rows;

  const maxRows =
    block.variant === "data_table" ? TABLE_MAX_ROWS_DATA_TABLE : TABLE_MAX_ROWS_LEGACY;
  if (rows.length > maxRows) {
    errors.push({
      field: `${pathPrefix}.rows`,
      message: `${pathPrefix} has ${rows.length} rows, exceeding the ${maxRows}-row limit${block.variant === "data_table" ? "" : ' (use variant: "data_table" for up to 200 rows)'}. Reduce row count or split tabular data into a markdown table inside a markdown block (no row cap).`,
      currentLength: rows.length,
      limit: maxRows,
    });
  }

  const firstRowWidth = rows[0]?.length ?? 0;

  rows.forEach((row, ri) => {
    if (row.length > TABLE_MAX_CELLS_PER_ROW) {
      errors.push({
        field: `${pathPrefix}.rows[${ri}]`,
        message: `${pathPrefix} row ${ri} has ${row.length} cells, exceeding the ${TABLE_MAX_CELLS_PER_ROW}-cell limit.`,
        currentLength: row.length,
        limit: TABLE_MAX_CELLS_PER_ROW,
      });
    }
    // Why: Slack renders ragged rows as a visually broken table (cells shift
    // columns, scores misalign with names). The most common authoring mistake
    // is forgetting the empty top-left label cell on row 1 of a 3-row
    // leaderboard. Reject and name the offending row so the model fixes it.
    if (ri > 0 && row.length !== firstRowWidth) {
      errors.push({
        field: `${pathPrefix}.rows[${ri}]`,
        message: `${pathPrefix} row ${ri} has ${row.length} cells but row 0 has ${firstRowWidth}. All rows must have the same number of cells — pad with a single space " " (Slack rejects empty cells) if a header/label cell is missing.`,
        currentLength: row.length,
        limit: firstRowWidth,
      });
    }
    row.forEach((cell, ci) => {
      const len = tableCellTextLength(cell);
      if (len !== null && len > TABLE_CELL_TEXT_LIMIT) {
        errors.push({
          field: `${pathPrefix}.rows[${ri}][${ci}]`,
          message: `${pathPrefix} cell at row ${ri}, column ${ci} has ${len} chars of text, exceeding the ${TABLE_CELL_TEXT_LIMIT}-char limit. Shorten the cell or move large content into a separate block.`,
          currentLength: len,
          limit: TABLE_CELL_TEXT_LIMIT,
        });
      }
      // Why: Slack rejects the entire message with `invalid_blocks` when a
      // raw_text cell has empty text — and a bare-string "" cell is sugar for
      // a raw_text cell, so it falls into the same trap. If you really want
      // a visually blank cell (e.g. the top-left label of a multi-row table),
      // pass a single space " " or a zero-width space "\u200B".
      if (len === 0) {
        errors.push({
          field: `${pathPrefix}.rows[${ri}][${ci}]`,
          message: `${pathPrefix} cell at row ${ri}, column ${ci} has empty text. Slack rejects empty raw_text cells (it returns invalid_blocks for the whole message). If you really want an empty cell, use a single space " " or a zero-width space "\\u200B".`,
          currentLength: 0,
          limit: 1,
        });
      }
    });
  });

  if (block.column_settings) {
    if (block.column_settings.length > TABLE_MAX_COLUMN_SETTINGS) {
      errors.push({
        field: `${pathPrefix}.column_settings`,
        message: `${pathPrefix} column_settings has ${block.column_settings.length} entries, exceeding the ${TABLE_MAX_COLUMN_SETTINGS}-entry limit.`,
        currentLength: block.column_settings.length,
        limit: TABLE_MAX_COLUMN_SETTINGS,
      });
    }
    // Why: Slack pairs column_settings by index; a mismatch silently drops the
    // alignment on extra/missing columns. Fail loudly so the model fixes it.
    if (
      block.column_settings.length !== firstRowWidth &&
      block.column_settings.length <= TABLE_MAX_COLUMN_SETTINGS
    ) {
      errors.push({
        field: `${pathPrefix}.column_settings`,
        message: `${pathPrefix} column_settings has ${block.column_settings.length} entries but the table has ${firstRowWidth} columns. Provide one entry per column or omit column_settings entirely.`,
        currentLength: block.column_settings.length,
        limit: firstRowWidth,
      });
    }
  }

  return errors;
}

function chartError(field: string, message: string, current = 0, limit = 0): BlockValidationError {
  return { field, message, currentLength: current, limit };
}

function validatePieChart(chart: AuthoredChartBlock, pathPrefix: string): BlockValidationError[] {
  const errors: BlockValidationError[] = [];
  if (chart.series !== undefined) {
    errors.push(
      chartError(
        `${pathPrefix}.series`,
        `${pathPrefix} chart_type "pie" takes \`segments\`, not \`series\`. Remove \`series\` (or switch chart_type to bar/area/line).`,
      ),
    );
  }
  const segments = chart.segments;
  if (!segments || segments.length < CHART_MIN_SEGMENTS) {
    errors.push(
      chartError(
        `${pathPrefix}.segments`,
        `${pathPrefix} chart_type "pie" requires a \`segments\` array with at least ${CHART_MIN_SEGMENTS} entry.`,
      ),
    );
    return errors;
  }
  if (segments.length > CHART_MAX_SEGMENTS) {
    errors.push(
      chartError(
        `${pathPrefix}.segments`,
        `${pathPrefix} has ${segments.length} segments, exceeding the ${CHART_MAX_SEGMENTS}-segment limit.`,
        segments.length,
        CHART_MAX_SEGMENTS,
      ),
    );
  }
  segments.forEach((seg, si) => {
    if (seg.label.length > CHART_LABEL_LIMIT) {
      errors.push(
        chartError(
          `${pathPrefix}.segments[${si}].label`,
          `${pathPrefix} segment ${si} label (${seg.label.length} chars) exceeds the ${CHART_LABEL_LIMIT}-char limit.`,
          seg.label.length,
          CHART_LABEL_LIMIT,
        ),
      );
    }
  });
  return errors;
}

function validateSeriesChart(
  chart: AuthoredChartBlock,
  pathPrefix: string,
): BlockValidationError[] {
  const errors: BlockValidationError[] = [];
  if (chart.segments !== undefined) {
    errors.push(
      chartError(
        `${pathPrefix}.segments`,
        `${pathPrefix} chart_type "${chart.chart_type}" takes \`series\`, not \`segments\`. Remove \`segments\` (or switch chart_type to pie).`,
      ),
    );
  }
  const series = chart.series;
  if (!series || series.length < CHART_MIN_SERIES) {
    errors.push(
      chartError(
        `${pathPrefix}.series`,
        `${pathPrefix} chart_type "${chart.chart_type}" requires a \`series\` array with at least ${CHART_MIN_SERIES} entry.`,
      ),
    );
    return errors;
  }
  if (series.length > CHART_MAX_SERIES) {
    errors.push(
      chartError(
        `${pathPrefix}.series`,
        `${pathPrefix} has ${series.length} series, exceeding the ${CHART_MAX_SERIES}-series limit.`,
        series.length,
        CHART_MAX_SERIES,
      ),
    );
  }
  const seenNames = new Set<string>();
  series.forEach((s, si) => {
    if (s.name.length > CHART_LABEL_LIMIT) {
      errors.push(
        chartError(
          `${pathPrefix}.series[${si}].name`,
          `${pathPrefix} series ${si} name (${s.name.length} chars) exceeds the ${CHART_LABEL_LIMIT}-char limit.`,
          s.name.length,
          CHART_LABEL_LIMIT,
        ),
      );
    }
    if (seenNames.has(s.name)) {
      errors.push(
        chartError(
          `${pathPrefix}.series[${si}].name`,
          `${pathPrefix} series ${si} name "${s.name}" is duplicated — series names must be unique.`,
        ),
      );
    }
    seenNames.add(s.name);
    if (s.data.length < CHART_MIN_POINTS || s.data.length > CHART_MAX_POINTS) {
      errors.push(
        chartError(
          `${pathPrefix}.series[${si}].data`,
          `${pathPrefix} series ${si} has ${s.data.length} data points — must be between ${CHART_MIN_POINTS} and ${CHART_MAX_POINTS} inclusive.`,
          s.data.length,
          CHART_MAX_POINTS,
        ),
      );
    }
    s.data.forEach((point, pi) => {
      if (point.label.length > CHART_LABEL_LIMIT) {
        errors.push(
          chartError(
            `${pathPrefix}.series[${si}].data[${pi}].label`,
            `${pathPrefix} series ${si} data point ${pi} label (${point.label.length} chars) exceeds the ${CHART_LABEL_LIMIT}-char limit.`,
            point.label.length,
            CHART_LABEL_LIMIT,
          ),
        );
      }
    });
  });

  // Slack requires every data-point label to appear in axis_config.categories. When categories
  // are omitted we auto-derive them at render, but an explicit list that misses a label would
  // silently drop that point — reject it with the missing labels named.
  const categories = chart.axis_config?.categories;
  if (categories && categories.length > 0) {
    const known = new Set(categories);
    const missing = new Set<string>();
    for (const s of series) {
      for (const point of s.data) {
        if (!known.has(point.label)) missing.add(point.label);
      }
    }
    if (missing.size > 0) {
      errors.push(
        chartError(
          `${pathPrefix}.axis_config.categories`,
          `${pathPrefix} axis_config.categories is missing data-point label(s): ${[...missing]
            .map((l) => `"${l}"`)
            .join(
              ", ",
            )}. Every series data-point label must appear in categories, or omit categories to auto-derive them.`,
        ),
      );
    }
  }

  return errors;
}

/**
 * Validate the standalone `chart` parameter on `submit_response` or `post_to`. Enforces the
 * pie⇄series exclusivity, segment/series/data-point counts, and label/title caps. `pathPrefix`
 * namespaces error field paths for the caller (`"chart"` top-level, `"actions[2].chart"` for a
 * post_to action). Returns an empty array on success.
 */
export function validateChart(
  chart: AuthoredChartBlock,
  pathPrefix: string,
): BlockValidationError[] {
  const errors: BlockValidationError[] = [];

  if (chart.title !== undefined && chart.title.length > CHART_TITLE_LIMIT) {
    errors.push(
      chartError(
        `${pathPrefix}.title`,
        `${pathPrefix} title (${chart.title.length} chars) exceeds the ${CHART_TITLE_LIMIT}-char limit.`,
        chart.title.length,
        CHART_TITLE_LIMIT,
      ),
    );
  }

  errors.push(
    ...(chart.chart_type === "pie"
      ? validatePieChart(chart, pathPrefix)
      : validateSeriesChart(chart, pathPrefix)),
  );

  const axis = chart.axis_config;
  if (axis) {
    axis.categories?.forEach((cat, ci) => {
      if (cat.length > CHART_LABEL_LIMIT) {
        errors.push(
          chartError(
            `${pathPrefix}.axis_config.categories[${ci}]`,
            `${pathPrefix} axis category ${ci} (${cat.length} chars) exceeds the ${CHART_LABEL_LIMIT}-char limit.`,
            cat.length,
            CHART_LABEL_LIMIT,
          ),
        );
      }
    });
    for (const key of ["x_label", "y_label"] as const) {
      const label = axis[key];
      if (label !== undefined && label.length > CHART_AXIS_LABEL_LIMIT) {
        errors.push(
          chartError(
            `${pathPrefix}.axis_config.${key}`,
            `${pathPrefix} axis ${key} (${label.length} chars) exceeds the ${CHART_AXIS_LABEL_LIMIT}-char limit.`,
            label.length,
            CHART_AXIS_LABEL_LIMIT,
          ),
        );
      }
    }
  }

  return errors;
}

// Fields Slack accepts on an image block. Anything else triggers
// `ignored_extra_attributes_for_image_block` warnings server-side, so we reject
// them here and hand Claude an actionable error instead.
const ALLOWED_IMAGE_KEYS = new Set([
  "type",
  "image_url",
  "slack_file",
  "alt_text",
  "title",
  "block_id",
]);

// An image references its source by a public `image_url` OR a `slack_file`
// ({ id } or { url }) — exactly one of the two. Slack rejects payloads that
// supply both or neither, so we surface an actionable error here instead.
function imageSourceError(field: string, message: string): BlockValidationError[] {
  return [{ field, message, currentLength: 0, limit: 0 }];
}

function validateImageSource(
  block: Extract<Block, { type: "image" }>,
  path: string,
): BlockValidationError[] {
  const { image_url: imageUrl, slack_file: slackFile } = block;

  if (imageUrl !== undefined && slackFile !== undefined) {
    return imageSourceError(
      path,
      `${path} (image) has both \`image_url\` and \`slack_file\` — provide exactly one.`,
    );
  }
  if (imageUrl !== undefined) {
    if (imageUrl.length > 0) return [];
    return imageSourceError(
      `${path}.image_url`,
      `${path} (image) requires a non-empty \`image_url\`.`,
    );
  }
  if (slackFile !== undefined) {
    const hasId = !!slackFile.id && slackFile.id.length > 0;
    const hasFileUrl = !!slackFile.url && slackFile.url.length > 0;
    if (hasId === hasFileUrl) {
      return imageSourceError(
        `${path}.slack_file`,
        `${path} (image) \`slack_file\` needs exactly one of \`id\` or \`url\` (the file's \`url_private\`/\`permalink\`).`,
      );
    }
    return [];
  }
  return imageSourceError(
    `${path}.image_url`,
    `${path} (image) needs either \`image_url\` (a public URL) or \`slack_file\` (a stored Slack file via \`{ id }\` or \`{ url }\`).`,
  );
}

function validateImage(
  block: Extract<Block, { type: "image" }>,
  path: string,
): BlockValidationError[] {
  const errors: BlockValidationError[] = validateImageSource(block, path);
  if (block.alt_text.length === 0) {
    errors.push({
      field: `${path}.alt_text`,
      message: `${path} (image) requires a non-empty \`alt_text\` for accessibility.`,
      currentLength: 0,
      limit: 0,
    });
  }

  const extras = Object.keys(block).filter((k) => !ALLOWED_IMAGE_KEYS.has(k));
  if (extras.length > 0) {
    errors.push({
      field: path,
      message: `${path} (image) has unsupported field(s): ${extras.map((k) => `\`${k}\``).join(", ")}. Slack logs an \`ignored_extra_attributes_for_image_block\` warning for these — remove them. Allowed fields: \`type\`, \`image_url\`, \`slack_file\`, \`alt_text\`, \`title\`, \`block_id\`.`,
      currentLength: extras.length,
      limit: 0,
    });
  }

  return errors;
}

// ----------------------------------------------------------------------------
// Card and Carousel
// ----------------------------------------------------------------------------

interface InCarouselContext {
  carouselIndex: number;
  elementIndex: number;
}

interface ValidateCardOpts {
  /**
   * When set, errors emit field paths like `blocks[i].elements[j].title` so the
   * carousel-child case is distinguishable from a top-level card violation.
   */
  inCarousel?: InCarouselContext;
}

function cardFieldPath(i: number, field: string, opts?: ValidateCardOpts): string {
  if (opts?.inCarousel) {
    return `blocks[${opts.inCarousel.carouselIndex}].elements[${opts.inCarousel.elementIndex}].${field}`;
  }
  return `blocks[${i}].${field}`;
}

function cardLabel(i: number, opts?: ValidateCardOpts): string {
  if (opts?.inCarousel) {
    return `blocks[${opts.inCarousel.carouselIndex}].elements[${opts.inCarousel.elementIndex}] (card)`;
  }
  return `blocks[${i}] (card)`;
}

function validateCardImage(
  image: { image_url?: string; alt_text?: string } | undefined,
  i: number,
  fieldName: "hero_image" | "icon",
  opts: ValidateCardOpts | undefined,
): BlockValidationError[] {
  if (!image) return [];
  const errors: BlockValidationError[] = [];
  if (!image.image_url || image.image_url.length === 0) {
    errors.push({
      field: cardFieldPath(i, `${fieldName}.image_url`, opts),
      message: `${cardLabel(i, opts)} \`${fieldName}\` requires a non-empty \`image_url\`.`,
      currentLength: 0,
      limit: 0,
    });
  }
  if (!image.alt_text || image.alt_text.length === 0) {
    errors.push({
      field: cardFieldPath(i, `${fieldName}.alt_text`, opts),
      message: `${cardLabel(i, opts)} \`${fieldName}\` requires a non-empty \`alt_text\`.`,
      currentLength: 0,
      limit: 0,
    });
  }
  return errors;
}

function validateCard(
  block: Extract<Block, { type: "card" }>,
  i: number,
  opts?: ValidateCardOpts,
): BlockValidationError[] {
  const errors: BlockValidationError[] = [];
  const titleText = block.title?.text ?? "";
  const subtitleText = block.subtitle?.text ?? "";
  const bodyText = block.body?.text ?? "";

  if (titleText.length > CARD_TITLE_LIMIT) {
    errors.push({
      field: cardFieldPath(i, "title", opts),
      message: `${cardLabel(i, opts)} title (${titleText.length} chars) exceeds the ${CARD_TITLE_LIMIT}-char limit.`,
      currentLength: titleText.length,
      limit: CARD_TITLE_LIMIT,
    });
  }
  if (subtitleText.length > CARD_SUBTITLE_LIMIT) {
    errors.push({
      field: cardFieldPath(i, "subtitle", opts),
      message: `${cardLabel(i, opts)} subtitle (${subtitleText.length} chars) exceeds the ${CARD_SUBTITLE_LIMIT}-char limit.`,
      currentLength: subtitleText.length,
      limit: CARD_SUBTITLE_LIMIT,
    });
  }
  if (bodyText.length > CARD_BODY_LIMIT) {
    errors.push({
      field: cardFieldPath(i, "body", opts),
      message: `${cardLabel(i, opts)} body (${bodyText.length} chars) exceeds the ${CARD_BODY_LIMIT}-char limit.`,
      currentLength: bodyText.length,
      limit: CARD_BODY_LIMIT,
    });
  }

  errors.push(...validateCardImage(block.hero_image, i, "hero_image", opts));
  errors.push(...validateCardImage(block.icon, i, "icon", opts));

  // v1: card-level `actions` is rejected with a pointer at the top-level
  // `actions: Action[]` field. The schema parses it through (looseObject), so
  // we check at validation time.
  if ("actions" in block) {
    errors.push({
      field: cardFieldPath(i, "actions", opts),
      message: `${cardLabel(i, opts)} carries an inline \`actions\` field. Card-level actions are not supported in v1 — use the top-level \`actions: Action[]\` field on submit_response instead.`,
      currentLength: 0,
      limit: 0,
    });
  }

  // Slack's documented Card schema requires at least one of hero_image,
  // title, actions, or body. (We reject `actions` above, but it still
  // satisfies the at-least-one rule when present.)
  const hasContent =
    block.hero_image !== undefined ||
    block.title !== undefined ||
    block.body !== undefined ||
    "actions" in block;
  if (!hasContent) {
    errors.push({
      field: cardFieldPath(i, "", opts).replace(/\.$/, ""),
      message: `${cardLabel(i, opts)} must carry at least one of \`hero_image\`, \`title\`, \`actions\`, or \`body\` (per Slack's documented Card schema).`,
      currentLength: 0,
      limit: 0,
    });
  }

  return errors;
}

function validateCarousel(
  block: Extract<Block, { type: "carousel" }>,
  i: number,
): BlockValidationError[] {
  const errors: BlockValidationError[] = [];
  const elements = block.elements;

  if (elements.length < CAROUSEL_MIN_ELEMENTS || elements.length > CAROUSEL_MAX_ELEMENTS) {
    errors.push({
      field: `blocks[${i}].elements`,
      message: `blocks[${i}] (carousel) has ${elements.length} elements — must be between ${CAROUSEL_MIN_ELEMENTS} and ${CAROUSEL_MAX_ELEMENTS} inclusive.`,
      currentLength: elements.length,
      limit: CAROUSEL_MAX_ELEMENTS,
    });
  }

  elements.forEach((el, ei) => {
    if (el.type !== "card") {
      errors.push({
        field: `blocks[${i}].elements[${ei}]`,
        message: `blocks[${i}] (carousel) element[${ei}] has type \`${el.type}\`, but carousel elements must be \`card\` blocks.`,
        currentLength: 0,
        limit: 0,
      });
      return;
    }
    errors.push(
      ...validateCard(el as Extract<Block, { type: "card" }>, i, {
        inCarousel: { carouselIndex: i, elementIndex: ei },
      }),
    );
  });

  return errors;
}

// ----------------------------------------------------------------------------
// Container
// ----------------------------------------------------------------------------

function validateContainerChild(child: ContainerChildBlock, path: string): BlockValidationError[] {
  switch (child.type) {
    case "header":
      return validateHeader(child, path);
    case "context":
      return validateContext(child, path);
    case "section":
      return validateSection(child, path);
    case "image":
      return validateImage(child, path);
    case "divider":
      return [];
  }
}

function validateContainer(block: AuthoredContainerBlock, i: number): BlockValidationError[] {
  const errors: BlockValidationError[] = [];
  const title = block.title;

  if (title.trim().length === 0) {
    errors.push({
      field: `blocks[${i}].title`,
      message: `blocks[${i}] (container) requires a non-empty \`title\`.`,
      currentLength: 0,
      limit: CONTAINER_TITLE_LIMIT,
    });
  } else if (title.length > CONTAINER_TITLE_LIMIT) {
    errors.push({
      field: `blocks[${i}].title`,
      message: `blocks[${i}] (container) title (${title.length} chars) exceeds the ${CONTAINER_TITLE_LIMIT}-char limit. Shorten the title.`,
      currentLength: title.length,
      limit: CONTAINER_TITLE_LIMIT,
    });
  }

  const subtitle = block.subtitle?.text ?? "";
  if (subtitle.length > CONTAINER_SUBTITLE_LIMIT) {
    errors.push({
      field: `blocks[${i}].subtitle.text`,
      message: `blocks[${i}] (container) subtitle.text (${subtitle.length} chars) exceeds the ${CONTAINER_SUBTITLE_LIMIT}-char limit. Shorten the subtitle.`,
      currentLength: subtitle.length,
      limit: CONTAINER_SUBTITLE_LIMIT,
    });
  }

  const children = block.child_blocks;
  if (children.length < CONTAINER_MIN_CHILDREN || children.length > CONTAINER_MAX_CHILDREN) {
    errors.push({
      field: `blocks[${i}].child_blocks`,
      message: `blocks[${i}] (container) has ${children.length} child_blocks — must be between ${CONTAINER_MIN_CHILDREN} and ${CONTAINER_MAX_CHILDREN} inclusive. Move blocks out or into a second container.`,
      currentLength: children.length,
      limit: CONTAINER_MAX_CHILDREN,
    });
  }

  children.forEach((child, ci) => {
    errors.push(...validateContainerChild(child, `blocks[${i}].child_blocks[${ci}]`));
  });

  return errors;
}

// Counts each container child toward the message's block total, the
// conservative reading of Slack's limit.
export function deliveredBlockCount(
  blocks: readonly { type: string; child_blocks?: readonly unknown[] }[],
): number {
  return blocks.reduce(
    (n, block) => n + (block.type === "container" ? 1 + (block.child_blocks?.length ?? 0) : 1),
    0,
  );
}

// ============================================================================
// Public API
// ============================================================================

/**
 * Validate a Claude-authored blocks array (already parsed via BlockSchema)
 * against Slack's per-block limits, as authored: `submit_response` validates
 * before delivery runs `prepareBlocks`.
 *
 * Returns an empty array on success, or a list of per-violation errors with
 * Claude-actionable messages (block index, field path, current length, limit).
 */
export function validateBlocks(blocks: readonly Block[]): BlockValidationError[] {
  const errors: BlockValidationError[] = [];

  const totalBlocks = deliveredBlockCount(blocks);
  if (totalBlocks > TOTAL_BLOCKS_LIMIT) {
    errors.push({
      field: "blocks",
      message: `Total block count (${totalBlocks}) exceeds the ${TOTAL_BLOCKS_LIMIT}-block limit. Reduce the number of blocks (note: this count includes appended action-button blocks and each container's child_blocks).`,
      currentLength: totalBlocks,
      limit: TOTAL_BLOCKS_LIMIT,
    });
  }

  // Payload-scope: cumulative markdown text across all `markdown` blocks
  // must stay within Slack's documented 12k-char limit.
  let cumulativeMarkdownLength = 0;

  blocks.forEach((block, i) => {
    const path = `blocks[${i}]`;
    switch (block.type) {
      case "header":
        errors.push(...validateHeader(block, path));
        break;
      case "context":
        errors.push(...validateContext(block, path));
        break;
      case "section":
        errors.push(...validateSection(block, path));
        break;
      case "image":
        errors.push(...validateImage(block, path));
        break;
      case "markdown":
        cumulativeMarkdownLength += block.text.length;
        break;
      case "card":
        errors.push(...validateCard(block, i));
        break;
      case "carousel":
        errors.push(...validateCarousel(block, i));
        break;
      case "container":
        errors.push(...validateContainer(block, i));
        break;
      case "divider":
        // Shape-only; nothing to validate beyond the schema parse.
        break;
    }
  });

  if (cumulativeMarkdownLength > MARKDOWN_CUMULATIVE_TEXT_LIMIT) {
    errors.push({
      field: "blocks",
      message: `Cumulative \`markdown\` block text (${cumulativeMarkdownLength} chars across all markdown blocks) exceeds Slack's ${MARKDOWN_CUMULATIVE_TEXT_LIMIT}-char limit. Reduce total markdown content or split across multiple responses.`,
      currentLength: cumulativeMarkdownLength,
      limit: MARKDOWN_CUMULATIVE_TEXT_LIMIT,
    });
  }

  return errors;
}

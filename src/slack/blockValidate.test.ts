import { describe, it } from "vitest";
import assert from "node:assert/strict";
import {
  BlockSchema,
  type AuthoredContainerBlock,
  type AuthoredTableBlock,
  type Block,
  type ContainerChildBlock,
} from "./blockSchema.js";
import { deliveredBlockCount, validateBlocks, validateTable } from "./blockValidate.js";

describe("validateBlocks — totals", () => {
  it("accepts an empty array without total-limit error", () => {
    assert.equal(validateBlocks([]).length, 0);
  });

  it("accepts 50 blocks (at the limit)", () => {
    const blocks: Block[] = Array.from({ length: 50 }, () => ({ type: "divider" }));
    assert.equal(validateBlocks(blocks).length, 0);
  });

  it("rejects 51 blocks (over the limit)", () => {
    const blocks: Block[] = Array.from({ length: 51 }, () => ({ type: "divider" }));
    const errors = validateBlocks(blocks);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].field, "blocks");
    assert.equal(errors[0].currentLength, 51);
    assert.equal(errors[0].limit, 50);
    assert.match(errors[0].message, /Total block count \(51\)/);
  });
});

describe("validateBlocks — header", () => {
  it("accepts a 150-char header (at limit)", () => {
    const block: Block = {
      type: "header",
      text: { type: "plain_text", text: "a".repeat(150) },
    };
    assert.equal(validateBlocks([block]).length, 0);
  });

  it("rejects a 151-char header", () => {
    const block: Block = {
      type: "header",
      text: { type: "plain_text", text: "a".repeat(151) },
    };
    const errors = validateBlocks([block]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].field, "blocks[0].text.text");
    assert.equal(errors[0].limit, 150);
    assert.equal(errors[0].currentLength, 151);
  });
});

describe("validateBlocks — context", () => {
  it("accepts 10 elements (at limit)", () => {
    const block: Block = {
      type: "context",
      elements: Array.from({ length: 10 }, () => ({ type: "mrkdwn", text: "x" })),
    };
    assert.equal(validateBlocks([block]).length, 0);
  });

  it("rejects 11 elements", () => {
    const block: Block = {
      type: "context",
      elements: Array.from({ length: 11 }, () => ({ type: "mrkdwn", text: "x" })),
    };
    const errors = validateBlocks([block]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].field, "blocks[0].elements");
    assert.equal(errors[0].currentLength, 11);
    assert.equal(errors[0].limit, 10);
  });

  it("accepts context element text of exactly 200 chars", () => {
    const block: Block = {
      type: "context",
      elements: [{ type: "mrkdwn", text: "x".repeat(200) }],
    };
    assert.equal(validateBlocks([block]).length, 0);
  });

  it("rejects context element text over 200 chars", () => {
    const block: Block = {
      type: "context",
      elements: [{ type: "mrkdwn", text: "x".repeat(201) }],
    };
    const errors = validateBlocks([block]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].field, "blocks[0].elements[0].text");
    assert.equal(errors[0].currentLength, 201);
    assert.equal(errors[0].limit, 200);
  });

  it("counts a Slack `<url|label>` link in context text as its label only", () => {
    const url = `https://example.com/question/756?date=${"2".repeat(200)}`;
    const block: Block = {
      type: "context",
      elements: [{ type: "mrkdwn", text: `${"x".repeat(190)} <${url}|card #756>` }],
    };
    assert.equal(validateBlocks([block]).length, 0);
  });

  it("counts a markdown `[label](url)` link in context text as its label only", () => {
    const url = `https://example.com/question/756?date=${"2".repeat(200)}`;
    const block: Block = {
      type: "context",
      elements: [{ type: "mrkdwn", text: `${"x".repeat(190)} [card #756](${url})` }],
    };
    assert.equal(validateBlocks([block]).length, 0);
  });

  it("counts a markdown link whose URL holds parentheses as its label only", () => {
    const block: Block = {
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `${"x".repeat(196)} [Foo](https://en.wikipedia.org/wiki/Foo_(bar))`,
        },
      ],
    };
    assert.equal(validateBlocks([block]).length, 0);
  });

  it("counts several links in one context element by their labels only", () => {
    const longPath = "1".repeat(100);
    const block: Block = {
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `${"x".repeat(190)} <https://a.example.com/${longPath}|AAA> [BBB](https://b.example.com/${longPath})`,
        },
      ],
    };
    assert.equal(validateBlocks([block]).length, 0);
  });

  it("measures plain_text context text as written, since Slack renders its link markup literally", () => {
    const block: Block = {
      type: "context",
      elements: [{ type: "plain_text", text: `${"x".repeat(190)} <https://example.com|card>` }],
    };
    const errors = validateBlocks([block]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].currentLength, 217);
  });

  it("reports the visible length when a linked context line is still over the limit", () => {
    const block: Block = {
      type: "context",
      elements: [{ type: "mrkdwn", text: `${"x".repeat(200)} <https://example.com|card>` }],
    };
    const errors = validateBlocks([block]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].currentLength, 205);
  });

  it("flags multiple over-limit context elements", () => {
    const block: Block = {
      type: "context",
      elements: [
        { type: "mrkdwn", text: "x".repeat(210) },
        { type: "plain_text", text: "y" },
        { type: "mrkdwn", text: "z".repeat(220) },
      ],
    };
    const errors = validateBlocks([block]);
    assert.equal(errors.length, 2);
    assert.equal(errors[0].field, "blocks[0].elements[0].text");
    assert.equal(errors[1].field, "blocks[0].elements[2].text");
  });
});

describe("validateBlocks — section", () => {
  it("accepts a short mrkdwn section", () => {
    const block: Block = {
      type: "section",
      text: { type: "mrkdwn", text: "hello" },
    };
    assert.equal(validateBlocks([block]).length, 0);
  });

  it("rejects section text over 3000 chars", () => {
    const block: Block = {
      type: "section",
      text: { type: "mrkdwn", text: "x".repeat(3001) },
    };
    const errors = validateBlocks([block]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].field, "blocks[0].text.text");
    assert.equal(errors[0].limit, 3000);
  });

  it("rejects section with only 1 field (needs at least 2)", () => {
    const block: Block = {
      type: "section",
      fields: [{ type: "mrkdwn", text: "only one" }],
    };
    const errors = validateBlocks([block]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].field, "blocks[0].fields");
    assert.equal(errors[0].currentLength, 1);
  });

  it("rejects section with 11 fields (max is 10)", () => {
    const block: Block = {
      type: "section",
      fields: Array.from({ length: 11 }, () => ({ type: "mrkdwn", text: "x" })),
    };
    const errors = validateBlocks([block]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].field, "blocks[0].fields");
    assert.equal(errors[0].currentLength, 11);
  });

  it("rejects a field over 2000 chars", () => {
    const block: Block = {
      type: "section",
      fields: [
        { type: "mrkdwn", text: "ok" },
        { type: "mrkdwn", text: "x".repeat(2001) },
      ],
    };
    const errors = validateBlocks([block]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].field, "blocks[0].fields[1].text");
    assert.equal(errors[0].limit, 2000);
  });

  it("rejects a section with neither text nor fields", () => {
    const block: Block = { type: "section" };
    const errors = validateBlocks([block]);
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /must have either/);
  });
});

describe("validateBlocks — image", () => {
  // The zod image schema infers a looser shape than @slack/types' ImageBlock (which
  // requires url XOR slack_file), so parse output needs a cast to land in `Block`.
  const parseImage = (raw: unknown): Block => {
    const parsed = BlockSchema.parse(raw);
    return parsed as Block;
  };

  it("accepts valid image with url + alt_text", () => {
    const block: Block = {
      type: "image",
      image_url: "https://example.com/x.png",
      alt_text: "example",
    };
    assert.equal(validateBlocks([block]).length, 0);
  });

  it("rejects image with empty image_url", () => {
    const block: Block = {
      type: "image",
      image_url: "",
      alt_text: "ok",
    };
    const errors = validateBlocks([block]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].field, "blocks[0].image_url");
  });

  it("rejects image with empty alt_text", () => {
    const block: Block = {
      type: "image",
      image_url: "https://example.com/x.png",
      alt_text: "",
    };
    const errors = validateBlocks([block]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].field, "blocks[0].alt_text");
  });

  it("reports both image errors independently", () => {
    const block: Block = { type: "image", image_url: "", alt_text: "" };
    const errors = validateBlocks([block]);
    assert.equal(errors.length, 2);
  });

  it("rejects unsupported fields (fallback, image_width, etc.) to avoid Slack's ignored_extra_attributes warning", () => {
    const block = parseImage({
      type: "image",
      image_url: "https://example.com/x.png",
      alt_text: "ok",
      fallback: "some fallback",
      image_width: 480,
    });
    const errors = validateBlocks([block]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].field, "blocks[0]");
    assert.match(errors[0].message, /unsupported field/);
    assert.match(errors[0].message, /fallback/);
    assert.match(errors[0].message, /image_width/);
    assert.match(errors[0].message, /ignored_extra_attributes_for_image_block/);
  });

  it("accepts the allowed optional fields (title, block_id)", () => {
    const block = parseImage({
      type: "image",
      image_url: "https://example.com/x.png",
      alt_text: "ok",
      title: { type: "plain_text", text: "caption" },
      block_id: "my-image",
    });
    assert.equal(validateBlocks([block]).length, 0);
  });

  it("accepts a slack_file image referenced by id", () => {
    const block = parseImage({
      type: "image",
      slack_file: { id: "F0123456" },
      alt_text: "a stored image",
    });
    assert.equal(validateBlocks([block]).length, 0);
  });

  it("accepts a slack_file image referenced by url", () => {
    const block = parseImage({
      type: "image",
      slack_file: { url: "https://files.slack.com/x/url_private" },
      alt_text: "a stored image",
    });
    assert.equal(validateBlocks([block]).length, 0);
  });

  it("rejects an image with both image_url and slack_file", () => {
    const block = parseImage({
      type: "image",
      image_url: "https://example.com/x.png",
      slack_file: { id: "F0123456" },
      alt_text: "ok",
    });
    const errors = validateBlocks([block]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].field, "blocks[0]");
    assert.match(errors[0].message, /exactly one/);
  });

  it("rejects an image with neither image_url nor slack_file", () => {
    const block = parseImage({ type: "image", alt_text: "ok" });
    const errors = validateBlocks([block]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].field, "blocks[0].image_url");
    assert.match(errors[0].message, /slack_file/);
  });

  it("rejects a slack_file with both id and url", () => {
    const block = parseImage({
      type: "image",
      slack_file: { id: "F0123456", url: "https://files.slack.com/x" },
      alt_text: "ok",
    });
    const errors = validateBlocks([block]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].field, "blocks[0].slack_file");
    assert.match(errors[0].message, /exactly one of `id` or `url`/);
  });

  it("rejects a slack_file with neither id nor url", () => {
    const block = parseImage({ type: "image", slack_file: {}, alt_text: "ok" });
    const errors = validateBlocks([block]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].field, "blocks[0].slack_file");
  });

  it("rejects a slack_file whose id is an empty string (treated as no source)", () => {
    const block = parseImage({ type: "image", slack_file: { id: "" }, alt_text: "ok" });
    const errors = validateBlocks([block]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].field, "blocks[0].slack_file");
    assert.match(errors[0].message, /exactly one of `id` or `url`/);
  });
});

describe("validateBlocks — divider", () => {
  it("accepts a divider with nothing to validate", () => {
    assert.equal(validateBlocks([{ type: "divider" }]).length, 0);
  });
});

describe("validateBlocks — multi-block ordering", () => {
  it("reports errors in block-index order", () => {
    const blocks: Block[] = [
      { type: "header", text: { type: "plain_text", text: "a".repeat(200) } },
      { type: "section", text: { type: "mrkdwn", text: "ok" } },
      { type: "image", image_url: "", alt_text: "" },
    ];
    const errors = validateBlocks(blocks);
    assert.equal(errors.length, 3);
    assert.match(errors[0].field, /^blocks\[0\]/);
    assert.match(errors[1].field, /^blocks\[2\]/);
    assert.match(errors[2].field, /^blocks\[2\]/);
  });
});

describe("validateBlocks — markdown cumulative cap", () => {
  it("accepts a single small markdown block", () => {
    const block: Block = { type: "markdown", text: "## Hi\n\nshort prose." };
    assert.equal(validateBlocks([block]).length, 0);
  });

  it("accepts cumulative markdown text at exactly 12,000 chars", () => {
    const block: Block = { type: "markdown", text: "a".repeat(12_000) };
    assert.equal(validateBlocks([block]).length, 0);
  });

  it("rejects a single markdown block over 12,000 chars", () => {
    const block: Block = { type: "markdown", text: "a".repeat(12_001) };
    const errors = validateBlocks([block]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].currentLength, 12_001);
    assert.equal(errors[0].limit, 12_000);
    assert.match(errors[0].message, /Cumulative `markdown` block text/);
  });

  it("rejects multiple markdown blocks whose text sums over 12,000 chars", () => {
    const blocks: Block[] = [
      { type: "markdown", text: "a".repeat(7000) },
      { type: "markdown", text: "b".repeat(6000) },
    ];
    const errors = validateBlocks(blocks);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].currentLength, 13_000);
  });

  it("accepts multiple markdown blocks summing exactly to 12,000 chars", () => {
    const blocks: Block[] = [
      { type: "markdown", text: "a".repeat(6000) },
      { type: "markdown", text: "b".repeat(6000) },
    ];
    assert.equal(validateBlocks(blocks).length, 0);
  });
});

describe("validateTable — standalone table parameter", () => {
  it("accepts a small table with bare-string cells", () => {
    const table: AuthoredTableBlock = {
      type: "table",
      rows: [
        ["Repo", "Status"],
        ["clack", "active"],
      ],
    };
    assert.equal(validateTable(table, "table").length, 0);
  });

  it("accepts a table at exactly 100 rows of 20 cells (the boundary)", () => {
    const rows = Array.from({ length: 100 }, () => Array.from({ length: 20 }, () => "x"));
    const table: AuthoredTableBlock = { type: "table", rows };
    assert.equal(validateTable(table, "table").length, 0);
  });

  it("accepts a table with exactly 20 column_settings (the boundary) when row width matches", () => {
    const row = Array.from({ length: 20 }, (_, i) => `c${i}`);
    const table: AuthoredTableBlock = {
      type: "table",
      rows: [row],
      column_settings: Array.from({ length: 20 }, () => ({ align: "left" as const })),
    };
    assert.equal(validateTable(table, "table").length, 0);
  });

  it("reports every cell that exceeds the 2,000-char limit", () => {
    const table: AuthoredTableBlock = {
      type: "table",
      rows: [["a".repeat(2001), "b".repeat(2001)]],
    };
    const errors = validateTable(table, "table");
    const cellErrors = errors.filter((e) => /^table\.rows\[0\]\[\d+\]$/.test(e.field));
    assert.equal(cellErrors.length, 2);
  });

  it("rejects a table with more than 100 rows", () => {
    const rows = Array.from({ length: 101 }, (_, i) => [`row${i}`]);
    const table: AuthoredTableBlock = { type: "table", rows };
    const errors = validateTable(table, "table");
    const rowError = errors.find((e) => e.field === "table.rows");
    assert.ok(rowError);
    assert.equal(rowError.currentLength, 101);
    assert.equal(rowError.limit, 100);
  });

  it("accepts 200 rows under the data_table variant", () => {
    const rows = Array.from({ length: 200 }, (_, i) => [`row${i}`]);
    const table: AuthoredTableBlock = { type: "table", variant: "data_table", rows };
    const rowErrors = validateTable(table, "table").filter((e) => e.field === "table.rows");
    assert.equal(rowErrors.length, 0);
  });

  it("rejects more than 200 rows under the data_table variant", () => {
    const rows = Array.from({ length: 201 }, (_, i) => [`row${i}`]);
    const table: AuthoredTableBlock = { type: "table", variant: "data_table", rows };
    const rowError = validateTable(table, "table").find((e) => e.field === "table.rows");
    assert.ok(rowError);
    assert.equal(rowError.limit, 200);
  });

  it("rejects a row with more than 20 cells", () => {
    const table: AuthoredTableBlock = {
      type: "table",
      rows: [Array.from({ length: 21 }, (_, i) => `c${i}`)],
    };
    const errors = validateTable(table, "table");
    const cellError = errors.find((e) => e.field === "table.rows[0]");
    assert.ok(cellError);
    assert.equal(cellError.currentLength, 21);
    assert.equal(cellError.limit, 20);
  });

  it("rejects column_settings with more than 20 entries", () => {
    const table: AuthoredTableBlock = {
      type: "table",
      rows: [["a"]],
      column_settings: Array.from({ length: 21 }, () => ({ align: "left" as const })),
    };
    const errors = validateTable(table, "table");
    const csError = errors.find((e) => e.field === "table.column_settings");
    assert.ok(csError);
    assert.equal(csError.currentLength, 21);
  });

  it("rejects a string cell exceeding 2,000 chars", () => {
    const table: AuthoredTableBlock = {
      type: "table",
      rows: [["short", "a".repeat(2001)]],
    };
    const errors = validateTable(table, "table");
    const cellError = errors.find((e) => e.field === "table.rows[0][1]");
    assert.ok(cellError);
    assert.equal(cellError.currentLength, 2001);
    assert.equal(cellError.limit, 2000);
  });

  it("rejects a raw_text cell exceeding 2,000 chars", () => {
    const table: AuthoredTableBlock = {
      type: "table",
      rows: [[{ type: "raw_text", text: "a".repeat(2001) }]],
    };
    const errors = validateTable(table, "table");
    const cellError = errors.find((e) => e.field === "table.rows[0][0]");
    assert.ok(cellError);
    assert.equal(cellError.currentLength, 2001);
  });

  it("does NOT enforce per-cell cap on rich_text cells (text length not measured)", () => {
    const table: AuthoredTableBlock = {
      type: "table",
      rows: [
        [
          {
            type: "rich_text",
            elements: [{ type: "rich_text_section" }],
          },
        ],
      ],
    };
    // Validation passes — we don't walk rich_text element trees.
    const errors = validateTable(table, "table");
    assert.equal(
      errors.filter((e) => /rows\[0\]\[0\]/.test(e.field)).length,
      0,
      "should not flag oversize rich_text cells",
    );
  });

  it("rejects empty string cells (Slack returns invalid_blocks for empty raw_text)", () => {
    // Why: a bare-string "" cell is sugar for { type: "raw_text", text: "" },
    // which Slack rejects with invalid_blocks for the whole message. The
    // 3-row dual-totals leaderboard layout was the common producer.
    const table: AuthoredTableBlock = {
      type: "table",
      rows: [
        ["", "Alice", "Bob"],
        ["Current Season", "5", "3"],
        ["All Time", "9", "12"],
      ],
    };
    const errors = validateTable(table, "table");
    const emptyCellError = errors.find((e) => e.field === "table.rows[0][0]");
    assert.ok(emptyCellError, "empty top-left cell should be flagged");
    assert.match(emptyCellError.message, /empty/);
  });

  it("rejects empty raw_text cells with the same actionable message", () => {
    const table: AuthoredTableBlock = {
      type: "table",
      rows: [[{ type: "raw_text", text: "" }, "Alice"]],
    };
    const errors = validateTable(table, "table");
    const emptyCellError = errors.find((e) => e.field === "table.rows[0][0]");
    assert.ok(emptyCellError);
  });

  it("accepts a single-space cell as the empty-cell workaround", () => {
    const table: AuthoredTableBlock = {
      type: "table",
      rows: [
        [" ", "Alice", "Bob"],
        ["Current Season", "5", "3"],
        ["All Time", "9", "12"],
      ],
      column_settings: [{ align: "center" }, { align: "center" }, { align: "center" }],
    };
    assert.equal(validateTable(table, "table").length, 0);
  });

  it("rejects ragged rows where row width disagrees with row 0", () => {
    // Why: Slack renders ragged tables with misaligned columns — scores drift
    // off their player headers. The seasons leaderboard's 3-row layout is the
    // common trip-up (missing the empty top-left label cell on row 1).
    const table: AuthoredTableBlock = {
      type: "table",
      rows: [
        ["Alice", "Bob"],
        ["Current Season", "5", "3"],
        ["All Time", "9", "12"],
      ],
    };
    const errors = validateTable(table, "table");
    const row1 = errors.find((e) => e.field === "table.rows[1]");
    const row2 = errors.find((e) => e.field === "table.rows[2]");
    assert.ok(row1, "row 1 should be flagged as inconsistent with row 0");
    assert.ok(row2, "row 2 should be flagged as inconsistent with row 0");
    assert.equal(row1.currentLength, 3);
    assert.equal(row1.limit, 2);
  });

  it("rejects column_settings whose length disagrees with row width", () => {
    const table: AuthoredTableBlock = {
      type: "table",
      rows: [
        ["", "Alice", "Bob"],
        ["Current Season", "5", "3"],
      ],
      column_settings: [{ align: "center" }, { align: "center" }],
    };
    const errors = validateTable(table, "table");
    const csError = errors.find((e) => e.field === "table.column_settings");
    assert.ok(csError);
    assert.equal(csError.currentLength, 2);
    assert.equal(csError.limit, 3);
  });

  it("does not double-report column_settings mismatch when also over the entry cap", () => {
    // The cap error already names the right fix; piling on a mismatch error
    // when the entry count is already invalid would clutter the response.
    const table: AuthoredTableBlock = {
      type: "table",
      rows: [["a"]],
      column_settings: Array.from({ length: 21 }, () => ({ align: "left" as const })),
    };
    const errors = validateTable(table, "table");
    const csErrors = errors.filter((e) => e.field === "table.column_settings");
    assert.equal(csErrors.length, 1, "only the cap error should fire");
  });

  it("namespaces error field paths via the path prefix (e.g., post_to)", () => {
    const table: AuthoredTableBlock = {
      type: "table",
      rows: [Array.from({ length: 21 }, () => "x")],
    };
    const errors = validateTable(table, "actions[2].table");
    const cellError = errors.find((e) => e.field === "actions[2].table.rows[0]");
    assert.ok(cellError, "should prefix error field with caller-supplied path");
  });
});

describe("validateBlocks — card", () => {
  it("accepts a card with just a title", () => {
    const block: Block = {
      type: "card",
      title: { type: "mrkdwn", text: "PR #42" },
    };
    assert.equal(validateBlocks([block]).length, 0);
  });

  it("rejects a card title exceeding 150 chars", () => {
    const block: Block = {
      type: "card",
      title: { type: "mrkdwn", text: "x".repeat(151) },
    };
    const error = validateBlocks([block]).find((e) => e.field === "blocks[0].title");
    assert.ok(error);
    assert.equal(error.currentLength, 151);
    assert.equal(error.limit, 150);
  });

  it("rejects a card subtitle exceeding 150 chars", () => {
    const block: Block = {
      type: "card",
      title: { type: "mrkdwn", text: "ok" },
      subtitle: { type: "mrkdwn", text: "x".repeat(151) },
    };
    const error = validateBlocks([block]).find((e) => e.field === "blocks[0].subtitle");
    assert.ok(error);
    assert.equal(error.currentLength, 151);
    assert.equal(error.limit, 150);
  });

  it("rejects a card body exceeding 200 chars", () => {
    const block: Block = {
      type: "card",
      title: { type: "mrkdwn", text: "ok" },
      body: { type: "mrkdwn", text: "x".repeat(201) },
    };
    const error = validateBlocks([block]).find((e) => e.field === "blocks[0].body");
    assert.ok(error);
    assert.equal(error.currentLength, 201);
    assert.equal(error.limit, 200);
  });

  it("rejects a card with none of hero_image / title / actions / body", () => {
    const block: Block = { type: "card" };
    const error = validateBlocks([block]).find((e) => /must carry at least one/.test(e.message));
    assert.ok(error);
  });

  it("rejects a card whose hero_image is missing image_url", () => {
    const block: Block = {
      type: "card",
      title: { type: "mrkdwn", text: "ok" },
      hero_image: { type: "image", image_url: "", alt_text: "x" },
    };
    const error = validateBlocks([block]).find((e) => e.field === "blocks[0].hero_image.image_url");
    assert.ok(error);
  });

  it("rejects a card whose icon is missing alt_text", () => {
    const block: Block = {
      type: "card",
      title: { type: "mrkdwn", text: "ok" },
      icon: { type: "image", image_url: "https://example.com/i.png", alt_text: "" },
    };
    const error = validateBlocks([block]).find((e) => e.field === "blocks[0].icon.alt_text");
    assert.ok(error);
  });

  it("rejects a card with an inline actions field, pointing at the top-level actions field", () => {
    // The card schema is looseObject so unknown fields pass through; the
    // rejection lives at the validator layer.
    const block: Block = {
      type: "card",
      title: { type: "mrkdwn", text: "ok" },
      actions: [{ type: "button", text: { type: "plain_text", text: "Go" }, action_id: "x" }],
    };
    const error = validateBlocks([block]).find((e) => e.field === "blocks[0].actions");
    assert.ok(error);
    assert.match(error.message, /Card-level actions are not supported/);
    assert.match(error.message, /top-level `actions: Action\[\]`/);
  });
});

describe("validateBlocks — carousel", () => {
  function makeCard(text: string): Extract<Block, { type: "card" }> {
    return { type: "card", title: { type: "mrkdwn", text } };
  }

  it("accepts a carousel with 1–10 valid card children", () => {
    const block: Block = {
      type: "carousel",
      elements: [makeCard("A"), makeCard("B"), makeCard("C")],
    };
    assert.equal(validateBlocks([block]).length, 0);
  });

  it("rejects a carousel with a non-card element", () => {
    const block: Block = {
      type: "carousel",
      elements: [
        makeCard("ok"),
        // @ts-expect-error — we intentionally violate the carousel schema to
        // confirm the validator catches it.
        { type: "section", text: { type: "mrkdwn", text: "wrong" } },
      ],
    };
    const error = validateBlocks([block]).find((e) => e.field === "blocks[0].elements[1]");
    assert.ok(error);
    assert.match(
      error.message,
      /carousel elements must be `card` blocks|carousel elements must be \\?`?card\\?`? blocks|elements must be `card`/,
    );
  });

  it("propagates a child-card violation with both indices in the path", () => {
    const oversize: Extract<Block, { type: "card" }> = {
      type: "card",
      title: { type: "mrkdwn", text: "x".repeat(151) },
    };
    const block: Block = {
      type: "carousel",
      elements: [makeCard("ok"), oversize],
    };
    const error = validateBlocks([block]).find((e) => e.field === "blocks[0].elements[1].title");
    assert.ok(error, "expected a path-prefixed error for the oversize child card title");
    assert.equal(error.currentLength, 151);
  });
});

describe("validateBlocks — container", () => {
  const divider: ContainerChildBlock = { type: "divider" };

  function makeContainer(overrides: Partial<AuthoredContainerBlock> = {}): AuthoredContainerBlock {
    return { type: "container", title: "Deploys", child_blocks: [divider], ...overrides };
  }

  it("accepts a container with a title and one child", () => {
    assert.deepEqual(validateBlocks([makeContainer()]), []);
  });

  it("rejects an empty title", () => {
    const errors = validateBlocks([makeContainer({ title: "" })]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].field, "blocks[0].title");
    assert.match(errors[0].message, /blocks\[0\] \(container\) requires a non-empty `title`/);
  });

  it("rejects a 151-char title, naming the length and the limit", () => {
    const errors = validateBlocks([makeContainer({ title: "t".repeat(151) })]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].field, "blocks[0].title");
    assert.equal(errors[0].currentLength, 151);
    assert.equal(errors[0].limit, 150);
    assert.match(errors[0].message, /\(151 chars\) exceeds the 150-char limit/);
  });

  it("rejects a 170-char subtitle", () => {
    const errors = validateBlocks([
      makeContainer({ subtitle: { type: "mrkdwn", text: "s".repeat(170) } }),
    ]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].field, "blocks[0].subtitle.text");
    assert.equal(errors[0].currentLength, 170);
    assert.equal(errors[0].limit, 150);
  });

  it("rejects a container with no children", () => {
    const errors = validateBlocks([makeContainer({ child_blocks: [] })]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].field, "blocks[0].child_blocks");
    assert.equal(errors[0].currentLength, 0);
    assert.match(errors[0].message, /between 1 and 10/);
  });

  it("rejects a container with 11 children", () => {
    const errors = validateBlocks([
      makeContainer({ child_blocks: Array.from({ length: 11 }, () => divider) }),
    ]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].field, "blocks[0].child_blocks");
    assert.equal(errors[0].currentLength, 11);
    assert.equal(errors[0].limit, 10);
  });

  it("validates each child with its own validator under the child path", () => {
    const errors = validateBlocks([
      { type: "divider" },
      makeContainer({
        child_blocks: [
          divider,
          { type: "header", text: { type: "plain_text", text: "h".repeat(151) } },
        ],
      }),
    ]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].field, "blocks[1].child_blocks[1].text.text");
    assert.match(errors[0].message, /^blocks\[1\]\.child_blocks\[1\] \(header\)/);
    assert.equal(errors[0].limit, 150);
  });

  it("counts a container's children toward the 50-block total", () => {
    const blocks: Block[] = [
      ...Array.from({ length: 44 }, (): Block => ({ type: "divider" })),
      makeContainer({ child_blocks: Array.from({ length: 6 }, () => divider) }),
    ];
    assert.equal(blocks.length, 45);
    const errors = validateBlocks(blocks);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].field, "blocks");
    assert.equal(errors[0].currentLength, 51);
    assert.match(errors[0].message, /Total block count \(51\)/);
  });

  it("rejects an oversized child section under the child path", () => {
    const longSection: ContainerChildBlock = {
      type: "section",
      text: { type: "mrkdwn", text: "x".repeat(3500) },
    };
    const errors = validateBlocks([makeContainer({ child_blocks: [divider, longSection] })]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].field, "blocks[0].child_blocks[1].text.text");
    assert.equal(errors[0].currentLength, 3500);
  });

  it("accepts inapplicable field combinations", () => {
    assert.deepEqual(validateBlocks([makeContainer({ default_collapsed: true })]), []);
    assert.deepEqual(
      validateBlocks([makeContainer({ is_collapsible: true, has_header_divider: true })]),
      [],
    );
  });

  it("reports a whitespace-only title as empty", () => {
    const errors = validateBlocks([makeContainer({ title: "   " })]);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].field, "blocks[0].title");
    assert.match(errors[0].message, /non-empty `title`/);
  });
});

describe("deliveredBlockCount", () => {
  it("counts each plain block once", () => {
    assert.equal(deliveredBlockCount([{ type: "section" }, { type: "divider" }]), 2);
  });

  it("counts a container as one plus its children", () => {
    const blocks = [
      { type: "divider" },
      { type: "container", child_blocks: [{ type: "section" }, { type: "actions" }] },
    ];
    assert.equal(deliveredBlockCount(blocks), 4);
  });
});

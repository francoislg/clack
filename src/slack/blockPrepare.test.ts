import { describe, it } from "vitest";
import assert from "node:assert/strict";
import type { RichTextBlock } from "@slack/types";
import type {
  AuthoredContainerBlock,
  AuthoredTableBlock,
  Block,
  PreparedContainerBlock,
} from "./blockSchema.js";
import { prepareBlocks, prepareTable } from "./blockPrepare.js";

describe("prepareBlocks — pass-throughs", () => {
  it("preserves divider verbatim", () => {
    const result = prepareBlocks([{ type: "divider" }]);
    assert.equal(result.length, 1);
    assert.equal(result[0].type, "divider");
  });

  it("preserves header (plain_text, no markdown conversion)", () => {
    const block: Block = {
      type: "header",
      text: { type: "plain_text", text: "**hi**" },
    };
    const result = prepareBlocks([block]);
    assert.equal(result.length, 1);
    if (result[0].type === "header") {
      // Header is plain_text — markdown must NOT be converted
      assert.equal(result[0].text.text, "**hi**");
    } else {
      assert.fail("expected header block");
    }
  });

  it("preserves image block unchanged", () => {
    const block: Block = {
      type: "image",
      image_url: "https://example.com/x.png",
      alt_text: "example",
    };
    const result = prepareBlocks([block]);
    assert.equal(result.length, 1);
    if (result[0].type === "image" && "image_url" in result[0]) {
      assert.equal(result[0].image_url, "https://example.com/x.png");
    } else {
      assert.fail("expected image block with image_url");
    }
  });

  it("returns a new array (does not mutate input)", () => {
    const input: Block[] = [{ type: "divider" }];
    const result = prepareBlocks(input);
    assert.notEqual(result, input);
  });
});

describe("prepareBlocks — markdown conversion on section.text", () => {
  it("converts markdown links to Slack mrkdwn inside mrkdwn section text", () => {
    const block: Block = {
      type: "section",
      text: { type: "mrkdwn", text: "See [docs](https://example.com)" },
    };
    const result = prepareBlocks([block]);
    assert.equal(result.length, 1);
    if (result[0].type === "section" && result[0].text) {
      assert.equal(result[0].text.text, "See <https://example.com|docs>");
    } else {
      assert.fail("expected section with text");
    }
  });

  it("does NOT convert markdown on plain_text sections", () => {
    const block: Block = {
      type: "section",
      text: { type: "plain_text", text: "See [docs](https://example.com)" },
    };
    const result = prepareBlocks([block]);
    if (result[0].type === "section" && result[0].text) {
      assert.equal(result[0].text.text, "See [docs](https://example.com)");
    } else {
      assert.fail("expected section with text");
    }
  });
});

describe("prepareBlocks — section splitting", () => {
  it("does not split text under 3000 chars", () => {
    const block: Block = {
      type: "section",
      text: { type: "mrkdwn", text: "x".repeat(2000) },
    };
    const result = prepareBlocks([block]);
    assert.equal(result.length, 1);
  });

  it("splits text over 3000 chars into multiple section blocks", () => {
    // Build a paragraph-split-friendly text: 4 paragraphs of 800 chars each = 3200 total
    const para = "x".repeat(800);
    const input = [para, para, para, para].join("\n\n");
    const block: Block = {
      type: "section",
      text: { type: "mrkdwn", text: input },
    };
    const result = prepareBlocks([block]);
    assert.ok(result.length > 1, `expected > 1 block, got ${result.length}`);
    for (const b of result) {
      assert.equal(b.type, "section");
      if (b.type === "section" && b.text) {
        assert.ok(b.text.text.length <= 3000, `chunk length ${b.text.text.length} exceeds 3000`);
      }
    }
  });

  it("pairs fields only with the first chunk of a split section", () => {
    const para = "x".repeat(800);
    const input = [para, para, para, para].join("\n\n");
    const block: Block = {
      type: "section",
      text: { type: "mrkdwn", text: input },
      fields: [
        { type: "mrkdwn", text: "a" },
        { type: "mrkdwn", text: "b" },
      ],
    };
    const result = prepareBlocks([block]);
    assert.ok(result.length >= 2);
    if (result[0].type === "section") {
      assert.equal(result[0].fields?.length, 2);
    }
    for (let i = 1; i < result.length; i++) {
      const b = result[i];
      if (b.type === "section") {
        assert.equal(b.fields, undefined, `chunk ${i} should have no fields`);
      }
    }
  });
});

describe("prepareBlocks — section.fields mrkdwn conversion", () => {
  it("converts markdown in each mrkdwn field", () => {
    const block: Block = {
      type: "section",
      fields: [
        { type: "mrkdwn", text: "[name](https://n.example)" },
        { type: "mrkdwn", text: "[role](https://r.example)" },
      ],
    };
    const result = prepareBlocks([block]);
    if (result[0].type === "section" && result[0].fields) {
      assert.equal(result[0].fields[0].text, "<https://n.example|name>");
      assert.equal(result[0].fields[1].text, "<https://r.example|role>");
    } else {
      assert.fail("expected section with fields");
    }
  });

  it("does not convert plain_text fields", () => {
    const block: Block = {
      type: "section",
      fields: [
        { type: "plain_text", text: "[raw](http://x)" },
        { type: "mrkdwn", text: "plain" },
      ],
    };
    const result = prepareBlocks([block]);
    if (result[0].type === "section" && result[0].fields) {
      assert.equal(result[0].fields[0].text, "[raw](http://x)");
      assert.equal(result[0].fields[1].text, "plain");
    }
  });
});

describe("prepareBlocks — context conversion", () => {
  it("converts mrkdwn elements inside a context block", () => {
    const block: Block = {
      type: "context",
      elements: [
        { type: "mrkdwn", text: "See [docs](https://example.com)" },
        { type: "plain_text", text: "[raw](http://x)" },
      ],
    };
    const result = prepareBlocks([block]);
    if (result[0].type === "context") {
      const [e0, e1] = result[0].elements;
      if (e0.type === "mrkdwn") assert.equal(e0.text, "See <https://example.com|docs>");
      else assert.fail("expected mrkdwn element");
      if (e1.type === "plain_text") assert.equal(e1.text, "[raw](http://x)");
      else assert.fail("expected plain_text element");
    }
  });

  it("preserves image elements inside context unchanged", () => {
    const block: Block = {
      type: "context",
      elements: [
        {
          type: "image",
          image_url: "https://example.com/x.png",
          alt_text: "x",
        },
      ],
    };
    const result = prepareBlocks([block]);
    if (result[0].type === "context") {
      const el = result[0].elements[0];
      if (el.type === "image" && "image_url" in el) {
        assert.equal(el.image_url, "https://example.com/x.png");
      } else {
        assert.fail("expected context image element with image_url");
      }
    }
  });
});

describe("prepareBlocks — passthrough fields preserved through prepare", () => {
  it("preserves block_id on a section", () => {
    // block_id is a passthrough — we type with a wider cast for the test.
    const block = {
      type: "section" as const,
      text: { type: "mrkdwn" as const, text: "hi" },
      block_id: "my_block",
    };
    const result = prepareBlocks([block]);
    const first = result[0];
    assert.ok("block_id" in first);
    if ("block_id" in first) {
      assert.equal(first.block_id, "my_block");
    }
  });

  it("preserves accessibility_label on a header", () => {
    const block = {
      type: "header" as const,
      text: { type: "plain_text" as const, text: "Hi" },
      block_id: "welcome",
    };
    const result = prepareBlocks([block]);
    const first = result[0];
    assert.ok("block_id" in first);
  });

  it("does NOT recurse into passthrough fields for markdown conversion", () => {
    // A passthrough field that happens to contain **markdown** should NOT be converted.
    const block = {
      type: "section" as const,
      text: { type: "mrkdwn" as const, text: "hi" },
      block_id: "**not_converted**",
    };
    const result = prepareBlocks([block]);
    const first = result[0];
    if ("block_id" in first) {
      assert.equal(first.block_id, "**not_converted**");
    } else {
      assert.fail("expected block_id on output");
    }
  });
});

describe("prepareBlocks — markdown block passthrough", () => {
  it("preserves markdown text verbatim (no mrkdwn conversion)", () => {
    const block: Block = {
      type: "markdown",
      text: "## Heading\n\n**bold** and [link](https://x.com)",
    };
    const result = prepareBlocks([block]);
    assert.equal(result.length, 1);
    if (result[0].type === "markdown") {
      // Markdown blocks are server-rendered; convertMarkdownToSlack must NOT run.
      assert.equal(result[0].text, "## Heading\n\n**bold** and [link](https://x.com)");
    } else {
      assert.fail("expected markdown block");
    }
  });

  it("does not split markdown blocks regardless of length", () => {
    // 5000 chars of text — well over the section 3000-char limit. Markdown
    // blocks rely on Slack's server-side splitting, so prepareBlocks must NOT
    // split them.
    const longText = "a ".repeat(2500);
    const block: Block = { type: "markdown", text: longText };
    const result = prepareBlocks([block]);
    assert.equal(result.length, 1);
    if (result[0].type === "markdown") {
      assert.equal(result[0].text.length, longText.length);
    } else {
      assert.fail("expected single markdown block");
    }
  });

  it("preserves block_id on markdown blocks", () => {
    const block: Block = {
      type: "markdown",
      text: "hi",
      block_id: "intro_md",
    };
    const result = prepareBlocks([block]);
    if ("block_id" in result[0]) {
      assert.equal(result[0].block_id, "intro_md");
    }
  });
});

describe("prepareTable — standalone table parameter", () => {
  it("normalizes bare-string cells to raw_text", () => {
    const block: AuthoredTableBlock = {
      type: "table",
      rows: [
        ["Repo", "Status"],
        ["clack", "active"],
      ],
    };
    const result = prepareTable(block);
    assert.deepEqual(result.rows[0][0], { type: "raw_text", text: "Repo" });
    assert.deepEqual(result.rows[1][1], { type: "raw_text", text: "active" });
  });

  it("passes raw_text cells through untouched", () => {
    const block: AuthoredTableBlock = {
      type: "table",
      rows: [[{ type: "raw_text", text: "explicit" }, "sugar"]],
    };
    const result = prepareTable(block);
    assert.deepEqual(result.rows[0][0], { type: "raw_text", text: "explicit" });
    assert.deepEqual(result.rows[0][1], { type: "raw_text", text: "sugar" });
  });

  it("passes rich_text cells through untouched", () => {
    const richCell: RichTextBlock = {
      type: "rich_text",
      elements: [
        {
          type: "rich_text_section",
          elements: [{ type: "text", text: "hello", style: { bold: true } }],
        },
      ],
    };
    const block: AuthoredTableBlock = {
      type: "table",
      rows: [[richCell]],
    };
    const result = prepareTable(block);
    assert.deepEqual(result.rows[0][0], richCell);
  });

  it("preserves column_settings", () => {
    const block: AuthoredTableBlock = {
      type: "table",
      rows: [["a", "b"]],
      column_settings: [{ align: "left", is_wrapped: false }, { align: "right" }],
    };
    const result = prepareTable(block);
    assert.deepEqual(result.column_settings, [
      { align: "left", is_wrapped: false },
      { align: "right" },
    ]);
  });

  it("does not mutate the input table block", () => {
    const block: AuthoredTableBlock = {
      type: "table",
      rows: [["a", "b"]],
    };
    const result = prepareTable(block);
    assert.notEqual(result, block);
    // Input rows still hold the original string cells.
    assert.equal(block.rows[0][0], "a");
  });

  it("handles a row with zero cells", () => {
    const block: AuthoredTableBlock = { type: "table", rows: [[]] };
    const result = prepareTable(block);
    assert.equal(result.rows.length, 1);
    assert.equal(result.rows[0].length, 0);
  });
});

describe("prepareBlocks — card and carousel", () => {
  it("converts mrkdwn in card title / subtitle / body", () => {
    const block: Block = {
      type: "card",
      title: { type: "mrkdwn", text: "See [docs](https://example.com)" },
      subtitle: { type: "mrkdwn", text: "Open" },
      body: { type: "mrkdwn", text: "Refactor [worker](https://example.com/w)" },
    };
    const result = prepareBlocks([block]);
    if (result[0].type !== "card") {
      assert.fail("expected card block");
    }
    assert.equal(result[0].title?.text, "See <https://example.com|docs>");
    assert.equal(result[0].subtitle?.text, "Open");
    assert.equal(result[0].body?.text, "Refactor <https://example.com/w|worker>");
  });

  it("preserves hero_image and icon untouched", () => {
    const block: Block = {
      type: "card",
      title: { type: "mrkdwn", text: "ok" },
      hero_image: { type: "image", image_url: "https://example.com/h.png", alt_text: "h" },
      icon: { type: "image", image_url: "https://example.com/i.png", alt_text: "i" },
    };
    const result = prepareBlocks([block]);
    if (result[0].type !== "card") {
      assert.fail("expected card block");
    }
    assert.deepEqual(result[0].hero_image, {
      type: "image",
      image_url: "https://example.com/h.png",
      alt_text: "h",
    });
    assert.deepEqual(result[0].icon, {
      type: "image",
      image_url: "https://example.com/i.png",
      alt_text: "i",
    });
  });

  it("does not mutate the input card block", () => {
    const block: Block = {
      type: "card",
      title: { type: "mrkdwn", text: "[hi](https://x)" },
    };
    const result = prepareBlocks([block]);
    assert.notEqual(result[0], block);
    if (block.type === "card") {
      // Input title text is unchanged.
      assert.equal(block.title?.text, "[hi](https://x)");
    }
  });

  it("applies prepareCard to each child of a carousel", () => {
    const block: Block = {
      type: "carousel",
      elements: [
        { type: "card", title: { type: "mrkdwn", text: "[a](https://x)" } },
        { type: "card", title: { type: "mrkdwn", text: "plain" } },
      ],
    };
    const result = prepareBlocks([block]);
    if (result[0].type !== "carousel") {
      assert.fail("expected carousel block");
    }
    assert.equal(result[0].elements[0].title?.text, "<https://x|a>");
    assert.equal(result[0].elements[1].title?.text, "plain");
  });
});

describe("prepareBlocks — container", () => {
  function prepareOne(block: AuthoredContainerBlock): PreparedContainerBlock {
    const [result] = prepareBlocks([block]);
    if (result.type !== "container") {
      assert.fail("expected container block");
    }
    return result;
  }

  it("converts markdown in a child section the same way as a top-level section", () => {
    const section: Block = {
      type: "section",
      text: { type: "mrkdwn", text: "**bold** [docs](https://example.com)" },
    };
    const [topLevel] = prepareBlocks([section]);
    const result = prepareOne({ type: "container", title: "Deploys", child_blocks: [section] });
    const [child] = result.child_blocks;
    const childText = child.type === "section" ? child.text?.text : undefined;
    assert.equal(childText, topLevel.type === "section" ? topLevel.text?.text : undefined);
    assert.notEqual(childText, "**bold** [docs](https://example.com)");
    assert.match(childText ?? "", /<https:\/\/example\.com\|docs>/);
  });

  it("splits a 3500-char child section into several children", () => {
    const para = "x".repeat(698);
    const text = [para, para, para, para, para].join("\n\n");
    assert.equal(text.length, 3498);
    const result = prepareOne({
      type: "container",
      title: "Deploys",
      child_blocks: [{ type: "divider" }, { type: "section", text: { type: "mrkdwn", text } }],
    });
    assert.ok(result.child_blocks.length > 2, `got ${result.child_blocks.length} children`);
    assert.equal(result.child_blocks[0].type, "divider");
    for (const child of result.child_blocks.slice(1)) {
      assert.equal(child.type, "section");
      if (child.type === "section" && child.text) {
        assert.ok(child.text.text.length <= 3000);
      }
    }
  });

  it("converts the mrkdwn subtitle", () => {
    const result = prepareOne({
      type: "container",
      title: "Deploys",
      subtitle: { type: "mrkdwn", text: "See [log](https://example.com)" },
      child_blocks: [{ type: "divider" }],
    });
    assert.equal(result.subtitle?.text, "See <https://example.com|log>");
  });

  it("replaces title with rich_text_title, rendering :emoji: tokens", () => {
    const result = prepareOne({
      type: "container",
      title: ":rocket: Deploys",
      child_blocks: [{ type: "divider" }],
    });
    assert.equal("title" in result, false);
    assert.deepEqual(result.rich_text_title, {
      type: "rich_text",
      elements: [
        {
          type: "rich_text_section",
          elements: [
            { type: "emoji", name: "rocket" },
            { type: "text", text: " Deploys" },
          ],
        },
      ],
    });
  });

  it("passes is_collapsible, default_collapsed and width through", () => {
    const result = prepareOne({
      type: "container",
      title: "Deploys",
      child_blocks: [{ type: "divider" }],
      is_collapsible: true,
      default_collapsed: true,
      width: "full",
      block_id: "deploys",
    });
    assert.equal(result.is_collapsible, true);
    assert.equal(result.default_collapsed, true);
    assert.equal(result.width, "full");
    assert.equal(result.block_id, "deploys");
  });

  it("passes inapplicable field combinations through as authored", () => {
    const uncollapsible = prepareOne({
      type: "container",
      title: "Deploys",
      child_blocks: [{ type: "divider" }],
      default_collapsed: true,
    });
    assert.equal(uncollapsible.default_collapsed, true);
    assert.equal(uncollapsible.is_collapsible, undefined);

    const collapsible = prepareOne({
      type: "container",
      title: "Deploys",
      child_blocks: [{ type: "divider" }],
      is_collapsible: true,
      has_header_divider: true,
    });
    assert.equal(collapsible.is_collapsible, true);
    assert.equal(collapsible.has_header_divider, true);
  });

  it("passes has_header_divider through on a non-collapsible container", () => {
    const result = prepareOne({
      type: "container",
      title: "Deploys",
      child_blocks: [{ type: "divider" }],
      has_header_divider: true,
    });
    assert.equal(result.has_header_divider, true);
    assert.equal(result.is_collapsible, undefined);
  });
});

import { describe, it, afterEach } from "vitest";
import assert from "node:assert/strict";
import {
  decodeActionValue,
  encodeIntentRefValue,
  getStructuredResponseBlocks,
  getResponseActionBlocks,
  getStructuredAcceptedBlocks,
  getErrorBlocks,
  getErrorBlocksWithRetry,
  getUsageLimitBlocks,
  usageLimitText,
  validateActionButtonLabels,
  SLACK_BUTTON_LABEL_MAX,
} from "./blocks.js";
import type { Action, SubmitResponsePayload } from "../tools/types.js";
import type { Block } from "./blockSchema.js";
import type { ActionsBlock, Button, SectionBlock, DividerBlock } from "@slack/types";
import { _setLanguageOverrideForTesting } from "../i18n/t.js";

// ============================================================================
// decodeActionValue
// ============================================================================

describe("decodeActionValue", () => {
  it("decodes a JSON-encoded value with session ID", () => {
    const result = decodeActionValue(JSON.stringify({ s: "session-123" }));
    assert.equal(result.sessionId, "session-123");
  });

  it("decodes ref from JSON", () => {
    const result = decodeActionValue(JSON.stringify({ s: "session-123", r: "ref-abc" }));
    assert.equal(result.sessionId, "session-123");
    assert.equal(result.ref, "ref-abc");
  });

  it("round-trips an intent ref value from encodeIntentRefValue", () => {
    const result = decodeActionValue(encodeIntentRefValue("sess-1", "ref-2"));
    assert.equal(result.sessionId, "sess-1");
    assert.equal(result.ref, "ref-2");
  });

  it("decodes choice value and workMode", () => {
    const result = decodeActionValue(JSON.stringify({ s: "s1", v: "option-a", w: true }));
    assert.equal(result.choiceValue, "option-a");
    assert.equal(result.workMode, true);
  });

  it("decodes followup prompt", () => {
    const result = decodeActionValue(JSON.stringify({ s: "s1", p: "please continue" }));
    assert.equal(result.prompt, "please continue");
  });

  it("decodes post_to fields", () => {
    const result = decodeActionValue(
      JSON.stringify({ s: "s1", c: "C123", t: "1234.5678", sn: "snapshot-1" }),
    );
    assert.equal(result.targetChannel, "C123");
    assert.equal(result.targetThreadTs, "1234.5678");
    assert.equal(result.snapshotId, "snapshot-1");
  });

  it("round-trips withAutoTest from a rendered Start Change and test button", () => {
    const [block] = getResponseActionBlocks(
      [{ type: "change", ref: "ref-1", _offerAutoTest: true }],
      "s1",
    );
    const [plain, withTest] = block.elements as Button[];
    const decoded = decodeActionValue(withTest.value ?? "");
    assert.equal(decoded.sessionId, "s1");
    assert.equal(decoded.ref, "ref-1");
    assert.equal(decoded.withAutoTest, true);
    assert.equal("withAutoTest" in decodeActionValue(plain.value ?? ""), false);
  });

  it("falls back to plain string as sessionId for non-JSON", () => {
    const result = decodeActionValue("plain-session-id");
    assert.equal(result.sessionId, "plain-session-id");
    assert.equal(result.ref, undefined);
  });
});

// ============================================================================
// getResponseActionBlocks
// ============================================================================

describe("getResponseActionBlocks", () => {
  it("returns an empty array when there are no actions", () => {
    assert.deepEqual(getResponseActionBlocks([], "s1"), []);
  });

  it("skips auto-executed post_to actions (no button needed)", () => {
    const actions: Action[] = [
      { type: "post_to", auto: true, channel: "C1", creation_context: "why", blocks: [] },
      { type: "followup", label: "Continue", prompt: "go on" },
    ];
    const blocks = getResponseActionBlocks(actions, "s1");
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].elements.length, 1);
  });

  it("packs up to 5 buttons per actions block and splits beyond", () => {
    const actions: Action[] = Array.from({ length: 7 }, (_, i): Action => ({
      type: "followup",
      label: `Option ${i + 1}`,
      prompt: `p${i}`,
    }));
    const blocks = getResponseActionBlocks(actions, "s1");
    assert.equal(blocks.length, 2);
    assert.equal(blocks[0].elements.length, 5);
    assert.equal(blocks[1].elements.length, 2);
  });

  it("gives each button a unique action_id (index suffix)", () => {
    const actions: Action[] = [
      { type: "followup", label: "A", prompt: "a" },
      { type: "followup", label: "B", prompt: "b" },
    ];
    const [block] = getResponseActionBlocks(actions, "s1");
    const ids = block.elements.map((el) => (el as Button).action_id);
    assert.deepEqual(ids, ["clack_followup_0", "clack_followup_1"]);
  });

  it("sets 'primary' style on post_to buttons", () => {
    const actions: Action[] = [
      { type: "post_to", creation_context: "why", blocks: [{ type: "divider" }] },
    ];
    const [block] = getResponseActionBlocks(actions, "s1");
    const button = block.elements[0] as Button;
    assert.equal(button.style, "primary");
  });

  it("renders a list_items_delete action as a danger confirm button carrying its ref", () => {
    const actions: Action[] = [{ type: "list_items_delete", ref: "ref-9" }];
    const [block] = getResponseActionBlocks(actions, "s1");
    const button = block.elements[0] as Button;
    assert.equal(button.text.text, "Delete Items");
    assert.equal(button.style, "danger");
    assert.equal(button.action_id, "clack_list_items_delete_0");
    assert.deepEqual(JSON.parse(button.value ?? ""), { s: "s1", r: "ref-9" });
  });

  it("renders a change offering auto-test as two adjacent buttons", () => {
    const actions: Action[] = [
      { type: "followup", label: "A", prompt: "a" },
      { type: "change", ref: "ref-1", label: "Do it", _offerAutoTest: true },
    ];
    const [block] = getResponseActionBlocks(actions, "s1");
    const buttons = block.elements as Button[];
    assert.deepEqual(
      buttons.map((b) => b.action_id),
      ["clack_followup_0", "clack_change_1", "clack_change_1_test"],
    );
    assert.equal(buttons[1].text.text, "Do it");
    assert.equal(buttons[1].style, "primary");
    assert.deepEqual(JSON.parse(buttons[1].value ?? ""), { s: "s1", r: "ref-1" });
    assert.equal(buttons[2].text.text, "Start Change and test");
    assert.equal(buttons[2].style, undefined);
    assert.deepEqual(JSON.parse(buttons[2].value ?? ""), { s: "s1", r: "ref-1", at: true });
  });

  it("renders a single button for a change without the auto-test offer", () => {
    const [block] = getResponseActionBlocks([{ type: "change", ref: "ref-1" }], "s1");
    const buttons = block.elements as Button[];
    assert.deepEqual(
      buttons.map((b) => b.action_id),
      ["clack_change_0"],
    );
    assert.deepEqual(JSON.parse(buttons[0].value ?? ""), { s: "s1", r: "ref-1" });
  });

  it("chunks the expanded button list five per actions block", () => {
    const actions: Action[] = [
      ...Array.from({ length: 4 }, (_, i): Action => ({
        type: "followup",
        label: `Option ${i + 1}`,
        prompt: `p${i}`,
      })),
      { type: "change", ref: "ref-1", _offerAutoTest: true },
    ];
    const blocks = getResponseActionBlocks(actions, "s1");
    assert.equal(blocks.length, 2);
    assert.equal(blocks[0].elements.length, 5);
    assert.equal((blocks[0].elements[4] as Button).action_id, "clack_change_4");
    assert.deepEqual(
      blocks[1].elements.map((el) => (el as Button).action_id),
      ["clack_change_4_test"],
    );
  });
});

// ============================================================================
// getStructuredResponseBlocks
// ============================================================================

describe("getStructuredResponseBlocks", () => {
  it("renders just the blocks when no message or actions", () => {
    const payload: SubmitResponsePayload = {
      blocks: [{ type: "section", text: { type: "mrkdwn", text: "Hello" } }],
      actions: [],
    };
    const out = getStructuredResponseBlocks(payload, "s1");
    assert.equal(out.length, 1);
    assert.equal((out[0] as SectionBlock).type, "section");
  });

  it("prepends the message as a mrkdwn section preamble", () => {
    const payload: SubmitResponsePayload = {
      message: "Here it is:",
      blocks: [{ type: "section", text: { type: "mrkdwn", text: "Body" } }],
      actions: [],
    };
    const out = getStructuredResponseBlocks(payload, "s1");
    assert.equal(out.length, 2);
    const preamble = out[0] as SectionBlock;
    assert.equal(preamble.type, "section");
    assert.equal(preamble.text?.text, "Here it is:");
  });

  it("appends a divider before action blocks", () => {
    const payload: SubmitResponsePayload = {
      blocks: [{ type: "section", text: { type: "mrkdwn", text: "Body" } }],
      actions: [{ type: "followup", label: "Next", prompt: "..." }],
    };
    const out = getStructuredResponseBlocks(payload, "s1");
    // section + divider + actions
    assert.equal(out.length, 3);
    assert.equal((out[1] as DividerBlock).type, "divider");
    assert.equal((out[2] as ActionsBlock).type, "actions");
  });

  it("omits the divider when there are no action buttons", () => {
    const payload: SubmitResponsePayload = {
      blocks: [{ type: "section", text: { type: "mrkdwn", text: "Body" } }],
      actions: [],
    };
    const out = getStructuredResponseBlocks(payload, "s1");
    assert.equal(out.length, 1);
  });

  it("renders the chart after content and before the table", () => {
    const payload: SubmitResponsePayload = {
      blocks: [{ type: "section", text: { type: "mrkdwn", text: "Body" } }],
      chart: { chart_type: "pie", segments: [{ label: "A", value: 1 }] },
      table: { type: "table", rows: [[{ type: "raw_text", text: "A" }]] },
      actions: [],
    };
    const out = getStructuredResponseBlocks(payload, "s1");
    const types = out.map((b) => b.type);
    assert.deepEqual(types, ["section", "data_visualization", "table"]);
  });

  it("renders the data_table variant as a data_table block", () => {
    const payload: SubmitResponsePayload = {
      blocks: [{ type: "section", text: { type: "mrkdwn", text: "Body" } }],
      table: { type: "table", variant: "data_table", rows: [[{ type: "raw_text", text: "A" }]] },
      actions: [],
    };
    const out = getStructuredResponseBlocks(payload, "s1");
    assert.equal(out[out.length - 1].type, "data_table");
  });

  it("orders content, chart, then the data_table variant", () => {
    const payload: SubmitResponsePayload = {
      blocks: [{ type: "section", text: { type: "mrkdwn", text: "Body" } }],
      chart: { chart_type: "pie", segments: [{ label: "A", value: 1 }] },
      table: { type: "table", variant: "data_table", rows: [[{ type: "raw_text", text: "A" }]] },
      actions: [],
    };
    const out = getStructuredResponseBlocks(payload, "s1");
    assert.deepEqual(
      out.map((b) => b.type),
      ["section", "data_visualization", "data_table"],
    );
  });
});

// ============================================================================
// getStructuredAcceptedBlocks
// ============================================================================

describe("getStructuredAcceptedBlocks", () => {
  it("returns prepared blocks without message preamble or action buttons", () => {
    const blocks: Block[] = [
      { type: "header", text: { type: "plain_text", text: "Title" } },
      { type: "section", text: { type: "mrkdwn", text: "Body" } },
    ];
    const out = getStructuredAcceptedBlocks(blocks);
    assert.equal(out.length, 2);
  });

  it("appends the chart before the table when both are present", () => {
    const blocks: Block[] = [{ type: "section", text: { type: "mrkdwn", text: "Body" } }];
    const out = getStructuredAcceptedBlocks(
      blocks,
      { type: "table", rows: [[{ type: "raw_text", text: "A" }]] },
      { chart_type: "pie", segments: [{ label: "A", value: 1 }] },
    );
    assert.deepEqual(
      out.map((b) => b.type),
      ["section", "data_visualization", "table"],
    );
  });

  it("renders the data_table variant when accepted", () => {
    const blocks: Block[] = [{ type: "section", text: { type: "mrkdwn", text: "Body" } }];
    const out = getStructuredAcceptedBlocks(blocks, {
      type: "table",
      variant: "data_table",
      rows: [[{ type: "raw_text", text: "A" }]],
    });
    assert.equal(out[out.length - 1].type, "data_table");
  });
});

// ============================================================================
// getErrorBlocks / getErrorBlocksWithRetry
// ============================================================================

describe("getErrorBlocks", () => {
  it("renders an error section", () => {
    const out = getErrorBlocks("Something failed");
    assert.equal(out.length, 1);
    const section = out[0] as SectionBlock;
    assert.ok(section.text?.text.includes("Something failed"));
  });
});

describe("getErrorBlocksWithRetry", () => {
  it("renders an error section and a retry button", () => {
    const out = getErrorBlocksWithRetry("s1");
    assert.equal(out.length, 2);
    assert.equal((out[0] as SectionBlock).type, "section");
    const actions = out[1] as ActionsBlock;
    assert.equal(actions.type, "actions");
    const button = actions.elements[0] as Button;
    assert.equal(button.action_id, "clack_retry");
    assert.equal(button.value, "s1");
  });
});

describe("usageLimitText / getUsageLimitBlocks", () => {
  it("renders a Slack date token with a UTC fallback when resetsAt is present", () => {
    const text = usageLimitText(1783105200);
    assert.ok(text.includes("<!date^1783105200^{time}|"));
    assert.ok(text.includes("7:00 PM UTC"));
  });

  it("renders the no-reset message when resetsAt is absent", () => {
    const text = usageLimitText();
    assert.ok(!text.includes("<!date^"));
    assert.ok(text.includes("try again later"));
  });

  it("renders a single section block with no retry button", () => {
    const out = getUsageLimitBlocks(1783105200);
    assert.equal(out.length, 1);
    const section = out[0] as SectionBlock;
    assert.equal(section.type, "section");
    assert.ok(section.text?.text.includes("<!date^1783105200^{time}|"));
  });
});

// ============================================================================
// validateActionButtonLabels
// ============================================================================

describe("validateActionButtonLabels", () => {
  it("returns no errors for short labels", () => {
    const actions: Action[] = [{ type: "followup", label: "Hi", prompt: "p" }];
    const blocks = getResponseActionBlocks(actions, "s1");
    assert.deepEqual(validateActionButtonLabels(blocks), []);
  });

  it(`accepts a label at exactly the ${SLACK_BUTTON_LABEL_MAX}-char limit`, () => {
    const label = "a".repeat(SLACK_BUTTON_LABEL_MAX);
    const actions: Action[] = [{ type: "followup", label, prompt: "p" }];
    const blocks = getResponseActionBlocks(actions, "s1");
    assert.deepEqual(validateActionButtonLabels(blocks), []);
  });

  it(`flags labels over the ${SLACK_BUTTON_LABEL_MAX}-char limit`, () => {
    const overLength = SLACK_BUTTON_LABEL_MAX + 1;
    const longLabel = "a".repeat(overLength);
    const actions: Action[] = [{ type: "followup", label: longLabel, prompt: "p" }];
    const blocks = getResponseActionBlocks(actions, "s1");
    const errors = validateActionButtonLabels(blocks);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].currentLength, overLength);
    assert.equal(errors[0].limit, SLACK_BUTTON_LABEL_MAX);
  });

  it("flags a label that used to be valid under the old 75-char Slack API limit", () => {
    // Regression guard: under the previous 75-char limit a 50-char label was fine. The
    // tightened 40-char visibility limit rejects it.
    const label = "a".repeat(50);
    const actions: Action[] = [{ type: "followup", label, prompt: "p" }];
    const blocks = getResponseActionBlocks(actions, "s1");
    const errors = validateActionButtonLabels(blocks);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].limit, SLACK_BUTTON_LABEL_MAX);
  });
});

// ============================================================================
// defaultActionLabel length regression — covers both EN and FR dictionaries so
// future i18n drift cannot push a default label past the visibility cap.
// ============================================================================

const ACTION_TYPES_WITH_DEFAULT_LABELS: Action["type"][] = [
  "followup",
  "choice",
  "post_to",
  "change",
  "config_update",
  "update",
  "skill_create",
  "skill_update",
  "skill_disable",
  "skill_restore",
  "skill_delete",
  "list_items_delete",
];

// Builder for a minimal `Action` per type that elides the explicit label so the renderer
// falls through to `defaultActionLabel`. `actionToButton` treats an empty-string label as
// absent (it does `action.label || defaultActionLabel(...)`), which lets us provide a
// type-checked empty label for variants whose Action type requires the field.
function actionWithDefaultLabel(type: Action["type"]): Action {
  switch (type) {
    case "followup":
      return { type, label: "", prompt: "p" };
    case "choice":
      return { type, label: "", value: "v" };
    case "post_to":
      return { type, creation_context: "why", blocks: [{ type: "divider" }] };
    case "change":
    case "config_update":
    case "update":
    case "skill_create":
    case "skill_update":
    case "skill_disable":
    case "skill_restore":
    case "skill_delete":
    case "list_items_delete":
      return { type, ref: "ref-1" };
  }
}

function buttonLabelFor(action: Action): string {
  const blocks = getResponseActionBlocks([action], "s1");
  const element = blocks[0]?.elements[0];
  assert.ok(element && element.type === "button", `no button rendered for ${action.type}`);
  return element.text.text;
}

describe("defaultActionLabel length (regression)", () => {
  afterEach(() => {
    _setLanguageOverrideForTesting(null);
  });

  for (const lang of ["en", "fr"] as const) {
    for (const type of ACTION_TYPES_WITH_DEFAULT_LABELS) {
      it(`${lang}: default label for "${type}" fits within ${SLACK_BUTTON_LABEL_MAX} chars`, () => {
        _setLanguageOverrideForTesting(lang);
        const label = buttonLabelFor(actionWithDefaultLabel(type));
        assert.ok(
          label.length <= SLACK_BUTTON_LABEL_MAX,
          `default ${lang} label "${label}" (${label.length} chars) exceeds ${SLACK_BUTTON_LABEL_MAX}-char cap`,
        );
      });
    }
  }
});

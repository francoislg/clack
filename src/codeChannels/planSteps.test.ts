import { describe, expect, it } from "vitest";
import { t } from "../i18n/t.js";
import { parsePlanSteps, planStepsView, unresolvedPlanCommentLines } from "./planSteps.js";

describe("parsePlanSteps", () => {
  it("keeps numbered and bulleted lines with their marker stripped", () => {
    const plan = [
      "# Plan",
      "Some intro.",
      "1. Read the parser",
      "  2) Fix the bug",
      "- Add a test",
      "* Push",
      "**Bold line**",
      "-",
    ].join("\n");

    expect(parsePlanSteps(plan)).toEqual(["Read the parser", "Fix the bug", "Add a test", "Push"]);
  });

  it("returns no steps for a plan without list lines", () => {
    expect(parsePlanSteps("Just do it.")).toEqual([]);
  });

  it("keeps at most 20 steps", () => {
    const plan = Array.from({ length: 30 }, (_, i) => `${i + 1}. Step ${i + 1}`).join("\n");

    const steps = parsePlanSteps(plan);

    expect(steps).toHaveLength(20);
    expect(steps[19]).toBe("Step 20");
  });
});

describe("planStepsView", () => {
  it("lists each step with Do next and Skip buttons carrying the channel and index", () => {
    const view = planStepsView("C_CODE", ["Read", "Fix"]);

    expect(view).toEqual({
      type: "block_kit",
      view_key: "plan-steps",
      name: t("codeChannels.plan_steps_view"),
      blocks: [0, 1].flatMap((i) => [
        {
          type: "section",
          block_id: `plan_step_${i}`,
          text: { type: "plain_text", text: `${i + 1}. ${["Read", "Fix"][i]}` },
        },
        {
          type: "actions",
          block_id: `plan_step_actions_${i}`,
          elements: [
            {
              type: "button",
              action_id: "code_channel_step_next",
              text: { type: "plain_text", text: t("codeChannels.step_next") },
              value: JSON.stringify({ c: "C_CODE", i }),
            },
            {
              type: "button",
              action_id: "code_channel_step_skip",
              text: { type: "plain_text", text: t("codeChannels.step_skip") },
              value: JSON.stringify({ c: "C_CODE", i }),
            },
          ],
        },
      ]),
    });
  });

  it("stays within Slack's block count and section text limits", () => {
    const steps = Array.from({ length: 25 }, () => "x".repeat(5000));

    const view = planStepsView("C_CODE", steps);

    const blocks = (view.type === "block_kit" && view.blocks) || [];
    const sectionTexts = blocks.flatMap((block) =>
      block.type === "section" && "text" in block && typeof block.text === "object"
        ? [block.text.text]
        : [],
    );
    expect(blocks.length).toBeLessThanOrEqual(100);
    expect(sectionTexts).toHaveLength(20);
    expect(Math.max(...sectionTexts.map((text) => text.length))).toBeLessThanOrEqual(3000);
  });
});

describe("unresolvedPlanCommentLines", () => {
  it("quotes each unresolved thread with its comment and replies", () => {
    const lines = unresolvedPlanCommentLines([
      {
        quoted_text: "Fix the bug",
        text: "Which bug?",
        replies: [{ text: "The login one" }, { text: "" }],
      },
      { quoted_text: "Push", text: "Done", is_resolved: true },
      { text: "No anchor" },
    ]);

    expect(lines).toEqual(['"Fix the bug": Which bug? / The login one', '"": No anchor']);
  });
});

import { describe, expect, it } from "vitest";
import { parsePlanSteps, unresolvedPlanCommentLines } from "./planSteps.js";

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

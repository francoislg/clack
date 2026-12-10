import { describe, expect, it } from "vitest";
import { canvasSafePlanMarkdown, PLAN_WRITING_GUIDE } from "./planMarkdown.js";

describe("canvasSafePlanMarkdown", () => {
  it("moves a fence under a bulleted item out of the list", () => {
    expect(canvasSafePlanMarkdown("- step\n  ```ts\n  const a = 1;\n  ```\n- next")).toBe(
      "- step\n\n```ts\nconst a = 1;\n```\n\n- next",
    );
  });

  it("keeps the language tag on the extracted fence", () => {
    const result = canvasSafePlanMarkdown("- step\n  ```python\n  x = 1\n  ```");
    expect(result).toBe("- step\n\n```python\nx = 1\n```");
  });

  it("moves a fence under an ordered item", () => {
    expect(canvasSafePlanMarkdown("1. step\n   ```\n   run\n   ```")).toBe(
      "1. step\n\n```\nrun\n```",
    );
  });

  it("moves a fence under a nested item", () => {
    expect(canvasSafePlanMarkdown("- top\n  - sub\n    ```\n    code\n    ```")).toBe(
      "- top\n  - sub\n\n```\ncode\n```",
    );
  });

  it("moves a tilde fence", () => {
    expect(canvasSafePlanMarkdown("- step\n  ~~~\n  code\n  ~~~")).toBe("- step\n\n~~~\ncode\n~~~");
  });

  it("returns a column-0 fence after a list unchanged", () => {
    const input = "- step\n```\ncode\n```\n- next";
    expect(canvasSafePlanMarkdown(input)).toBe(input);
  });

  it("separates a following paragraph by one blank line", () => {
    expect(canvasSafePlanMarkdown("- step\n  ```\n  code\n  ```\nAfter.")).toBe(
      "- step\n\n```\ncode\n```\n\nAfter.",
    );
  });

  it("does not double a blank line already before the paragraph", () => {
    expect(canvasSafePlanMarkdown("- step\n\n  ```\n  code\n  ```\n\nAfter.")).toBe(
      "- step\n\n```\ncode\n```\n\nAfter.",
    );
  });

  it("keeps the items of an ordered list resuming after an extracted block", () => {
    expect(canvasSafePlanMarkdown("1. a\n   ```\n   x\n   ```\n2. b")).toBe(
      "1. a\n\n```\nx\n```\n\n2. b",
    );
  });

  it("returns markdown with no fence in a list unchanged", () => {
    const input = "# Plan\n\n- one\n- two\n\nText.";
    expect(canvasSafePlanMarkdown(input)).toBe(input);
  });

  it("extracts to the end of the document when a fence in a list never closes", () => {
    const input = "- step\n  ```\n  code\n## Technical details\nmore";
    expect(canvasSafePlanMarkdown(input)).toBe("- step\n\n```\ncode\n## Technical details\nmore");
  });

  it("does not read list items inside a fence outside a list", () => {
    const input = "Intro.\n\n  ```\n  - not a list\n    code\n  ```\n\nEnd.";
    expect(canvasSafePlanMarkdown(input)).toBe(input);
  });
});

describe("PLAN_WRITING_GUIDE", () => {
  it("lists the plan parts in order", () => {
    const parts = [
      "Summary:",
      "<@USER_ID>",
      "Conversation:",
      '"What will change"',
      '"Technical details"',
    ];
    const indexes = parts.map((part) => PLAN_WRITING_GUIDE.indexOf(part));
    expect(indexes[0]).toBeGreaterThanOrEqual(0);
    for (let k = 1; k < indexes.length; k++) {
      expect(indexes[k]).toBeGreaterThan(indexes[k - 1]);
    }
  });

  it("states the formatting and attribution rules", () => {
    expect(PLAN_WRITING_GUIDE).toContain("Never put a fenced code block inside a list item");
    expect(PLAN_WRITING_GUIDE).toContain("name the plugin in plain text");
    expect(PLAN_WRITING_GUIDE).toContain("never invent one");
  });
});

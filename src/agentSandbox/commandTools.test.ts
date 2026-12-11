import { describe, expect, it } from "vitest";
import { COMMAND_TOOL_MATCHER, isCommandTool } from "./commandTools.js";

describe("command tools", () => {
  it("matches Bash and Monitor in one PreToolUse matcher", () => {
    expect(COMMAND_TOOL_MATCHER).toBe("Bash|Monitor");
  });

  it("recognizes only the command tools", () => {
    expect(isCommandTool("Bash")).toBe(true);
    expect(isCommandTool("Monitor")).toBe(true);
    expect(isCommandTool("Read")).toBe(false);
    expect(isCommandTool("bash")).toBe(false);
  });
});

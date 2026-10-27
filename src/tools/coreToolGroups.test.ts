import { describe, it, expect } from "vitest";
import {
  CORE_TOOL_GROUPS,
  coreGroupOfTool,
  coreGroupPublicName,
  coreGroupServerName,
  coreToolFullName,
} from "./coreToolGroups.js";

describe("CORE_TOOL_GROUPS", () => {
  it("lists every tool in exactly one group", () => {
    const all = CORE_TOOL_GROUPS.flatMap((group) => group.tools);
    expect(new Set(all).size).toBe(all.length);
  });

  it("holds the seven groups with unique keys", () => {
    expect(CORE_TOOL_GROUPS.map((group) => group.key)).toEqual([
      "scheduling",
      "admin",
      "auto-respond",
      "investigations",
      "skills-authoring",
      "slack-files",
      "history",
    ]);
  });

  it("names every tool of a group in its description", () => {
    for (const group of CORE_TOOL_GROUPS) {
      for (const toolName of group.tools) {
        expect(group.description).toContain(toolName);
      }
    }
  });
});

describe("coreGroupOfTool", () => {
  it("returns the group key of a grouped tool", () => {
    for (const group of CORE_TOOL_GROUPS) {
      for (const toolName of group.tools) {
        expect(coreGroupOfTool(toolName)).toBe(group.key);
      }
    }
  });

  it("returns undefined for an inline tool", () => {
    expect(coreGroupOfTool("submit_response")).toBeUndefined();
    expect(coreGroupOfTool("list_repositories")).toBeUndefined();
  });
});

describe("core group names", () => {
  it("builds the public and server names", () => {
    expect(coreGroupPublicName("admin")).toBe("clack:admin");
    expect(coreGroupServerName("admin")).toBe("clack_admin");
  });

  it("builds the full MCP name of grouped and inline tools", () => {
    expect(coreToolFullName("create_scheduled_message")).toBe(
      "mcp__clack_scheduling__create_scheduled_message",
    );
    expect(coreToolFullName("list_repositories")).toBe("mcp__clack__list_repositories");
  });
});

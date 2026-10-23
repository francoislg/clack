import { describe, expect, it } from "vitest";
import { pluginMcpToolName } from "./mcpToolName.js";

describe("pluginMcpToolName", () => {
  it("names a tool on the plugin's default server", () => {
    expect(pluginMcpToolName("google", undefined, "search_drive")).toBe(
      "mcp__google__search_drive",
    );
  });

  it("names a tool on an on-demand server", () => {
    expect(pluginMcpToolName("trivia", "management", "upsert_game")).toBe(
      "mcp__trivia_management__upsert_game",
    );
  });
});

import { describe, expect, it } from "vitest";
import { parseMcpToolName, pluginMcpToolName } from "./mcpToolName.js";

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

describe("parseMcpToolName", () => {
  it("splits a plain server and tool", () => {
    expect(parseMcpToolName("mcp__google__search_drive")).toEqual({
      server: "google",
      tool: "search_drive",
    });
  });

  it("keeps a single underscore in the server name", () => {
    expect(parseMcpToolName("mcp__trivia_management__upsert_game")).toEqual({
      server: "trivia_management",
      tool: "upsert_game",
    });
  });

  it("keeps a double underscore in the tool name", () => {
    expect(parseMcpToolName("mcp__clack__a__b")).toEqual({ server: "clack", tool: "a__b" });
  });

  it("returns null for a non-MCP name", () => {
    expect(parseMcpToolName("Read")).toBeNull();
  });
});

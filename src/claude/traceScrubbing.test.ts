import { describe, it, expect, vi, beforeEach } from "vitest";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { handleQueryError, recordTraceEntry } from "./index.js";
import { redactArgs } from "./messageParser.js";
import { scrub } from "../secretRedaction.js";
import { logger } from "../logger.js";
import { stub } from "../testStubs.js";

vi.mock("../secretRedaction.js", () => ({ scrub: vi.fn(), scrubDeep: vi.fn() }));
vi.mock("./messageParser.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./messageParser.js")>();
  return { ...actual, redactArgs: vi.fn() };
});

beforeEach(() => {
  vi.mocked(scrub)
    .mockReset()
    .mockImplementation((text) => `scrubbed(${text})`);
  vi.mocked(redactArgs).mockReset();
});

describe("recordTraceEntry", () => {
  it("scrubs the full result text before truncating it", () => {
    const result = `${"r".repeat(995)}tok_secret_value`;
    const message = stub<SDKMessage>({ type: "result", subtype: "success", result });

    const entry = recordTraceEntry(message, { toolUses: [] }, new Map());

    expect(scrub).toHaveBeenCalledWith(result);
    expect(entry.content).toBe(`scrubbed(${result})`.substring(0, 1000));
  });

  it("scrubs each assistant text block before truncating it", () => {
    const text = `${"t".repeat(495)}tok_secret_value`;
    const message = stub<SDKMessage>({
      type: "assistant",
      message: { content: [{ type: "text", text }] },
    });

    recordTraceEntry(message, { toolUses: [] }, new Map());

    expect(scrub).toHaveBeenCalledWith(text);
  });

  it("records the first tool call's args through redactArgs with its declared redaction", () => {
    const redaction = { args: ["value"] };
    const redacted = { value: "[redacted]" };
    vi.mocked(redactArgs).mockReturnValue(redacted);
    const message = stub<SDKMessage>({ type: "assistant", message: { content: [] } });

    const entry = recordTraceEntry(
      message,
      { toolUses: [{ name: "mcp__clack_admin__admin_set_env", args: { value: "v" } }] },
      new Map([["mcp__clack_admin__admin_set_env", redaction]]),
    );

    expect(redactArgs).toHaveBeenCalledWith({ value: "v" }, redaction);
    expect(entry.toolCall?.args).toBe(redacted);
  });
});

describe("handleQueryError", () => {
  it("scrubs the stderr output it logs and returns", () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    vi.spyOn(logger, "error").mockImplementation(() => {});

    const response = handleQueryError(new Error("boom"), "sess", [], "raw stderr", []);

    expect(scrub).toHaveBeenCalledWith("raw stderr");
    expect(response.stderrOutput).toBe("scrubbed(raw stderr)");
    expect(warn).toHaveBeenCalledWith("Claude stderr output:\nscrubbed(raw stderr)");
  });
});

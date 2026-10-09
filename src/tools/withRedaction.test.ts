import { describe, it, expect } from "vitest";
import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { withRedaction } from "./withRedaction.js";

describe("withRedaction", () => {
  it("returns the same definition carrying the declared redaction", () => {
    const definition = tool("sample_tool", "Sample.", { value: z.string() }, async () => ({
      content: [],
    }));

    const result = withRedaction(definition, { args: ["value"], result: true });

    expect(result).toBe(definition);
    expect(result.name).toBe("sample_tool");
    expect(result.redact).toEqual({ args: ["value"], result: true });
  });
});

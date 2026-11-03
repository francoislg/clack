import { describe, it, expect, vi } from "vitest";
import { z } from "zod";
import { createRememberTool, type RememberToolResult } from "./remember.js";
import type { MemoryEntry } from "../../memoryRegistry.js";

interface ToolResult {
  content: { type: string; text?: string }[];
  isError?: boolean;
}

const rememberPayloadSchema: z.ZodType<RememberToolResult> = z.object({
  ok: z.literal(true),
  id: z.string(),
  updatedAt: z.string(),
  replaced: z.object({ previousWhatLength: z.number(), newWhatLength: z.number() }).optional(),
  warning: z.string().optional(),
  sections: z
    .array(z.object({ name: z.string(), action: z.enum(["replaced", "appended", "removed"]) }))
    .optional(),
});

const errorPayloadSchema = z.object({ error: z.string() });

async function invoke<A>(
  tool: { handler: (args: A, extra?: never) => Promise<ToolResult> },
  args: A,
): Promise<ToolResult> {
  return tool.handler(args);
}

function makeEntry(what: string): MemoryEntry {
  return {
    id: "note:a",
    what,
    why: "b",
    references: [],
    linkedMemories: [],
    createdAt: "t0",
    updatedAt: "t1",
  };
}

function baseArgs(what: string | undefined) {
  return {
    id: "note:a",
    what,
    why: undefined,
    staleAfter: undefined,
    nextSteps: undefined,
    references: undefined,
    linkedMemories: undefined,
    sections: undefined,
    removeSections: undefined,
  };
}

function payloadOf(result: ToolResult): z.infer<typeof rememberPayloadSchema> {
  return rememberPayloadSchema.parse(JSON.parse(result.content[0].text ?? "{}"));
}

function errorOf(result: ToolResult): string {
  expect(result.isError).toBe(true);
  return errorPayloadSchema.parse(JSON.parse(result.content[0].text ?? "{}")).error;
}

describe("remember tool", () => {
  it("calls rememberCore with the args and reports id + updatedAt", async () => {
    const entry = makeEntry("a");
    const rememberCore = vi.fn(async () => ({ entry, previous: undefined }));
    const result = await invoke(createRememberTool({ rememberCore }), {
      ...baseArgs("a"),
      why: "b",
    });
    expect(rememberCore).toHaveBeenCalledWith(
      expect.objectContaining({ id: "note:a", what: "a", why: "b" }),
    );
    expect(payloadOf(result)).toEqual({ ok: true, id: "note:a", updatedAt: "t1" });
  });

  it("forwards linkedMemories to rememberCore", async () => {
    const entry: MemoryEntry = {
      ...makeEntry("a"),
      linkedMemories: [{ id: "sentry:1", reason: "root cause of" }],
    };
    const rememberCore = vi.fn(async () => ({ entry, previous: undefined }));
    await invoke(createRememberTool({ rememberCore }), {
      ...baseArgs("a"),
      why: "b",
      linkedMemories: [{ id: "sentry:1", reason: "root cause of" }],
    });
    expect(rememberCore).toHaveBeenCalledWith(
      expect.objectContaining({
        linkedMemories: [{ id: "sentry:1", reason: "root cause of" }],
      }),
    );
  });

  it("echoes replaced lengths when overwriting an existing what", async () => {
    const rememberCore = vi.fn(async () => ({
      entry: makeEntry("x".repeat(2800)),
      previous: makeEntry("y".repeat(3000)),
    }));
    const result = await invoke(createRememberTool({ rememberCore }), baseArgs("x".repeat(2800)));
    const payload = payloadOf(result);
    expect(payload.replaced).toEqual({ previousWhatLength: 3000, newWhatLength: 2800 });
    expect(payload.warning).toBeUndefined();
  });

  it("warns on a drastic shrink of a large what", async () => {
    const rememberCore = vi.fn(async () => ({
      entry: makeEntry("x".repeat(90)),
      previous: makeEntry("y".repeat(3000)),
    }));
    const result = await invoke(createRememberTool({ rememberCore }), baseArgs("x".repeat(90)));
    const payload = payloadOf(result);
    expect(payload.ok).toBe(true);
    expect(payload.replaced).toEqual({ previousWhatLength: 3000, newWhatLength: 90 });
    expect(payload.warning).toMatch(/living document/);
  });

  it("never warns when the previous what is small", async () => {
    const rememberCore = vi.fn(async () => ({
      entry: makeEntry("x".repeat(20)),
      previous: makeEntry("y".repeat(120)),
    }));
    const result = await invoke(createRememberTool({ rememberCore }), baseArgs("x".repeat(20)));
    const payload = payloadOf(result);
    expect(payload.replaced).toEqual({ previousWhatLength: 120, newWhatLength: 20 });
    expect(payload.warning).toBeUndefined();
  });

  it("does not warn at the 500-char floor boundary", async () => {
    const rememberCore = vi.fn(async () => ({
      entry: makeEntry("x".repeat(100)),
      previous: makeEntry("y".repeat(500)),
    }));
    const result = await invoke(createRememberTool({ rememberCore }), baseArgs("x".repeat(100)));
    expect(payloadOf(result).warning).toBeUndefined();
  });

  it("does not warn at exactly 25% of the previous length", async () => {
    const rememberCore = vi.fn(async () => ({
      entry: makeEntry("x".repeat(250)),
      previous: makeEntry("y".repeat(1000)),
    }));
    const result = await invoke(createRememberTool({ rememberCore }), baseArgs("x".repeat(250)));
    expect(payloadOf(result).warning).toBeUndefined();
  });

  it("reports no replaced info on first create", async () => {
    const rememberCore = vi.fn(async () => ({
      entry: makeEntry("brand new"),
      previous: undefined,
    }));
    const result = await invoke(createRememberTool({ rememberCore }), baseArgs("brand new"));
    const payload = payloadOf(result);
    expect(payload.replaced).toBeUndefined();
    expect(payload.warning).toBeUndefined();
  });

  it("reports no replaced info when what is omitted (omit keeps prior value)", async () => {
    const rememberCore = vi.fn(async () => ({
      entry: makeEntry("y".repeat(3000)),
      previous: makeEntry("y".repeat(3000)),
    }));
    const result = await invoke(createRememberTool({ rememberCore }), {
      ...baseArgs(undefined),
      nextSteps: "follow up",
    });
    const payload = payloadOf(result);
    expect(payload.replaced).toBeUndefined();
    expect(payload.warning).toBeUndefined();
  });

  it("forwards sections and removeSections to rememberCore", async () => {
    const rememberCore = vi.fn(async () => ({ entry: makeEntry("a"), previous: undefined }));
    await invoke(createRememberTool({ rememberCore }), {
      ...baseArgs(undefined),
      sections: [{ name: "Quirks", body: "- a" }],
      removeSections: ["Legacy"],
    });
    expect(rememberCore).toHaveBeenCalledWith(
      expect.objectContaining({
        sections: [{ name: "Quirks", body: "- a" }],
        removeSections: ["Legacy"],
      }),
    );
  });

  it("rejects what combined with sections", async () => {
    const rememberCore = vi.fn(async () => ({ entry: makeEntry("a"), previous: undefined }));
    const result = await invoke(createRememberTool({ rememberCore }), {
      ...baseArgs("a"),
      sections: [{ name: "Quirks", body: "- a" }],
    });
    expect(errorOf(result)).toMatch(/not both/);
    expect(rememberCore).not.toHaveBeenCalled();
  });

  it("rejects what combined with removeSections", async () => {
    const rememberCore = vi.fn(async () => ({ entry: makeEntry("a"), previous: undefined }));
    const result = await invoke(createRememberTool({ rememberCore }), {
      ...baseArgs("a"),
      removeSections: ["X"],
    });
    expect(errorOf(result)).toMatch(/not both/);
    expect(rememberCore).not.toHaveBeenCalled();
  });

  it.each([
    ["a blank section name", { sections: [{ name: "  ", body: "b" }] }],
    ["a section name with a newline", { sections: [{ name: "Quirks\n## Ports", body: "b" }] }],
    ["a blank removeSections name", { removeSections: [" "] }],
  ])("rejects %s", async (_label, updates) => {
    const rememberCore = vi.fn(async () => ({ entry: makeEntry("a"), previous: undefined }));
    const result = await invoke(createRememberTool({ rememberCore }), {
      ...baseArgs(undefined),
      ...updates,
    });
    expect(errorOf(result)).toMatch(/Section name/);
    expect(rememberCore).not.toHaveBeenCalled();
  });

  it("rejects a section body that contains another top-level heading", async () => {
    const rememberCore = vi.fn(async () => ({ entry: makeEntry("a"), previous: undefined }));
    const result = await invoke(createRememberTool({ rememberCore }), {
      ...baseArgs(undefined),
      sections: [{ name: "Quirks", body: "- a\n## Ports\n- 3000" }],
    });
    expect(errorOf(result)).toContain("## Ports");
    expect(rememberCore).not.toHaveBeenCalled();
  });

  it("accepts a body that leads with the section's own heading and forwards it unchanged", async () => {
    const rememberCore = vi.fn(async () => ({ entry: makeEntry("a"), previous: undefined }));
    const result = await invoke(createRememberTool({ rememberCore }), {
      ...baseArgs(undefined),
      sections: [{ name: "Quirks", body: "## quirks\n- a" }],
    });
    expect(result.isError).toBeUndefined();
    expect(rememberCore).toHaveBeenCalledWith(
      expect.objectContaining({ sections: [{ name: "Quirks", body: "## quirks\n- a" }] }),
    );
  });

  it("ignores a top-level heading inside a code fence", async () => {
    const rememberCore = vi.fn(async () => ({ entry: makeEntry("a"), previous: undefined }));
    const result = await invoke(createRememberTool({ rememberCore }), {
      ...baseArgs(undefined),
      sections: [{ name: "Quirks", body: "- a\n```\n## Ports\n```\n- b" }],
    });
    expect(result.isError).toBeUndefined();
    expect(rememberCore).toHaveBeenCalled();
  });

  it("reports the section actions without a warning", async () => {
    const actions = [
      { name: "Quirks", action: "replaced" as const },
      { name: "Docs", action: "appended" as const },
      { name: "Legacy", action: "removed" as const },
    ];
    const rememberCore = vi.fn(async () => ({
      entry: makeEntry("a"),
      previous: makeEntry("b"),
      sectionUpdate: { actions, missing: [] },
    }));
    const result = await invoke(createRememberTool({ rememberCore }), {
      ...baseArgs(undefined),
      sections: [
        { name: "Quirks", body: "- a" },
        { name: "Docs", body: "- d" },
      ],
      removeSections: ["Legacy"],
    });
    const payload = payloadOf(result);
    expect(payload.sections).toEqual(actions);
    expect(payload.warning).toBeUndefined();
  });

  it("warns about sections that were not found to remove", async () => {
    const rememberCore = vi.fn(async () => ({
      entry: makeEntry("a"),
      previous: makeEntry("a"),
      sectionUpdate: { actions: [], missing: ["Legacy"] },
    }));
    const result = await invoke(createRememberTool({ rememberCore }), {
      ...baseArgs(undefined),
      removeSections: ["Legacy"],
    });
    expect(payloadOf(result).warning).toContain("Legacy");
  });

  it("reports no replaced info or shrink warning for a section removal", async () => {
    const rememberCore = vi.fn(async () => ({
      entry: makeEntry("x".repeat(100)),
      previous: makeEntry("y".repeat(3000)),
      sectionUpdate: { actions: [{ name: "Big", action: "removed" as const }], missing: [] },
    }));
    const result = await invoke(createRememberTool({ rememberCore }), {
      ...baseArgs(undefined),
      removeSections: ["Big"],
    });
    const payload = payloadOf(result);
    expect(payload.replaced).toBeUndefined();
    expect(payload.warning).toBeUndefined();
  });
});

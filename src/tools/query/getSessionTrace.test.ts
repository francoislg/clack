import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseToolResult } from "../testToolResult.js";
import assert from "node:assert/strict";
import { createGetSessionTraceTool, type GetSessionTraceDeps } from "./getSessionTrace.js";
import type { QueryToolContext } from "../types.js";
import { stub } from "../../testStubs.js";
import { scrub, scrubDeep } from "../../secretRedaction.js";

vi.mock("../../secretRedaction.js", () => ({ scrub: vi.fn(), scrubDeep: vi.fn() }));

beforeEach(() => {
  vi.mocked(scrub)
    .mockReset()
    .mockImplementation((text) => text);
  vi.mocked(scrubDeep)
    .mockReset()
    .mockImplementation((value) => value);
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

interface TestCtx {
  mode: "query";
  userId: string;
  role: QueryToolContext["role"];
}

function makeCtx(): TestCtx {
  return {
    mode: "query",
    userId: "U123",
    role: "admin",
  };
}

function makeDeps(overrides: Partial<GetSessionTraceDeps> = {}): GetSessionTraceDeps {
  return {
    getSession: vi.fn(async () => null) as GetSessionTraceDeps["getSession"],
    getActiveChange: vi.fn(() => undefined) as GetSessionTraceDeps["getActiveChange"],
    getRepositoriesDir: () => "/repos",
    readFile: vi.fn(async () => "") as GetSessionTraceDeps["readFile"],
    getClaudeConfigDir: () => "/home/test/.claude",
    ...overrides,
  };
}

function callTool(
  ctx: TestCtx,
  deps: GetSessionTraceDeps,
  args: { sessionId: string; verbose?: boolean; source?: "qa" | "change" },
) {
  const toolDef = createGetSessionTraceTool(stub<QueryToolContext>(ctx), deps);
  return toolDef.handler(
    { sessionId: args.sessionId, verbose: args.verbose, source: args.source },
    { sessionId: "test" },
  );
}

interface JsonlEntry {
  type: string;
  subtype?: string;
  message?: {
    content:
      | string
      | Array<{ type: string; name?: string; text?: string; input?: { [key: string]: string } }>;
  };
  timestamp?: string;
  result?: string;
}

function makeJsonlContent(entries: JsonlEntry[]): string {
  return entries.map((e) => JSON.stringify(e)).join("\n");
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("get_session_trace", () => {
  it("returns error when session not found", async () => {
    const deps = makeDeps();
    const result = await callTool(makeCtx(), deps, { sessionId: "nonexistent" });

    const parsed = parseToolResult(result);
    assert.ok(parsed.error.includes("not found"));
  });

  it("returns error when no sdkSessionId on session", async () => {
    const getSession: GetSessionTraceDeps["getSession"] = async () => ({
      sessionId: "test-session",
      channelId: "C1",
      messageTs: "1.0",
      threadTs: "1.0",
      userId: "U1",
      trigger: { type: "mentions" as const, userId: "U1", messageTs: "1.0", messageText: "q" },
      messages: [],
      threadContext: [],
      errors: [],
      lastActivity: Date.now(),
      createdAt: Date.now(),
    });
    const deps = makeDeps({ getSession });

    const result = await callTool(makeCtx(), deps, { sessionId: "test-session" });

    const parsed = parseToolResult(result);
    assert.ok(parsed.error.includes("No SDK session ID"));
  });

  it("returns trace for session with sdkSessionId", async () => {
    const jsonl = makeJsonlContent([
      { type: "user", message: { content: "hello" }, timestamp: "2026-01-01T00:00:00Z" },
      {
        type: "assistant",
        message: { content: [{ type: "tool_use", name: "Read", input: { file_path: "/foo.ts" } }] },
        timestamp: "2026-01-01T00:00:01Z",
      },
      { type: "result", subtype: "success", result: "done", timestamp: "2026-01-01T00:00:02Z" },
    ]);

    const getSession: GetSessionTraceDeps["getSession"] = async () => ({
      sessionId: "test-session",
      sdkSessionId: "sdk-uuid-123",
      channelId: "C1",
      messageTs: "1.0",
      threadTs: "1.0",
      userId: "U1",
      trigger: { type: "mentions" as const, userId: "U1", messageTs: "1.0", messageText: "q" },
      messages: [],
      threadContext: [],
      errors: [],
      lastActivity: Date.now(),
      createdAt: Date.now(),
    });
    const deps = makeDeps({
      getSession,
      readFile: vi.fn(async () => jsonl) as GetSessionTraceDeps["readFile"],
    });

    const result = await callTool(makeCtx(), deps, { sessionId: "test-session" });
    const parsed = parseToolResult(result);

    assert.equal(parsed.sdkSessionId, "sdk-uuid-123");
    assert.equal(parsed.totalMessages, 3);
    assert.equal(parsed.trace[1].toolName, "Read");
  });

  it("returns change execution trace when source is 'change'", async () => {
    const jsonl = makeJsonlContent([
      { type: "assistant", message: { content: [{ type: "text", text: "implementing..." }] } },
    ]);

    const getSession: GetSessionTraceDeps["getSession"] = async () => ({
      sessionId: "test-session",
      sdkSessionId: "qa-uuid",
      channelId: "C1",
      messageTs: "1.0",
      threadTs: "1.0",
      userId: "U1",
      trigger: { type: "mentions" as const, userId: "U1", messageTs: "1.0", messageText: "q" },
      messages: [],
      threadContext: [],
      errors: [],
      lastActivity: Date.now(),
      createdAt: Date.now(),
    });
    const getActiveChange: GetSessionTraceDeps["getActiveChange"] = () => ({
      sdkSessionId: "change-uuid-456",
      branch: "fix/test",
      repo: "test-repo",
      description: "test",
      status: "executing",
      startedAt: new Date(),
      lastActivityAt: new Date(),
    });
    const deps = makeDeps({
      getSession,
      getActiveChange,
      readFile: vi.fn(async () => jsonl) as GetSessionTraceDeps["readFile"],
    });

    const result = await callTool(makeCtx(), deps, { sessionId: "test-session", source: "change" });
    const parsed = parseToolResult(result);

    assert.equal(parsed.sdkSessionId, "change-uuid-456");
    assert.equal(parsed.source, "change");
  });

  it("returns error when SDK session file is missing", async () => {
    const getSession: GetSessionTraceDeps["getSession"] = async () => ({
      sessionId: "test-session",
      sdkSessionId: "sdk-uuid-gone",
      channelId: "C1",
      messageTs: "1.0",
      threadTs: "1.0",
      userId: "U1",
      trigger: { type: "mentions" as const, userId: "U1", messageTs: "1.0", messageText: "q" },
      messages: [],
      threadContext: [],
      errors: [],
      lastActivity: Date.now(),
      createdAt: Date.now(),
    });
    const readFile: GetSessionTraceDeps["readFile"] = async () => {
      throw new Error("ENOENT");
    };
    const deps = makeDeps({ getSession, readFile });

    const result = await callTool(makeCtx(), deps, { sessionId: "test-session" });
    const parsed = parseToolResult(result);

    assert.ok(parsed.error.includes("not found"));
  });

  it("includes tool args in verbose mode", async () => {
    const jsonl = makeJsonlContent([
      {
        type: "assistant",
        message: {
          content: [{ type: "tool_use", name: "Grep", input: { pattern: "foo", path: "/bar" } }],
        },
      },
    ]);

    const getSession: GetSessionTraceDeps["getSession"] = async () => ({
      sessionId: "test-session",
      sdkSessionId: "sdk-uuid-v",
      channelId: "C1",
      messageTs: "1.0",
      threadTs: "1.0",
      userId: "U1",
      trigger: { type: "mentions" as const, userId: "U1", messageTs: "1.0", messageText: "q" },
      messages: [],
      threadContext: [],
      errors: [],
      lastActivity: Date.now(),
      createdAt: Date.now(),
    });
    const deps = makeDeps({
      getSession,
      readFile: vi.fn(async () => jsonl) as GetSessionTraceDeps["readFile"],
    });

    const result = await callTool(makeCtx(), deps, { sessionId: "test-session", verbose: true });
    const parsed = parseToolResult(result);

    assert.deepEqual(parsed.trace[0].toolArgs, { pattern: "foo", path: "/bar" });
  });

  it("scrubs text, results and tool args before truncating them", async () => {
    const longText = `${"t".repeat(495)}tok_secret_value`;
    const jsonl = makeJsonlContent([
      {
        type: "assistant",
        message: {
          content: [
            { type: "tool_use", name: "Grep", input: { pattern: "tok_secret_value" } },
            { type: "text", text: longText },
          ],
        },
      },
      { type: "result", subtype: "success", result: "result tok_secret_value" },
    ]);
    vi.mocked(scrub).mockImplementation((text) =>
      text.replaceAll("tok_secret_value", "[redacted]"),
    );
    vi.mocked(scrubDeep).mockReturnValue({ pattern: "[redacted]" });
    const deps = makeDeps({
      getSession: async () =>
        stub<NonNullable<Awaited<ReturnType<GetSessionTraceDeps["getSession"]>>>>({
          sessionId: "test-session",
          sdkSessionId: "sdk-uuid-s",
        }),
      readFile: vi.fn(async () => jsonl) as GetSessionTraceDeps["readFile"],
    });

    const parsed = parseToolResult(
      await callTool(makeCtx(), deps, { sessionId: "test-session", verbose: true }),
    );

    expect(scrub).toHaveBeenCalledWith(longText);
    expect(scrubDeep).toHaveBeenCalledWith({ pattern: "tok_secret_value" });
    assert.deepEqual(parsed.trace[0].toolArgs, { pattern: "[redacted]" });
    assert.equal(parsed.trace[0].content, `${"t".repeat(495)}[reda`);
    assert.equal(parsed.trace[1].content, "result [redacted]");
  });

  it("skips lines that do not match the transcript shape and tool inputs that are not objects", async () => {
    const jsonl = [
      "not json",
      JSON.stringify({ type: 5 }),
      JSON.stringify("a string"),
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "tool_use", name: "Odd", input: "not an object" }] },
      }),
    ].join("\n");
    const deps = makeDeps({
      getSession: async () =>
        stub<NonNullable<Awaited<ReturnType<GetSessionTraceDeps["getSession"]>>>>({
          sessionId: "test-session",
          sdkSessionId: "sdk-uuid-s",
        }),
      readFile: vi.fn<GetSessionTraceDeps["readFile"]>(async () => jsonl),
    });

    const parsed = parseToolResult(
      await callTool(makeCtx(), deps, { sessionId: "test-session", verbose: true }),
    );

    assert.equal(parsed.totalMessages, 1);
    assert.deepEqual(parsed.trace[0], { type: "assistant" });
    expect(scrubDeep).not.toHaveBeenCalled();
  });

  it("hints about change trace when QA has no sdkSessionId but change does", async () => {
    const getSession: GetSessionTraceDeps["getSession"] = async () => ({
      sessionId: "test-session",
      channelId: "C1",
      messageTs: "1.0",
      threadTs: "1.0",
      userId: "U1",
      trigger: { type: "mentions" as const, userId: "U1", messageTs: "1.0", messageText: "q" },
      messages: [],
      threadContext: [],
      errors: [],
      lastActivity: Date.now(),
      createdAt: Date.now(),
    });
    const getActiveChange: GetSessionTraceDeps["getActiveChange"] = () => ({
      sdkSessionId: "change-uuid",
      branch: "fix/test",
      repo: "test-repo",
      description: "test",
      status: "executing",
      startedAt: new Date(),
      lastActivityAt: new Date(),
    });
    const deps = makeDeps({ getSession, getActiveChange });

    const result = await callTool(makeCtx(), deps, { sessionId: "test-session" });
    const parsed = parseToolResult(result);

    assert.ok(parsed.error.includes("change execution trace IS available"));
  });

  it("reads the JSONL under the injected Claude config dir", async () => {
    const getSession: GetSessionTraceDeps["getSession"] = async () => ({
      sessionId: "test-session",
      sdkSessionId: "sdk-uuid-dir",
      channelId: "C1",
      messageTs: "1.0",
      threadTs: "1.0",
      userId: "U1",
      trigger: { type: "mentions" as const, userId: "U1", messageTs: "1.0", messageText: "q" },
      messages: [],
      threadContext: [],
      errors: [],
      lastActivity: Date.now(),
      createdAt: Date.now(),
    });
    const readFile = vi.fn<GetSessionTraceDeps["readFile"]>(async () => "");
    const deps = makeDeps({
      getSession,
      readFile,
      getClaudeConfigDir: () => "/app/data/.claude",
    });

    await callTool(makeCtx(), deps, { sessionId: "test-session" });

    expect(readFile).toHaveBeenCalledWith(
      resolve("/app/data/.claude/projects/-repos/sdk-uuid-dir.jsonl"),
      "utf-8",
    );
  });

  it("names the project folder of a Windows cwd the way the SDK does", async () => {
    const readFile = vi.fn<GetSessionTraceDeps["readFile"]>(async () => "");
    const deps = makeDeps({
      getSession: async () => ({
        sessionId: "test-session",
        sdkSessionId: "sdk-uuid-win",
        channelId: "C1",
        messageTs: "1.0",
        threadTs: "1.0",
        userId: "U1",
        trigger: { type: "mentions" as const, userId: "U1", messageTs: "1.0", messageText: "q" },
        messages: [],
        threadContext: [],
        errors: [],
        lastActivity: Date.now(),
        createdAt: Date.now(),
      }),
      readFile,
      getClaudeConfigDir: () => "/cfg",
      getRepositoriesDir: () => "E:\\Clack\\data\\repositories",
    });

    await callTool(makeCtx(), deps, { sessionId: "test-session" });

    expect(readFile).toHaveBeenCalledWith(
      resolve("/cfg", "projects", "E--Clack-data-repositories", "sdk-uuid-win.jsonl"),
      "utf-8",
    );
  });
});

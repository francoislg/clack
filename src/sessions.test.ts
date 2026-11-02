import { describe, it, beforeEach, afterEach, vi } from "vitest";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  parseSessionId,
  hasErrors,
  createSession,
  updateSession,
  appendUserMessage,
  appendAssistantMessage,
  appendStagedIntents,
  getStagedIntent,
  consumeStagedIntent,
  getSession,
  getSessionPath,
  addSessionUsage,
  recordSessionAccessGrant,
  removeSessionConnectionGrant,
  recordMcpAttach,
  findSessionByThread,
  deleteSession,
  isReactionSession,
  updatePrivateConversation,
  addPrivateAttachedServer,
  removePrivateConversation,
  listSessionIds,
} from "./sessions.js";
import type { SessionContext, SessionAssistantMessage } from "./sessions.js";
import type { SessionUsage } from "./claude/usage.js";
import type { StagedIntent } from "./tools/types.js";
import type { AccessGrant } from "./accessGrants.js";

describe("parseSessionId", () => {
  it("parses a valid session ID into channelId, messageTs, and userId", () => {
    const result = parseSessionId("C0EXAMPLE01-1768338604-542809-U0EXAMPLE01-1768400009272");
    assert.deepEqual(result, {
      channelId: "C0EXAMPLE01",
      messageTs: "1768338604.542809",
      userId: "U0EXAMPLE01",
    });
  });

  it("handles different channel ID prefixes (C and G)", () => {
    const cResult = parseSessionId("C12345-1000000-111111-U12345-9999999");
    assert.ok(cResult);
    assert.equal(cResult.channelId, "C12345");

    const gResult = parseSessionId("G12345-1000000-111111-U12345-9999999");
    assert.ok(gResult);
    assert.equal(gResult.channelId, "G12345");
  });

  it("reconstructs messageTs with dot separator from hyphenated parts", () => {
    const result = parseSessionId("CABC123-1234567890-123456-UABC123-1700000000000");
    assert.ok(result);
    assert.equal(result.messageTs, "1234567890.123456");
  });

  it("returns null for malformed session IDs", () => {
    assert.equal(parseSessionId(""), null);
    assert.equal(parseSessionId("not-a-session-id"), null);
    assert.equal(parseSessionId("missing-parts"), null);
  });

  it("returns null when channel ID prefix is not C or G", () => {
    assert.equal(parseSessionId("X12345-1000000-111111-U12345-9999999"), null);
  });

  it("returns null when user ID prefix is not U", () => {
    assert.equal(parseSessionId("C12345-1000000-111111-X12345-9999999"), null);
  });

  it("returns null when timestamp segment is missing", () => {
    assert.equal(parseSessionId("C12345-U12345-9999999"), null);
  });
});

describe("hasErrors", () => {
  const baseSession: SessionContext = {
    sessionId: "test-session",
    channelId: "C123",
    messageTs: "1234.5678",
    threadTs: "1234.5678",
    userId: "U123",
    trigger: {
      type: "mentions",
      userId: "U123",
      messageTs: "1234.5678",
      messageText: "test question",
    },
    messages: [],
    threadContext: [],
    errors: [],
    lastActivity: Date.now(),
    createdAt: Date.now(),
  };

  it("returns false when errors array is empty", () => {
    assert.equal(hasErrors(baseSession), false);
  });

  it("returns true when there are errors", () => {
    const session = {
      ...baseSession,
      errors: [
        {
          timestamp: Date.now(),
          errorMessage: "something went wrong",
          conversationTrace: [],
        },
      ],
    };
    assert.equal(hasErrors(session), true);
  });

  it("returns true with multiple errors", () => {
    const session = {
      ...baseSession,
      errors: [
        {
          timestamp: Date.now(),
          errorMessage: "error 1",
          conversationTrace: [],
        },
        {
          timestamp: Date.now(),
          errorMessage: "error 2",
          conversationTrace: [],
        },
      ],
    };
    assert.equal(hasErrors(session), true);
  });
});

// ---------------------------------------------------------------------------
// Concurrent updateSession — regression tests for context.json corruption.
//
// Prior to the per-session async mutex + atomic writeFile, two overlapping
// updateSession calls on the same session could race at the filesystem level:
// the shorter write would truncate the file while the longer write was still
// flushing, leaving valid JSON followed by trailing garbage from the earlier
// payload. Lost updates were also possible — writer B reading stale state and
// clobbering writer A's changes.
// ---------------------------------------------------------------------------
describe("updateSession concurrency", () => {
  const tmpBase = resolve(tmpdir(), `sessions-test-${process.pid}`);
  const sessionsDir = join(tmpBase, "data", "sessions");
  const originalCwd = process.cwd();

  beforeEach(() => {
    if (existsSync(tmpBase)) {
      rmSync(tmpBase, { recursive: true });
    }
    mkdirSync(sessionsDir, { recursive: true });
    process.chdir(tmpBase);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    if (existsSync(tmpBase)) {
      rmSync(tmpBase, { recursive: true });
    }
  });

  it("serializes concurrent appendUserMessage calls without losing updates", async () => {
    const session = await createSession({
      channelId: "C111",
      messageTs: "1000.0001",
      threadTs: "1000.0001",
      userId: "UAAA",
      trigger: {
        type: "mentions",
        userId: "UAAA",
        messageTs: "1000.0001",
        messageText: "concurrent refinements",
      },
    });

    const N = 20;
    await Promise.all(
      Array.from({ length: N }, (_, i) =>
        appendUserMessage(session.sessionId, {
          role: "user",
          source: "reply",
          text: `r${i}`,
          ts: Date.now(),
        }),
      ),
    );

    const final = await getSession(session.sessionId);
    assert.ok(final);
    // Trigger holds the triggering message; messages[] starts empty, gets N replies.
    assert.equal(final.messages.length, N, "all replies should be appended — no lost updates");
    const refinementTexts = new Set(final.messages.map((m) => (m.role === "user" ? m.text : "")));
    for (let i = 0; i < N; i++) {
      assert.ok(refinementTexts.has(`r${i}`), `refinement r${i} should be present`);
    }
  });

  it("never leaves context.json half-written under concurrent large updates", async () => {
    const session = await createSession({
      channelId: "C222",
      messageTs: "2000.0002",
      threadTs: "2000.0002",
      userId: "UBBB",
      trigger: {
        type: "mentions",
        userId: "UBBB",
        messageTs: "2000.0002",
        messageText: "concurrent large writes",
      },
    });

    const bigPayload = "x".repeat(8000);
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        updateSession(session.sessionId, {
          additionalSystemPrompt: `${bigPayload}-${i}`,
        }),
      ),
    );

    const contextPath = join(getSessionPath(session.sessionId), "context.json");
    const raw = readFileSync(contextPath, "utf-8");
    // Must parse cleanly — no trailing garbage from racing writers
    const parsed = JSON.parse(raw) as { additionalSystemPrompt?: string };
    assert.ok(parsed.additionalSystemPrompt?.startsWith(bigPayload));
  });

  it("returns null without quarantining a context.json that fails the schema", async () => {
    // Create a fresh session dir manually (bypassing createSession) so the
    // in-memory cache never sees it — otherwise getSession would hit the
    // cache and never touch disk.
    const freshId = "C555-5000-0005-UEEE-5555555555555";
    const freshDir = join(sessionsDir, freshId);
    mkdirSync(freshDir, { recursive: true });
    const missingChannelId = JSON.stringify({
      sessionId: freshId,
      messageTs: "5000.0005",
      threadTs: "5000.0005",
      userId: "UEEE",
      createdAt: 5555555555555,
      originalQuestion: "schema rejection",
    });
    writeFileSync(join(freshDir, "context.json"), missingChannelId, "utf-8");

    const result = await getSession(freshId);
    assert.equal(result, null, "schema-rejected session should return null");

    const files = readdirSync(freshDir);
    assert.equal(files.includes("context.json"), true, "context.json should stay in place");
    assert.equal(
      files.some((f) => f.startsWith("context.json.corrupt-")),
      false,
      "schema-rejected file should not be quarantined",
    );
  });

  it("quarantines a corrupt context.json on read so callers stop re-logging it", async () => {
    // Create a fresh session dir manually (bypassing createSession) so the
    // in-memory cache never sees it — otherwise getSession would hit the
    // cache and never touch disk.
    const freshId = "C444-4000-0004-UDDD-4444444444444";
    const freshDir = join(sessionsDir, freshId);
    mkdirSync(freshDir, { recursive: true });
    const validJson = JSON.stringify({
      sessionId: freshId,
      channelId: "C444",
      messageTs: "4000.0004",
      threadTs: "4000.0004",
      userId: "UDDD",
      originalQuestion: "corruption quarantine",
    });
    // Simulate a partial write: valid JSON followed by stale trailing bytes
    // (exactly the shape of the bug report).
    writeFileSync(join(freshDir, "context.json"), validJson + "undefined garbage", "utf-8");

    const result = await getSession(freshId);
    assert.equal(result, null, "corrupt session should return null");

    const files = readdirSync(freshDir);
    assert.equal(
      files.some((f) => f.startsWith("context.json.corrupt-")),
      true,
      "corrupt file should be quarantined with a .corrupt-{ts} suffix",
    );
    assert.equal(
      files.includes("context.json"),
      false,
      "original context.json should be moved aside",
    );

    // Second read should silently return null with no additional rename.
    const second = await getSession(freshId);
    assert.equal(second, null);
  });
});

// ---------------------------------------------------------------------------
// loadedSkills round-trip (lazy skill loading)
// ---------------------------------------------------------------------------

describe("loadedSkills persistence", () => {
  const tmpBase = resolve(tmpdir(), `sessions-loadedskills-${process.pid}`);
  const sessionsDir = join(tmpBase, "data", "sessions");
  const originalCwd = process.cwd();

  beforeEach(() => {
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
    mkdirSync(sessionsDir, { recursive: true });
    process.chdir(tmpBase);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
  });

  it("round-trips loadedSkills across updateSession + getSession", async () => {
    const session = await createSession({
      channelId: "CLOAD",
      messageTs: "5000.0001",
      threadTs: "5000.0001",
      userId: "ULOAD",
      trigger: {
        type: "mentions",
        userId: "ULOAD",
        messageTs: "5000.0001",
        messageText: "load skill round-trip",
      },
    });

    await updateSession(session.sessionId, {
      loadedSkills: [{ pack: "marketingskills", skill: "ab-test-setup" }],
    });

    // Verify via getSession (cache-hit path).
    const reloaded = await getSession(session.sessionId);
    assert.ok(reloaded);
    assert.deepEqual(reloaded.loadedSkills, [{ pack: "marketingskills", skill: "ab-test-setup" }]);

    // Verify the field lands on disk (cold read — bypass cache by reading file directly).
    const onDisk = readFileSync(join(getSessionPath(session.sessionId), "context.json"), "utf-8");
    // Cheap runtime check: the field's JSON shape appears verbatim in the file.
    assert.match(onDisk, /"loadedSkills"\s*:\s*\[\s*\{[^}]*"pack"\s*:\s*"marketingskills"/);
    assert.match(onDisk, /"skill"\s*:\s*"ab-test-setup"/);
  });
});

describe("action_token is never persisted", () => {
  const tmpBase = resolve(tmpdir(), `sessions-actiontoken-${process.pid}`);
  const sessionsDir = join(tmpBase, "data", "sessions");
  const originalCwd = process.cwd();

  beforeEach(() => {
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
    mkdirSync(sessionsDir, { recursive: true });
    process.chdir(tmpBase);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
  });

  // The action_token rides on the per-run tool context (AskClaudeOptions → QueryToolContext),
  // never on SessionContext — so it must be absent from the persisted record. This guards
  // against a future regression that adds the field to SessionContext and writes it to disk.
  it("omits action_token from the persisted session record", async () => {
    const session = await createSession({
      channelId: "DACTION",
      messageTs: "6000.0001",
      threadTs: "6000.0001",
      userId: "UACTION",
      trigger: {
        type: "directMessages",
        userId: "UACTION",
        messageTs: "6000.0001",
        messageText: "search for :bob:",
      },
    });

    assert.equal("actionToken" in session, false);
    assert.equal("action_token" in session, false);

    const onDisk = readFileSync(join(getSessionPath(session.sessionId), "context.json"), "utf-8");
    assert.doesNotMatch(onDisk, /action_token|actionToken/i);
  });
});

// ---------------------------------------------------------------------------
// Unified conversation log — appendUserMessage / appendAssistantMessage behavior.
// Exercises both the new `messages` array and the transitional dual-write to
// legacy `refinements` / `lastAnswer` / `lastResponse` / `toolCallHistory`.
// ---------------------------------------------------------------------------
describe("appendUserMessage / appendAssistantMessage", () => {
  const tmpBase = resolve(tmpdir(), `sessions-append-test-${process.pid}`);
  const sessionsDir = join(tmpBase, "data", "sessions");
  const originalCwd = process.cwd();

  beforeEach(() => {
    if (existsSync(tmpBase)) {
      rmSync(tmpBase, { recursive: true });
    }
    mkdirSync(sessionsDir, { recursive: true });
    process.chdir(tmpBase);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    if (existsSync(tmpBase)) {
      rmSync(tmpBase, { recursive: true });
    }
  });

  it("appendUserMessage appends a user message to the unified log", async () => {
    const session = await createSession({
      channelId: "C111",
      messageTs: "1000.0001",
      threadTs: "1000.0001",
      userId: "UAAA",
      trigger: {
        type: "mentions",
        userId: "UAAA",
        messageTs: "1000.0001",
        messageText: "original",
      },
    });

    const updated = await appendUserMessage(session.sessionId, {
      role: "user",
      source: "reply",
      text: "a follow up",
      ts: 1234,
    });
    assert.ok(updated);
    assert.equal(updated.messages.length, 1);
    const second = updated.messages[0];
    assert.equal(second.role, "user");
    if (second.role === "user") {
      assert.equal(second.source, "reply");
      assert.equal(second.text, "a follow up");
    }
  });

  it("appendUserMessage with source 'choice' preserves the value field", async () => {
    const session = await createSession({
      channelId: "C111",
      messageTs: "1000.0002",
      threadTs: "1000.0002",
      userId: "UAAA",
      trigger: {
        type: "mentions",
        userId: "UAAA",
        messageTs: "1000.0002",
        messageText: "original",
      },
    });

    const updated = await appendUserMessage(session.sessionId, {
      role: "user",
      source: "choice",
      text: "Go Left",
      value: "left",
      ts: 2000,
    });
    assert.ok(updated);
    const choice = updated.messages[0];
    assert.equal(choice.role, "user");
    if (choice.role === "user") {
      assert.equal(choice.source, "choice");
      assert.equal(choice.value, "left");
      assert.equal(choice.text, "Go Left");
    }
  });

  it("appendAssistantMessage appends an assistant turn with payload and toolCalls", async () => {
    const session = await createSession({
      channelId: "C222",
      messageTs: "2000.0001",
      threadTs: "2000.0001",
      userId: "UBBB",
      trigger: {
        type: "mentions",
        userId: "UBBB",
        messageTs: "2000.0001",
        messageText: "q",
      },
    });

    const assistantMsg: SessionAssistantMessage = {
      role: "assistant",
      ts: 5000,
      text: "here's the answer",
      payload: { message: "preamble", blocks: [], actions: [] },
      toolCalls: [{ tool: "list_repositories", args: {}, result: {}, timestamp: 4500 }],
    };
    const updated = await appendAssistantMessage(session.sessionId, assistantMsg);
    assert.ok(updated);
    assert.equal(updated.messages.length, 1);
    const turn = updated.messages[0];
    assert.equal(turn.role, "assistant");
    if (turn.role === "assistant") {
      assert.equal(turn.text, "here's the answer");
      assert.deepEqual(turn.payload, assistantMsg.payload);
      assert.equal(turn.toolCalls?.length, 1);
    }
  });

  it("appendAssistantMessage for a skipped turn stores only `skipped` without payload", async () => {
    const session = await createSession({
      channelId: "C333",
      messageTs: "3000.0001",
      threadTs: "3000.0001",
      userId: "UCCC",
      trigger: {
        type: "mentions",
        userId: "UCCC",
        messageTs: "3000.0001",
        messageText: "q",
      },
    });

    await appendAssistantMessage(session.sessionId, {
      role: "assistant",
      ts: 1000,
      text: "first",
      payload: { blocks: [], actions: [] },
    });

    const updated = await appendAssistantMessage(session.sessionId, {
      role: "assistant",
      ts: 2000,
      skipped: true,
    });
    assert.ok(updated);
    assert.equal(updated.messages.length, 2);
    const skippedTurn = updated.messages[1];
    assert.equal(skippedTurn.role, "assistant");
    if (skippedTurn.role === "assistant") {
      assert.equal(skippedTurn.skipped, true);
      assert.equal(skippedTurn.payload, undefined);
      assert.equal(skippedTurn.text, undefined);
    }
  });

  it("serializes concurrent appendUserMessage calls without losing updates", async () => {
    const session = await createSession({
      channelId: "C444",
      messageTs: "4000.0001",
      threadTs: "4000.0001",
      userId: "UDDD",
      trigger: {
        type: "mentions",
        userId: "UDDD",
        messageTs: "4000.0001",
        messageText: "concurrent appends",
      },
    });

    const N = 20;
    await Promise.all(
      Array.from({ length: N }, (_, i) =>
        appendUserMessage(session.sessionId, {
          role: "user",
          source: "reply",
          text: `r${i}`,
          ts: 1000 + i,
        }),
      ),
    );

    const final = await getSession(session.sessionId);
    assert.ok(final);
    // N replies (trigger holds the triggering message)
    assert.equal(final.messages.length, N);
  });
});

// ---------------------------------------------------------------------------
// appendStagedIntents merge semantics — ensures a follow-up turn that stages
// a different intent does not invalidate refs still wired to buttons posted
// by an earlier turn.
// ---------------------------------------------------------------------------
describe("appendStagedIntents", () => {
  const tmpBase = resolve(tmpdir(), `sessions-intents-${process.pid}`);
  const sessionsDir = join(tmpBase, "data", "sessions");
  const originalCwd = process.cwd();

  beforeEach(() => {
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
    mkdirSync(sessionsDir, { recursive: true });
    process.chdir(tmpBase);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
  });

  it("merges new intents into existing stagedIntents instead of replacing", async () => {
    const session = await createSession({
      channelId: "C500",
      messageTs: "5000.0005",
      threadTs: "5000.0005",
      userId: "UEEE",
      trigger: {
        type: "mentions",
        userId: "UEEE",
        messageTs: "5000.0005",
        messageText: "merge test",
      },
    });

    const first: StagedIntent = {
      type: "change",
      branch: "feat/a",
      description: "a",
      repo: "r",
    };
    const second: StagedIntent = {
      type: "config_update",
      operation: "write",
      file: "user/identity.md",
      content: "b",
    };

    await appendStagedIntents(session.sessionId, { "ref-a": first });
    await appendStagedIntents(session.sessionId, { "ref-b": second });

    const a = await getStagedIntent(session.sessionId, "ref-a");
    const b = await getStagedIntent(session.sessionId, "ref-b");
    assert.deepEqual(a, first, "earlier turn's intent must survive a later append");
    assert.deepEqual(b, second);
  });

  it("is a no-op for an empty intent map", async () => {
    const session = await createSession({
      channelId: "C501",
      messageTs: "5001.0005",
      threadTs: "5001.0005",
      userId: "UFFF",
      trigger: {
        type: "mentions",
        userId: "UFFF",
        messageTs: "5001.0005",
        messageText: "empty test",
      },
    });

    await appendStagedIntents(session.sessionId, {});

    const stored = await getSession(session.sessionId);
    assert.ok(stored);
    assert.equal(stored.stagedIntents, undefined);
  });

  it("overwrites a same-key ref on later append (last writer wins)", async () => {
    const session = await createSession({
      channelId: "C502",
      messageTs: "5002.0005",
      threadTs: "5002.0005",
      userId: "UGGG",
      trigger: {
        type: "mentions",
        userId: "UGGG",
        messageTs: "5002.0005",
        messageText: "overwrite test",
      },
    });

    const v1: StagedIntent = {
      type: "change",
      branch: "feat/v1",
      description: "v1",
      repo: "r",
    };
    const v2: StagedIntent = {
      type: "change",
      branch: "feat/v2",
      description: "v2",
      repo: "r",
    };

    await appendStagedIntents(session.sessionId, { "ref-x": v1 });
    await appendStagedIntents(session.sessionId, { "ref-x": v2 });

    const got = await getStagedIntent(session.sessionId, "ref-x");
    assert.deepEqual(got, v2);
  });
});

describe("consumeStagedIntent", () => {
  const deletion: StagedIntent = {
    type: "list_items_delete",
    listId: "F0LIST123",
    items: [{ id: "Rec1", label: "Buy milk" }],
  };
  const other: StagedIntent = {
    type: "change",
    branch: "feat/keep",
    description: "keep",
    repo: "r",
  };

  async function sessionWithIntents(channelId: string, ts: string) {
    const session = await createSession({
      channelId,
      messageTs: ts,
      threadTs: ts,
      userId: "UHHH",
      trigger: { type: "mentions", userId: "UHHH", messageTs: ts, messageText: "consume test" },
    });
    await appendStagedIntents(session.sessionId, { "ref-del": deletion, "ref-keep": other });
    return session;
  }

  it("returns the intent once and removes only that ref", async () => {
    const session = await sessionWithIntents("C503", "5003.0005");

    assert.deepEqual(await consumeStagedIntent(session.sessionId, "ref-del"), deletion);
    assert.equal(await getStagedIntent(session.sessionId, "ref-del"), null);
    assert.deepEqual(await getStagedIntent(session.sessionId, "ref-keep"), other);
  });

  it("gives the intent to exactly one of two concurrent callers", async () => {
    const session = await sessionWithIntents("C504", "5004.0005");

    const results = await Promise.all([
      consumeStagedIntent(session.sessionId, "ref-del"),
      consumeStagedIntent(session.sessionId, "ref-del"),
    ]);

    assert.equal(results.filter((result) => result !== null).length, 1);
  });

  it("returns null for an unknown ref or session", async () => {
    const session = await sessionWithIntents("C505", "5005.0005");

    assert.equal(await consumeStagedIntent(session.sessionId, "ref-missing"), null);
    assert.equal(await consumeStagedIntent("no-such-session", "ref-del"), null);
  });
});

// ---------------------------------------------------------------------------
// Token usage accumulation (addSessionUsage)
// ---------------------------------------------------------------------------

describe("addSessionUsage", () => {
  const tmpBase = resolve(tmpdir(), `sessions-usage-${process.pid}`);
  const sessionsDir = join(tmpBase, "data", "sessions");
  const originalCwd = process.cwd();

  beforeEach(() => {
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
    mkdirSync(sessionsDir, { recursive: true });
    process.chdir(tmpBase);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
  });

  const usage = (over: Partial<SessionUsage> = {}): SessionUsage => ({
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    costUsd: 0,
    ...over,
  });

  async function freshSession() {
    return createSession({
      channelId: "CUSE",
      messageTs: "6000.0001",
      threadTs: "6000.0001",
      userId: "UUSE",
      trigger: {
        type: "scheduled",
        prompt: "idler work",
      },
    });
  }

  it("initializes usage on a session that has none", async () => {
    const session = await freshSession();
    await addSessionUsage(session.sessionId, usage({ inputTokens: 10, costUsd: 0.5 }));

    const got = await getSession(session.sessionId);
    assert.deepEqual(got?.usage, usage({ inputTokens: 10, costUsd: 0.5 }));
  });

  it("accumulates every component independently across multiple folds", async () => {
    const session = await freshSession();
    // Each fold touches a different field so a per-field accumulation typo would surface.
    await addSessionUsage(session.sessionId, usage({ inputTokens: 10 }));
    await addSessionUsage(session.sessionId, usage({ outputTokens: 2 }));
    await addSessionUsage(session.sessionId, usage({ cacheReadTokens: 100 }));
    await addSessionUsage(session.sessionId, usage({ cacheCreationTokens: 7 }));
    await addSessionUsage(session.sessionId, usage({ costUsd: 1.5 }));
    // A final fold overlapping existing fields proves addition, not replacement.
    await addSessionUsage(session.sessionId, usage({ inputTokens: 5, costUsd: 0.5 }));

    const got = await getSession(session.sessionId);
    assert.deepEqual(
      got?.usage,
      usage({
        inputTokens: 15,
        outputTokens: 2,
        cacheReadTokens: 100,
        cacheCreationTokens: 7,
        costUsd: 2,
      }),
    );
  });

  it("survives across getSession reads (persisted, not just cached)", async () => {
    const session = await freshSession();
    await addSessionUsage(session.sessionId, usage({ inputTokens: 7 }));

    const contextPath = join(getSessionPath(session.sessionId), "context.json");
    const parsed = JSON.parse(readFileSync(contextPath, "utf-8")) as { usage?: SessionUsage };
    assert.equal(parsed.usage?.inputTokens, 7);
  });

  it("serializes concurrent folds without losing updates", async () => {
    const session = await freshSession();
    const N = 20;
    await Promise.all(
      Array.from({ length: N }, () =>
        addSessionUsage(session.sessionId, usage({ inputTokens: 1 })),
      ),
    );

    const got = await getSession(session.sessionId);
    assert.equal(got?.usage?.inputTokens, N);
  });

  it("returns null for a missing session without throwing", async () => {
    const result = await addSessionUsage("C000-0-0-U000-0", usage({ inputTokens: 1 }));
    assert.equal(result, null);
  });
});

// ---------------------------------------------------------------------------
// followedThreads (split investigations) persistence + graceful load
// ---------------------------------------------------------------------------
describe("followedThreads persistence", () => {
  const tmpBase = resolve(tmpdir(), `sessions-followed-${process.pid}`);
  const sessionsDir = join(tmpBase, "data", "sessions");
  const originalCwd = process.cwd();

  const VALID = {
    channel: "CSIDE",
    threadTs: "1.1",
    mode: "follow" as const,
    lastInjectedTs: "0",
    pendingCount: 0,
    addedBy: "U1",
  };

  beforeEach(() => {
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
    mkdirSync(sessionsDir, { recursive: true });
    process.chdir(tmpBase);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
  });

  function writeColdSession(sessionId: string, followedThreads: unknown): void {
    const dir = join(sessionsDir, sessionId);
    mkdirSync(dir, { recursive: true });
    const record = {
      sessionId,
      channelId: "CMAIN",
      messageTs: "7000.0001",
      threadTs: "7000.0001",
      userId: "UOWN",
      createdAt: 1000,
      trigger: {
        type: "mentions",
        userId: "UOWN",
        messageTs: "7000.0001",
        messageText: "investigation session",
      },
      messages: [],
      ...(followedThreads === undefined ? {} : { followedThreads }),
    };
    writeFileSync(join(dir, "context.json"), JSON.stringify(record), "utf-8");
  }

  it("round-trips followedThreads via updateSession + getSession", async () => {
    const session = await createSession({
      channelId: "CMAIN",
      messageTs: "7100.0001",
      threadTs: "7100.0001",
      userId: "UOWN",
      trigger: {
        type: "mentions",
        userId: "UOWN",
        messageTs: "7100.0001",
        messageText: "round trip",
      },
    });
    await updateSession(session.sessionId, { followedThreads: [VALID] });
    const reloaded = await getSession(session.sessionId);
    assert.deepEqual(reloaded?.followedThreads, [VALID]);
  });

  it("drops malformed entries on cold load, keeping valid ones", async () => {
    const id = "C700-7000-0001-UOWN-7000000000001";
    writeColdSession(id, [VALID, { channel: "CBAD" }, { mode: "bogus" }]);
    const loaded = await getSession(id);
    assert.deepEqual(loaded?.followedThreads, [VALID]);
  });

  it("leaves legacy sessions (no followedThreads) undefined", async () => {
    const id = "C701-7000-0002-UOWN-7000000000002";
    writeColdSession(id, undefined);
    const loaded = await getSession(id);
    assert.ok(loaded);
    assert.equal(loaded.followedThreads, undefined);
  });

  it("drops a non-array followedThreads to undefined", async () => {
    const id = "C702-7000-0003-UOWN-7000000000003";
    writeColdSession(id, { not: "an array" });
    const loaded = await getSession(id);
    assert.equal(loaded?.followedThreads, undefined);
  });
});

// ---------------------------------------------------------------------------
// privateConversations persistence + graceful load + updatePrivateConversation
// ---------------------------------------------------------------------------
describe("privateConversations persistence", () => {
  const tmpBase = resolve(tmpdir(), `sessions-private-${process.pid}`);
  const sessionsDir = join(tmpBase, "data", "sessions");
  const originalCwd = process.cwd();

  beforeEach(() => {
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
    mkdirSync(sessionsDir, { recursive: true });
    process.chdir(tmpBase);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
  });

  function writeColdSession(sessionId: string, privateConversations: unknown): void {
    const dir = join(sessionsDir, sessionId);
    mkdirSync(dir, { recursive: true });
    const record = {
      sessionId,
      channelId: "CMAIN",
      messageTs: "7200.0001",
      threadTs: "7200.0001",
      userId: "UOWN",
      createdAt: 1000,
      trigger: {
        type: "mentions",
        userId: "UOWN",
        messageTs: "7200.0001",
        messageText: "private conversations",
      },
      messages: [],
      ...(privateConversations === undefined ? {} : { privateConversations }),
    };
    writeFileSync(join(dir, "context.json"), JSON.stringify(record), "utf-8");
  }

  async function newSession(): Promise<SessionContext> {
    return createSession({
      channelId: "CMAIN",
      messageTs: "7300.0001",
      threadTs: "7300.0001",
      userId: "UOWN",
      trigger: {
        type: "mentions",
        userId: "UOWN",
        messageTs: "7300.0001",
        messageText: "private",
      },
    });
  }

  it("loads a legacy session without the field with no private conversations", async () => {
    const id = "C720-7200-0001-UOWN-7200000000001";
    writeColdSession(id, undefined);
    const loaded = await getSession(id);
    assert.ok(loaded);
    assert.equal(loaded.privateConversations, undefined);
  });

  it("drops malformed entries on cold load, keeping valid ones", async () => {
    const id = "C721-7200-0002-UOWN-7200000000002";
    const valid = { userId: "U1", sdkSessionId: "sdk-1", lastSeenThreadTs: "1.1" };
    writeColdSession(id, [valid, { sdkSessionId: "no-user" }, { userId: 42 }, "junk"]);
    const loaded = await getSession(id);
    assert.deepEqual(loaded?.privateConversations, [valid]);
  });

  it("creates an entry, advances it, and clears its sdkSessionId with null", async () => {
    const session = await newSession();
    await updatePrivateConversation(session.sessionId, "U1", { sdkSessionId: "sdk-a" });
    let loaded = await getSession(session.sessionId);
    assert.deepEqual(loaded?.privateConversations, [{ userId: "U1", sdkSessionId: "sdk-a" }]);

    await updatePrivateConversation(session.sessionId, "U1", { lastSeenThreadTs: "5.5" });
    loaded = await getSession(session.sessionId);
    assert.deepEqual(loaded?.privateConversations, [
      { userId: "U1", sdkSessionId: "sdk-a", lastSeenThreadTs: "5.5" },
    ]);

    await updatePrivateConversation(session.sessionId, "U1", { sdkSessionId: null });
    loaded = await getSession(session.sessionId);
    assert.deepEqual(loaded?.privateConversations, [{ userId: "U1", lastSeenThreadTs: "5.5" }]);
  });

  it("leaves another user's entry and the shared sdkSessionId untouched", async () => {
    const session = await newSession();
    await updateSession(session.sessionId, {
      sdkSessionId: "shared",
      privateConversations: [{ userId: "U2", sdkSessionId: "sdk-u2" }],
    });
    await updatePrivateConversation(session.sessionId, "U1", { sdkSessionId: "sdk-u1" });
    await updatePrivateConversation(session.sessionId, "U1", { sdkSessionId: null });
    const loaded = await getSession(session.sessionId);
    assert.equal(loaded?.sdkSessionId, "shared");
    assert.deepEqual(loaded?.privateConversations, [
      { userId: "U2", sdkSessionId: "sdk-u2" },
      { userId: "U1" },
    ]);
  });

  it("round-trips entries with and without attachedServers on cold load", async () => {
    const id = "C722-7200-0003-UOWN-7200000000003";
    const withServers = {
      userId: "U1",
      sdkSessionId: "sdk-1",
      attachedServers: ["gmail", "drive"],
    };
    const without = { userId: "U2", sdkSessionId: "sdk-2" };
    writeColdSession(id, [withServers, without]);
    const loaded = await getSession(id);
    assert.deepEqual(loaded?.privateConversations, [withServers, without]);
  });

  it("keeps an entry whose attachedServers is malformed, dropping only that field", async () => {
    const id = "C723-7200-0004-UOWN-7200000000004";
    writeColdSession(id, [{ userId: "U1", sdkSessionId: "sdk-1", attachedServers: [42] }]);
    const loaded = await getSession(id);
    assert.deepEqual(loaded?.privateConversations, [
      { userId: "U1", sdkSessionId: "sdk-1", attachedServers: undefined },
    ]);
  });

  describe("addPrivateAttachedServer", () => {
    it("creates the entry when missing and adds the server", async () => {
      const session = await newSession();
      await addPrivateAttachedServer(session.sessionId, "U1", "gmail");
      const loaded = await getSession(session.sessionId);
      assert.deepEqual(loaded?.privateConversations, [
        { userId: "U1", attachedServers: ["gmail"] },
      ]);
    });

    it("appends to an existing entry, keeping its other fields, and dedupes", async () => {
      const session = await newSession();
      await updatePrivateConversation(session.sessionId, "U1", { sdkSessionId: "sdk-a" });
      await addPrivateAttachedServer(session.sessionId, "U1", "gmail");
      await addPrivateAttachedServer(session.sessionId, "U1", "drive");
      await addPrivateAttachedServer(session.sessionId, "U1", "gmail");
      const loaded = await getSession(session.sessionId);
      assert.deepEqual(loaded?.privateConversations, [
        { userId: "U1", sdkSessionId: "sdk-a", attachedServers: ["gmail", "drive"] },
      ]);
    });

    it("leaves other users' entries and attachedIntegrations untouched", async () => {
      const session = await newSession();
      await updateSession(session.sessionId, {
        attachedIntegrations: ["metabase"],
        privateConversations: [{ userId: "U2", sdkSessionId: "sdk-u2", attachedServers: ["x"] }],
      });
      await addPrivateAttachedServer(session.sessionId, "U1", "gmail");
      const loaded = await getSession(session.sessionId);
      assert.deepEqual(loaded?.attachedIntegrations, ["metabase"]);
      assert.deepEqual(loaded?.privateConversations, [
        { userId: "U2", sdkSessionId: "sdk-u2", attachedServers: ["x"] },
        { userId: "U1", attachedServers: ["gmail"] },
      ]);
    });

    it("returns null for a missing session", async () => {
      assert.equal(await addPrivateAttachedServer("C999-0-0-UX-0", "U1", "gmail"), null);
    });
  });

  describe("removePrivateConversation", () => {
    it("removes the user's entry, keeps others, and returns the removed entry", async () => {
      const session = await newSession();
      await updateSession(session.sessionId, {
        privateConversations: [
          { userId: "U1", sdkSessionId: "sdk-u1" },
          { userId: "U2", sdkSessionId: "sdk-u2" },
        ],
      });
      const removed = await removePrivateConversation(session.sessionId, "U1");
      assert.deepEqual(removed, { userId: "U1", sdkSessionId: "sdk-u1" });
      const loaded = await getSession(session.sessionId);
      assert.deepEqual(loaded?.privateConversations, [{ userId: "U2", sdkSessionId: "sdk-u2" }]);
    });

    it("returns null and changes nothing when the user has no entry", async () => {
      const session = await newSession();
      await updateSession(session.sessionId, {
        privateConversations: [{ userId: "U2", sdkSessionId: "sdk-u2" }],
      });
      assert.equal(await removePrivateConversation(session.sessionId, "U1"), null);
      const loaded = await getSession(session.sessionId);
      assert.deepEqual(loaded?.privateConversations, [{ userId: "U2", sdkSessionId: "sdk-u2" }]);
    });

    it("returns null for a missing session", async () => {
      assert.equal(await removePrivateConversation("C999-0-0-UX-0", "U1"), null);
    });
  });

  describe("listSessionIds", () => {
    it("lists the session directory names", async () => {
      writeColdSession("C724-7200-0005-UOWN-7200000000005", undefined);
      writeColdSession("C725-7200-0006-UOWN-7200000000006", undefined);
      assert.deepEqual((await listSessionIds()).sort(), [
        "C724-7200-0005-UOWN-7200000000005",
        "C725-7200-0006-UOWN-7200000000006",
      ]);
    });

    it("returns an empty list when the sessions dir is missing", async () => {
      rmSync(sessionsDir, { recursive: true });
      assert.deepEqual(await listSessionIds(), []);
    });
  });
});

// ---------------------------------------------------------------------------
// accessGrants (session access grants) persistence + graceful load
// ---------------------------------------------------------------------------
describe("accessGrants persistence", () => {
  const tmpBase = resolve(tmpdir(), `sessions-access-${process.pid}`);
  const sessionsDir = join(tmpBase, "data", "sessions");
  const originalCwd = process.cwd();

  beforeEach(() => {
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
    mkdirSync(sessionsDir, { recursive: true });
    process.chdir(tmpBase);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
  });

  interface ColdRecord {
    sessionId: string;
    channelId: string;
    messageTs: string;
    threadTs: string;
    userId: string;
    createdAt: number;
    trigger: { type: string; userId: string; messageTs: string; messageText: string };
    messages: never[];
    accessGranted?: string | Array<string | number>;
    accessGrants?: AccessGrant[];
  }

  function coldRecord(sessionId: string, messageTs: string): ColdRecord {
    return {
      sessionId,
      channelId: "CMAIN",
      messageTs,
      threadTs: messageTs,
      userId: "UOWN",
      createdAt: 1000,
      trigger: { type: "mentions", userId: "UOWN", messageTs, messageText: "grants" },
      messages: [],
    };
  }

  function writeColdSession(sessionId: string, record: ColdRecord): void {
    const dir = join(sessionsDir, sessionId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "context.json"), JSON.stringify(record), "utf-8");
  }

  const CPRIV: AccessGrant = { kind: "slackConversation", id: "CPRIV" };
  const F123: AccessGrant = { kind: "slackFile", id: "F123" };

  it("persists accessGrants via updateSession and reads it back", async () => {
    const session = await createSession({
      channelId: "CMAIN",
      messageTs: "8100.0001",
      threadTs: "8100.0001",
      userId: "UOWN",
      trigger: { type: "mentions", userId: "UOWN", messageTs: "8100.0001", messageText: "grants" },
    });
    await updateSession(session.sessionId, { accessGrants: [CPRIV, F123] });

    const reloaded = await getSession(session.sessionId);
    assert.deepEqual(reloaded?.accessGrants, [CPRIV, F123]);

    const onDisk: unknown = JSON.parse(
      readFileSync(join(sessionsDir, session.sessionId, "context.json"), "utf-8"),
    );
    assert.ok(typeof onDisk === "object" && onDisk !== null && "accessGrants" in onDisk);
    assert.deepEqual(onDisk.accessGrants, [CPRIV, F123]);
  });

  it("persists accessGrants on a session created with it", async () => {
    const grant: AccessGrant = { kind: "slackConversation", id: "CMAIN" };
    const session = await createSession({
      channelId: "CMAIN",
      messageTs: "8200.0001",
      threadTs: "8200.0001",
      userId: "UOWN",
      trigger: { type: "mentions", userId: "UOWN", messageTs: "8200.0001", messageText: "grants" },
      accessGrants: [grant],
    });

    assert.deepEqual(session.accessGrants, [grant]);
    const onDisk: unknown = JSON.parse(
      readFileSync(join(sessionsDir, session.sessionId, "context.json"), "utf-8"),
    );
    assert.ok(typeof onDisk === "object" && onDisk !== null && "accessGrants" in onDisk);
    assert.deepEqual(onDisk.accessGrants, [grant]);
  });

  it("leaves accessGrants absent on a session created without it", async () => {
    const session = await createSession({
      channelId: "CMAIN",
      messageTs: "8300.0001",
      threadTs: "8300.0001",
      userId: "UOWN",
      trigger: { type: "mentions", userId: "UOWN", messageTs: "8300.0001", messageText: "grants" },
      accessGrants: [],
    });

    assert.equal("accessGrants" in session, false);
    const onDisk: unknown = JSON.parse(
      readFileSync(join(sessionsDir, session.sessionId, "context.json"), "utf-8"),
    );
    assert.ok(typeof onDisk === "object" && onDisk !== null);
    assert.equal("accessGrants" in onDisk, false);
  });

  it("loads persisted grants on a cold load", async () => {
    const id = "C800-8000-0001-UOWN-8000000000001";
    writeColdSession(id, { ...coldRecord(id, "8000.0001"), accessGrants: [CPRIV, F123] });
    const loaded = await getSession(id);
    assert.deepEqual(loaded?.accessGrants, [CPRIV, F123]);
  });

  it("reads a legacy accessGranted id list as accessGrants and drops the old key", async () => {
    const id = "C805-8000-0006-UOWN-8000000000006";
    writeColdSession(id, { ...coldRecord(id, "8000.0006"), accessGranted: ["C1", "F1"] });
    const loaded = await getSession(id);
    assert.ok(loaded);
    assert.deepEqual(loaded.accessGrants, [
      { kind: "slackConversation", id: "C1" },
      { kind: "slackFile", id: "F1" },
    ]);
    assert.equal("accessGranted" in loaded, false);
  });

  it("leaves sessions without grants undefined", async () => {
    const id = "C801-8000-0002-UOWN-8000000000002";
    writeColdSession(id, coldRecord(id, "8000.0002"));
    const loaded = await getSession(id);
    assert.ok(loaded);
    assert.equal(loaded.accessGrants, undefined);
  });

  it("loads a non-array legacy accessGranted as no grants", async () => {
    const id = "C802-8000-0003-UOWN-8000000000003";
    writeColdSession(id, { ...coldRecord(id, "8000.0003"), accessGranted: "CPRIV" });
    const loaded = await getSession(id);
    assert.ok(loaded);
    assert.deepEqual(loaded.accessGrants, []);
  });

  it("loads a legacy accessGranted array holding a non-string as no grants", async () => {
    const id = "C803-8000-0004-UOWN-8000000000004";
    writeColdSession(id, { ...coldRecord(id, "8000.0004"), accessGranted: ["CPRIV", 42] });
    const loaded = await getSession(id);
    assert.ok(loaded);
    assert.deepEqual(loaded.accessGrants, []);
  });

  function readGrantsOnDisk(sessionId: string): unknown {
    const onDisk: unknown = JSON.parse(
      readFileSync(join(sessionsDir, sessionId, "context.json"), "utf-8"),
    );
    assert.ok(typeof onDisk === "object" && onDisk !== null);
    return "accessGrants" in onDisk ? onDisk.accessGrants : undefined;
  }

  async function freshSession(messageTs: string) {
    return createSession({
      channelId: "CMAIN",
      messageTs,
      threadTs: messageTs,
      userId: "UOWN",
      trigger: { type: "mentions", userId: "UOWN", messageTs, messageText: "grants" },
    });
  }

  describe("recordSessionAccessGrant", () => {
    it("appends a grant to a session that has none", async () => {
      const session = await freshSession("8200.0001");

      const updated = await recordSessionAccessGrant(session.sessionId, CPRIV);

      assert.deepEqual(updated?.accessGrants, [CPRIV]);
      assert.deepEqual(readGrantsOnDisk(session.sessionId), [CPRIV]);
    });

    it("appends to the list read from disk instead of overwriting it", async () => {
      const session = await freshSession("8200.0002");

      await recordSessionAccessGrant(session.sessionId, CPRIV);
      const updated = await recordSessionAccessGrant(session.sessionId, F123);

      assert.deepEqual(updated?.accessGrants, [CPRIV, F123]);
      assert.deepEqual(readGrantsOnDisk(session.sessionId), [CPRIV, F123]);
    });

    it("does not duplicate a target that is already granted", async () => {
      const session = await freshSession("8200.0003");

      await recordSessionAccessGrant(session.sessionId, CPRIV);
      const updated = await recordSessionAccessGrant(session.sessionId, {
        ...CPRIV,
        grantedBy: "UOTHER",
      });

      assert.deepEqual(updated?.accessGrants, [CPRIV]);
      assert.deepEqual(readGrantsOnDisk(session.sessionId), [CPRIV]);
    });

    it("replaces an existing grant when replaceGrantor returns true", async () => {
      const session = await freshSession("8200.0004");
      const first: AccessGrant = {
        kind: "connectionResource",
        feature: "google:docs",
        id: "DOC1",
        grantedBy: "UOLD",
        grantedAt: "2026-01-01T00:00:00.000Z",
      };
      const second: AccessGrant = {
        ...first,
        grantedBy: "UNEW",
        grantedAt: "2026-02-01T00:00:00.000Z",
      };

      await recordSessionAccessGrant(session.sessionId, first);
      const updated = await recordSessionAccessGrant(session.sessionId, second, {
        replaceGrantor: (existing) => existing.grantedBy === "UOLD",
      });

      assert.deepEqual(updated?.accessGrants, [second]);
      assert.deepEqual(readGrantsOnDisk(session.sessionId), [second]);
    });

    it("returns null for a missing session without throwing", async () => {
      const result = await recordSessionAccessGrant("C000-0-0-U000-0", CPRIV);
      assert.equal(result, null);
    });
  });

  describe("removeSessionConnectionGrant", () => {
    const DOC: AccessGrant = {
      kind: "connectionResource",
      feature: "google:docs",
      id: "DOC1",
      grantedBy: "UGRANT",
      grantedAt: "2026-01-01T00:00:00.000Z",
    };

    it("removes the grant when the caller is its grantor", async () => {
      const session = await freshSession("8200.0201");
      await recordSessionAccessGrant(session.sessionId, CPRIV);
      await recordSessionAccessGrant(session.sessionId, DOC);

      const result = await removeSessionConnectionGrant(
        session.sessionId,
        "google:docs",
        "DOC1",
        "UGRANT",
      );

      assert.equal(result, "removed");
      assert.deepEqual(readGrantsOnDisk(session.sessionId), [CPRIV]);
    });

    it("refuses without writing when someone else granted it", async () => {
      const session = await freshSession("8200.0202");
      await recordSessionAccessGrant(session.sessionId, DOC);

      const result = await removeSessionConnectionGrant(
        session.sessionId,
        "google:docs",
        "DOC1",
        "UOTHER",
      );

      assert.equal(result, "not_grantor");
      assert.deepEqual(readGrantsOnDisk(session.sessionId), [DOC]);
    });

    it("reports not_found when no grant matches the feature and id", async () => {
      const session = await freshSession("8200.0203");
      await recordSessionAccessGrant(session.sessionId, DOC);

      const result = await removeSessionConnectionGrant(
        session.sessionId,
        "google:docs",
        "DOC2",
        "UGRANT",
      );

      assert.equal(result, "not_found");
      assert.deepEqual(readGrantsOnDisk(session.sessionId), [DOC]);
    });

    it("returns null for a missing session", async () => {
      const result = await removeSessionConnectionGrant(
        "C000-0-0-U000-0",
        "google:docs",
        "DOC1",
        "UGRANT",
      );
      assert.equal(result, null);
    });
  });

  describe("recordMcpAttach", () => {
    it("keeps both names and both entries across two sequential calls", async () => {
      const session = await freshSession("8200.0101");
      const first = { name: "metabase", outcome: "ok" as const, timestamp: 1 };
      const second = { name: "github", outcome: "ok" as const, timestamp: 2 };

      await recordMcpAttach(session.sessionId, first, "metabase");
      const updated = await recordMcpAttach(session.sessionId, second, "github");

      assert.deepEqual(updated?.attachedIntegrations, ["metabase", "github"]);
      assert.deepEqual(updated?.mcpAttachHistory, [first, second]);
    });

    it("does not add a name that is already attached", async () => {
      const session = await freshSession("8200.0102");
      const first = { name: "metabase", outcome: "ok" as const, timestamp: 1 };
      const second = { name: "metabase", outcome: "ok" as const, timestamp: 2 };

      await recordMcpAttach(session.sessionId, first, "metabase");
      const updated = await recordMcpAttach(session.sessionId, second, "metabase");

      assert.deepEqual(updated?.attachedIntegrations, ["metabase"]);
      assert.deepEqual(updated?.mcpAttachHistory, [first, second]);
    });

    it("records only the history entry when no name is given", async () => {
      const session = await freshSession("8200.0103");
      const entry = { name: "metabase", outcome: "failed" as const, error: "boom", timestamp: 1 };

      const updated = await recordMcpAttach(session.sessionId, entry);

      assert.equal(updated?.attachedIntegrations, undefined);
      assert.deepEqual(updated?.mcpAttachHistory, [entry]);
    });

    it("returns null for a missing session without throwing", async () => {
      const entry = { name: "metabase", outcome: "ok" as const, timestamp: 1 };
      const result = await recordMcpAttach("C000-0-0-U000-0", entry, "metabase");
      assert.equal(result, null);
    });
  });
});

// ---------------------------------------------------------------------------
// Legacy `imageFiles` read into the one `files` list on load
// ---------------------------------------------------------------------------
describe("legacy imageFiles on load", () => {
  const tmpBase = resolve(tmpdir(), `sessions-legacy-images-${process.pid}`);
  const sessionsDir = join(tmpBase, "data", "sessions");
  const originalCwd = process.cwd();

  beforeEach(() => {
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
    mkdirSync(sessionsDir, { recursive: true });
    process.chdir(tmpBase);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
  });

  function file(id: string, mimetype: string) {
    return { id, name: `${id}.bin`, mimetype, size: 10, url_private: `https://files/${id}` };
  }

  function writeColdSession(sessionId: string, record: object): void {
    const dir = join(sessionsDir, sessionId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "context.json"), JSON.stringify(record), "utf-8");
  }

  function coldRecord(sessionId: string, messageTs: string, extra: object): object {
    return {
      sessionId,
      channelId: "CMAIN",
      messageTs,
      threadTs: messageTs,
      userId: "UOWN",
      createdAt: 1000,
      messages: [],
      ...extra,
    };
  }

  it("merges a trigger's legacy imageFiles into its files, deduped by id", async () => {
    const id = "C900-9000-0001-UOWN-9000000000001";
    writeColdSession(
      id,
      coldRecord(id, "9000.0001", {
        trigger: {
          type: "mentions",
          userId: "UOWN",
          messageTs: "9000.0001",
          messageText: "look",
          files: [file("F1", "application/pdf"), file("F2", "image/png")],
          imageFiles: [file("F2", "image/png"), file("F3", "image/jpeg"), { id: "F4" }],
        },
      }),
    );

    const loaded = await getSession(id);
    assert.ok(loaded && loaded.trigger.type === "mentions");
    assert.deepEqual(
      loaded.trigger.files?.map((f) => f.id),
      ["F1", "F2", "F3"],
    );

    await updateSession(id, { lastActivity: 1 });
    const onDisk: unknown = JSON.parse(
      readFileSync(join(sessionsDir, id, "context.json"), "utf-8"),
    );
    assert.ok(typeof onDisk === "object" && onDisk !== null && "trigger" in onDisk);
    const trigger = onDisk.trigger;
    assert.ok(typeof trigger === "object" && trigger !== null);
    assert.equal("imageFiles" in trigger, false);
    assert.ok("files" in trigger && Array.isArray(trigger.files));
    assert.equal(trigger.files.length, 3);
  });

  it("merges a thread message's legacy imageFiles into its files", async () => {
    const id = "C901-9000-0002-UOWN-9000000000002";
    writeColdSession(
      id,
      coldRecord(id, "9000.0002", {
        trigger: { type: "mentions", userId: "UOWN", messageTs: "9000.0002", messageText: "x" },
        threadContext: [
          {
            text: "screenshot",
            userId: "U2",
            isBot: false,
            ts: "9000.0003",
            imageFiles: [file("F5", "image/png")],
          },
        ],
      }),
    );

    const loaded = await getSession(id);
    assert.ok(loaded);
    assert.deepEqual(
      loaded.threadContext[0].files?.map((f) => f.id),
      ["F5"],
    );
  });
});

// ---------------------------------------------------------------------------
// Sessions kept out of the thread index (`threadIndexed: false`)
// ---------------------------------------------------------------------------
describe("threadIndexed: false sessions", () => {
  const tmpBase = resolve(tmpdir(), `sessions-thread-indexed-${process.pid}`);
  const sessionsDir = join(tmpBase, "data", "sessions");
  const originalCwd = process.cwd();

  beforeEach(() => {
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
    mkdirSync(sessionsDir, { recursive: true });
    process.chdir(tmpBase);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
  });

  function opts(channelId: string, threadTs: string, messageTs: string, userId: string) {
    return {
      channelId,
      messageTs,
      threadTs,
      userId,
      trigger: { type: "mentions" as const, userId, messageTs, messageText: "hi" },
    };
  }

  /** A fresh copy of the module: empty cache and thread index, as after a restart. */
  async function restartedSessions(): Promise<typeof import("./sessions.js")> {
    vi.resetModules();
    return import("./sessions.js");
  }

  it("persists the flag and keeps a flagged session out of findSessionByThread", async () => {
    const flagged = await createSession({
      ...opts("CIDX1", "7100.0001", "7100.0002", "UOTHER"),
      threadIndexed: false,
    });

    assert.equal(flagged.threadIndexed, false);
    const onDisk: unknown = JSON.parse(
      readFileSync(join(getSessionPath(flagged.sessionId), "context.json"), "utf-8"),
    );
    assert.ok(typeof onDisk === "object" && onDisk !== null && "threadIndexed" in onDisk);
    assert.equal(onDisk.threadIndexed, false);
    assert.equal(await findSessionByThread("CIDX1", "7100.0001"), null);
  });

  it("keeps the thread resolving to the real session when a flagged sibling exists", async () => {
    const real = await createSession(opts("CIDX2", "7200.0001", "7200.0001", "UOWNER"));
    await createSession({
      ...opts("CIDX2", "7200.0001", "7200.0002", "UOTHER"),
      threadIndexed: false,
    });

    const found = await findSessionByThread("CIDX2", "7200.0001");
    assert.equal(found?.sessionId, real.sessionId);
  });

  it("skips a flagged session in the disk scan after a restart", async () => {
    await createSession({
      ...opts("CIDX3", "7300.0001", "7300.0002", "UOTHER"),
      threadIndexed: false,
    });

    const fresh = await restartedSessions();
    assert.equal(await fresh.findSessionByThread("CIDX3", "7300.0001"), null);
  });

  it("does not index a flagged session read by getSession, nor its responseTs", async () => {
    const flagged = await createSession({
      ...opts("CIDX4", "7400.0001", "7400.0002", "UOTHER"),
      threadIndexed: false,
    });
    await updateSession(flagged.sessionId, { responseTs: "7400.0003" });
    assert.equal(await findSessionByThread("CIDX4", "7400.0003"), null);

    const fresh = await restartedSessions();
    const loaded = await fresh.getSession(flagged.sessionId);
    assert.equal(loaded?.threadIndexed, false);
    assert.equal(await fresh.findSessionByThread("CIDX4", "7400.0001"), null);
    assert.equal(await fresh.findSessionByThread("CIDX4", "7400.0003"), null);
  });

  it("keeps the real session's index entry when a flagged sibling is deleted", async () => {
    const real = await createSession(opts("CIDX5", "7500.0001", "7500.0001", "UOWNER"));
    const flagged = await createSession({
      ...opts("CIDX5", "7500.0001", "7500.0002", "UOTHER"),
      threadIndexed: false,
    });
    // Remove the real session's directory so only the index (→ cache) can resolve it: the disk
    // scan no longer lists it.
    rmSync(getSessionPath(real.sessionId), { recursive: true, force: true });

    await deleteSession(flagged.sessionId);

    const found = await findSessionByThread("CIDX5", "7500.0001");
    assert.equal(found?.sessionId, real.sessionId);
  });

  it("indexes and un-indexes an unflagged session as before", async () => {
    const plain = await createSession(opts("CIDX6", "7600.0001", "7600.0001", "UOWNER"));
    assert.equal("threadIndexed" in plain, false);
    assert.equal((await findSessionByThread("CIDX6", "7600.0001"))?.sessionId, plain.sessionId);

    await updateSession(plain.sessionId, { responseTs: "7600.0002" });
    assert.equal((await findSessionByThread("CIDX6", "7600.0002"))?.sessionId, plain.sessionId);

    await deleteSession(plain.sessionId);
    assert.equal(await findSessionByThread("CIDX6", "7600.0001"), null);
  });
});

describe("isReactionSession", () => {
  it("reads the creating trigger's type", () => {
    assert.equal(isReactionSession({ trigger: { type: "reactions" } }), true);
    assert.equal(isReactionSession({ trigger: { type: "directMessages" } }), false);
  });

  it("stays true after a later turn rewrote triggerType", () => {
    assert.equal(
      isReactionSession({ trigger: { type: "reactions" }, triggerType: "mentions" }),
      true,
    );
  });

  it("falls back to triggerType when there is no trigger", () => {
    assert.equal(isReactionSession({ triggerType: "reactions" }), true);
    assert.equal(isReactionSession({ triggerType: "mentions" }), false);
    assert.equal(isReactionSession({}), false);
  });
});

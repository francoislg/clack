import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdirSync, mkdtempSync } from "node:fs";
import { z } from "zod";
import {
  tool,
  type SDKAssistantMessage,
  type SDKMessage,
  type SDKResultError,
  type SDKResultSuccess,
} from "@anthropic-ai/claude-agent-sdk";
import { stub } from "../../testStubs.js";
import { WebClient } from "@slack/web-api";
import { createTestClackSdk } from "../testHelpers.js";
import type {
  ClackSdk,
  ClackSdkDeps,
  AttentionLevel,
  ThreadEngagementOrigin,
  TurnContext,
} from "../sdk.js";
import type { RolesConfig } from "../../roles.js";
import type { CronJob } from "../../cronJobs.js";
import {
  registerConnectionActionExecutor,
  registerConnectionFeature,
  registerConnectionProvider,
  type ConnectionActionExecutor,
  type ConnectionFeatureSpec,
  type ConnectionProviderSpec,
} from "../../connections/registry.js";
import { connectionsFetch, connectionsFetchBytes } from "../../connections/fetch.js";
import {
  issueCallContext,
  resetCallContextsForTesting,
  type CallContextEntry,
} from "../../connections/callContext.js";
import { stageConnectionAction } from "../../connections/pendingActions.js";
import { registerPluginRefKind } from "../../slack/pluginRefKinds.js";
import { logger } from "../../logger.js";
import { getConfig, type Config } from "../../config.js";
import { findOpenCodeChannel, type CodeChannelEntry } from "../../codeChannels/registry.js";

vi.mock("../../connections/registry.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../connections/registry.js")>()),
  registerConnectionProvider: vi.fn(),
  registerConnectionFeature: vi.fn(),
  registerConnectionActionExecutor: vi.fn(),
}));
vi.mock("../../connections/fetch.js", () => ({
  connectionsFetch: vi.fn(),
  connectionsFetchBytes: vi.fn(),
}));
vi.mock("../../connections/pendingActions.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../connections/pendingActions.js")>()),
  stageConnectionAction: vi.fn(),
}));
vi.mock("../../config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../config.js")>()),
  getConfig: vi.fn(),
}));
vi.mock("../../codeChannels/registry.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../codeChannels/registry.js")>()),
  findOpenCodeChannel: vi.fn(),
}));
vi.mock("../../slack/pluginRefKinds.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../slack/pluginRefKinds.js")>()),
  registerPluginRefKind: vi.fn(),
}));

const EMPTY_ROLES: RolesConfig = { owner: null, admins: [], devs: [] };

type ScriptedStep =
  | { kind: "assistant"; text: string }
  | { kind: "success"; text: string; inputTokens: number; outputTokens: number }
  | { kind: "apiError"; text: string }
  | { kind: "error"; subtype: "error_max_turns" | "error_during_execution" };

/** Drive `askClaude` against a deterministic sequence of SDK messages. */
function scriptedQueryResult(steps: ScriptedStep[]): ReturnType<ClackSdkDeps["clackQuery"]> {
  async function* gen(): AsyncGenerator<SDKMessage, void, void> {
    for (const step of steps) {
      if (step.kind === "assistant") {
        yield stub<SDKAssistantMessage>({
          type: "assistant",
          message: { content: [{ type: "text", text: step.text }] },
        });
      } else if (step.kind === "success") {
        yield stub<SDKResultSuccess>({
          type: "result",
          subtype: "success",
          is_error: false,
          result: step.text,
          usage: { input_tokens: step.inputTokens, output_tokens: step.outputTokens },
        });
      } else if (step.kind === "apiError") {
        yield stub<SDKResultSuccess>({
          type: "result",
          subtype: "success",
          is_error: true,
          result: step.text,
          usage: { input_tokens: 0, output_tokens: 0 },
        });
      } else {
        yield stub<SDKResultError>({
          type: "result",
          subtype: step.subtype,
          is_error: true,
          errors: [],
          usage: { input_tokens: 0, output_tokens: 0 },
        });
      }
    }
  }
  return gen();
}

describe("ClackSdk", () => {
  function makeSdk(pluginName = "test-plugin", deps?: Partial<ClackSdkDeps>) {
    const dataDir = mkdtempSync(join(tmpdir(), "clack-sdk-test-"));
    return createTestClackSdk(pluginName, dataDir, deps);
  }

  describe("secrets", () => {
    it("get reads the key from the plugin's own secrets", () => {
      const readPluginSecret = vi.fn<NonNullable<ClackSdkDeps["readPluginSecret"]>>();
      readPluginSecret.mockReturnValue("v");
      const { sdk } = makeSdk("charts", { readPluginSecret });

      const result = sdk.secrets.get("K");

      expect(readPluginSecret).toHaveBeenCalledWith("charts", "K");
      expect(result).toBe("v");
    });
  });

  describe("files", () => {
    it("create writes through createFile in the plugin's downloads folder", async () => {
      const createFile = vi.fn<NonNullable<ClackSdkDeps["createFile"]>>();
      createFile.mockResolvedValue("/downloads/plugin:charts/a-1.png");
      const { sdk } = makeSdk("charts", { createFile });
      const buf = Buffer.from("png");

      const result = await sdk.files.create("a.png", buf);

      expect(createFile).toHaveBeenCalledWith({
        root: "downloads",
        owner: "plugin:charts",
        name: "a.png",
        data: buf,
      });
      expect(result).toBe("/downloads/plugin:charts/a-1.png");
    });

    it("reservePath reserves through reservePath in the plugin's downloads folder", async () => {
      const reservePath = vi.fn<NonNullable<ClackSdkDeps["reservePath"]>>();
      reservePath.mockResolvedValue("/downloads/plugin:charts/out.mp4");
      const { sdk } = makeSdk("charts", { reservePath });

      const result = await sdk.files.reservePath("out.mp4");

      expect(reservePath).toHaveBeenCalledWith({
        root: "downloads",
        owner: "plugin:charts",
        name: "out.mp4",
      });
      expect(result).toBe("/downloads/plugin:charts/out.mp4");
    });

    describe("open", () => {
      const RESULT = { content: [{ type: "text" as const, text: "opened" }] };

      beforeEach(() => {
        resetCallContextsForTesting();
      });

      function setup() {
        const openFile = vi.fn<NonNullable<ClackSdkDeps["openFile"]>>();
        openFile.mockResolvedValue(RESULT);
        const { sdk } = makeSdk("drive", { openFile });
        const load = vi.fn<() => Promise<{ ok: true; bytes: Buffer }>>();
        const file = {
          name: "a.pdf",
          mimeType: "application/pdf",
          sourceId: "F1",
          version: "v1",
          load,
        };
        return { sdk, openFile, file };
      }

      function entry(overrides: Partial<CallContextEntry>): CallContextEntry {
        return {
          requesterId: "U1",
          conversation: "dm",
          pluginName: "drive",
          sessionId: "S1",
          ...overrides,
        };
      }

      it("opens in the requester's private folder in their own private conversation", async () => {
        const { sdk, openFile, file } = setup();
        const ctx = issueCallContext(entry({ privateConversationOwner: "U1" }));

        const result = await sdk.files.open(ctx, file);

        expect(openFile).toHaveBeenCalledWith({
          ...file,
          scope: { kind: "private", userId: "U1", sessionId: "S1" },
        });
        expect(result).toBe(RESULT);
      });

      it("opens in the shared folder when the call used another user's grant", async () => {
        const { sdk, openFile, file } = setup();
        const ctx = issueCallContext(entry({ grantUserId: "U2", privateConversationOwner: "U1" }));

        const result = await sdk.files.open(ctx, file);

        expect(openFile).toHaveBeenCalledWith({
          ...file,
          scope: { kind: "shared", sessionId: "S1" },
        });
        expect(result).toBe(RESULT);
      });

      it("opens in the shared folder outside a private conversation", async () => {
        const { sdk, openFile, file } = setup();
        const ctx = issueCallContext(entry({}));

        await sdk.files.open(ctx, file);

        expect(openFile).toHaveBeenCalledWith({
          ...file,
          scope: { kind: "shared", sessionId: "S1" },
        });
      });

      it("refuses an unknown context", async () => {
        const { sdk, openFile, file } = setup();

        const result = await sdk.files.open({ callId: "nope" }, file);

        expect(result.isError).toBe(true);
        expect(openFile).not.toHaveBeenCalled();
      });

      it("refuses a call outside a session", async () => {
        const { sdk, openFile, file } = setup();
        const ctx = issueCallContext(entry({ sessionId: undefined }));

        const result = await sdk.files.open(ctx, file);

        expect(result.isError).toBe(true);
        expect(openFile).not.toHaveBeenCalled();
      });
    });
  });

  describe("path traversal validation", () => {
    it("rejects ../ in readFile", async () => {
      const { sdk } = makeSdk();
      await assert.rejects(() => sdk.readFile("../other/data.json"), /Path traversal/);
    });

    it("rejects ../ in writeFile", async () => {
      const { sdk } = makeSdk();
      await assert.rejects(() => sdk.writeFile("../escape.json", "{}"), /Path traversal/);
    });

    it("rejects absolute paths in readFile", async () => {
      const { sdk } = makeSdk();
      await assert.rejects(() => sdk.readFile("/etc/passwd"), /Absolute paths/);
    });

    it("rejects absolute paths in writeFile", async () => {
      const { sdk } = makeSdk();
      await assert.rejects(() => sdk.writeFile("/tmp/evil.json", "{}"), /Absolute paths/);
    });

    it("allows simple relative paths", async () => {
      const { sdk } = makeSdk();
      const result = await sdk.readFile("scores.json");
      assert.equal(result, null); // file doesn't exist, but no error
    });

    it("allows nested relative paths", async () => {
      const { sdk } = makeSdk();
      await sdk.writeFile("subdir/data.json", '{"ok":true}');
      const result = await sdk.readFile("subdir/data.json");
      assert.equal(result, '{"ok":true}');
    });
  });

  describe("scoped file I/O", () => {
    it("writes and reads a file within plugin data dir", async () => {
      const { sdk } = makeSdk("trivia");
      await sdk.writeFile("questions.json", "[]");
      const content = await sdk.readFile("questions.json");
      assert.equal(content, "[]");
    });

    it("returns null for non-existent file", async () => {
      const { sdk } = makeSdk();
      const result = await sdk.readFile("missing.json");
      assert.equal(result, null);
    });
  });

  describe("readFileBuffer", () => {
    it("reads a file's bytes as a Buffer", async () => {
      const { sdk } = makeSdk();
      await sdk.writeFile("db.bin", "MMDB");
      const result = await sdk.readFileBuffer("db.bin");
      assert.ok(Buffer.isBuffer(result));
      assert.deepEqual(result, Buffer.from("MMDB"));
    });

    it("returns null for a non-existent file", async () => {
      const { sdk } = makeSdk();
      const result = await sdk.readFileBuffer("missing.mmdb");
      assert.equal(result, null);
    });

    it("rejects path traversal", async () => {
      const { sdk } = makeSdk();
      await assert.rejects(() => sdk.readFileBuffer("../other/data.mmdb"), /Path traversal/);
    });

    it("rejects absolute paths", async () => {
      const { sdk } = makeSdk();
      await assert.rejects(() => sdk.readFileBuffer("/etc/passwd"), /Absolute paths/);
    });
  });

  describe("readFileOrSeed", () => {
    it("returns existing content without overwriting", async () => {
      const { sdk } = makeSdk();
      await sdk.writeFile("config.json", '{"existing":true}');
      const result = await sdk.readFileOrSeed("config.json", '{"default":true}');
      assert.equal(result, '{"existing":true}');
    });

    it("seeds the default when the file is missing", async () => {
      const { sdk } = makeSdk();
      const result = await sdk.readFileOrSeed("config.json", '{"default":true}');
      assert.equal(result, '{"default":true}');
      assert.equal(await sdk.readFile("config.json"), '{"default":true}');
    });

    it("returns the default and does not throw when the seed write fails", async () => {
      const { sdk } = makeSdk();
      const writeErr = new Error("EACCES: permission denied");
      const spy = vi.spyOn(sdk, "writeFile").mockRejectedValue(writeErr);
      const result = await sdk.readFileOrSeed("config.json", '{"default":true}');
      assert.equal(result, '{"default":true}');
      spy.mockRestore();
    });
  });

  describe("instruction registration", () => {
    it("auto-prefixes instruction filenames", () => {
      const { sdk, harvest } = makeSdk("trivia");
      sdk.addInlineInstruction("user", "instructions", "You have trivia tools");
      const result = harvest();
      assert.equal(result.instructions.length, 1);
      assert.equal(result.instructions[0].filename, "trivia__instructions.md");
      assert.equal(result.instructions[0].role, "user");
      assert.equal(result.instructions[0].content, "You have trivia tools");
    });

    it("collects multiple instructions", () => {
      const { sdk, harvest } = makeSdk("trivia");
      sdk.addInlineInstruction("user", "basic", "Basic instructions");
      sdk.addInlineInstruction("dev", "admin", "Admin instructions");
      const result = harvest();
      assert.equal(result.instructions.length, 2);
      assert.equal(result.instructions[0].filename, "trivia__basic.md");
      assert.equal(result.instructions[1].filename, "trivia__admin.md");
      assert.equal(result.instructions[1].role, "dev");
    });
  });

  describe("topic instruction registration", () => {
    it("stores a topic-scoped virtual default with prefixed key", () => {
      const { sdk, harvest } = makeSdk("trivia");
      sdk.addPluginInstruction("user", "persona", "PERSONA: ...");
      const result = harvest();
      assert.equal(result.instructions.length, 1);
      assert.equal(result.instructions[0].filename, "topics/trivia/trivia__persona.md");
      assert.equal(result.instructions[0].role, "user");
      assert.equal(result.instructions[0].content, "PERSONA: ...");
    });

    it("collects multiple topic files from one plugin", () => {
      const { sdk, harvest } = makeSdk("trivia");
      sdk.addPluginInstruction("user", "persona", "P");
      sdk.addPluginInstruction("user", "reveal-tone", "R");
      const result = harvest();
      assert.equal(result.instructions.length, 2);
      const keys = result.instructions.map((i) => i.filename).sort();
      assert.deepEqual(keys, [
        "topics/trivia/trivia__persona.md",
        "topics/trivia/trivia__reveal-tone.md",
      ]);
    });

    it("two plugins with a same-named group produce non-colliding keys", () => {
      const { sdk: a, harvest: ha } = makeSdk("trivia");
      const { sdk: b, harvest: hb } = makeSdk("weather");
      a.registerToolGroup("shared", { description: "d" }).addInstruction("user", "rules", "A");
      b.registerToolGroup("shared", { description: "d" }).addInstruction("user", "rules", "B");
      assert.equal(ha().instructions[0].filename, "topics/trivia+shared/trivia__rules.md");
      assert.equal(hb().instructions[0].filename, "topics/weather+shared/weather__rules.md");
    });

    it("baseline addInlineInstruction is unaffected by topic registration", () => {
      const { sdk, harvest } = makeSdk("trivia");
      sdk.addInlineInstruction("user", "trivia-check", "baseline");
      sdk.addPluginInstruction("user", "persona", "topic");
      const result = harvest();
      assert.equal(result.instructions.length, 2);
      const baseline = result.instructions.find((i) => i.filename === "trivia__trivia-check.md");
      const topic = result.instructions.find(
        (i) => i.filename === "topics/trivia/trivia__persona.md",
      );
      assert.ok(baseline);
      assert.ok(topic);
      assert.equal(baseline.content, "baseline");
      assert.equal(topic.content, "topic");
    });
  });

  describe("tool registration", () => {
    it("records tools with minRole", () => {
      const { sdk, harvest } = makeSdk("trivia");
      const testTool = tool(
        "test_tool",
        "A test tool",
        {
          input: z.string().optional(),
        },
        async () => ({ content: [{ type: "text" as const, text: "ok" }] }),
      );
      sdk.registerInlineTool("member", testTool, "Running test tool {input}");
      const result = harvest();
      assert.equal(result.tools.length, 1);
      assert.equal(result.tools[0].minRole, "member");
      assert.equal(result.toolMappings.get("test_tool"), "Running test tool {input}");
    });

    it("defaults serverKey to undefined for registerInlineTool", () => {
      const { sdk, harvest } = makeSdk("trivia");
      const open = tool(
        "open_tool",
        "An always-available tool",
        { input: z.string().optional() },
        async () => ({ content: [{ type: "text" as const, text: "ok" }] }),
      );
      sdk.registerInlineTool("admin", open, "Open label");
      const result = harvest();
      assert.equal(result.tools[0].serverKey, undefined);
    });
  });

  describe("connection-gated tools", () => {
    function docsTool(name: string) {
      return tool(name, name, { q: z.string() }, async () => ({
        content: [{ type: "text" as const, text: "ok" }],
      }));
    }

    it("records the required connection with the plugin's full feature id", () => {
      const { sdk, harvest } = makeSdk("google");
      sdk.registerInlineTool("member", docsTool("search_drive"), "Searching docs", {
        requires: { connection: { provider: "google", feature: "docs" } },
      });
      const handle = sdk.registerToolGroup("admin", { description: "admin" });
      handle.registerTool("admin", docsTool("audit_docs"), "Auditing", {
        requires: { connection: { provider: "google", feature: "audit" } },
      });

      const [searchDrive, auditDocs] = harvest().tools;
      expect(searchDrive?.requiresConnection).toEqual({
        provider: "google",
        feature: "google:docs",
      });
      expect(auditDocs?.requiresConnection).toEqual({
        provider: "google",
        feature: "google:audit",
      });
    });

    it("carries the declared shareInThread onto the required connection", () => {
      const { sdk, harvest } = makeSdk("google");
      const shareInThread = { resourceArg: "q", resourceId: (value: string) => value };
      sdk.registerInlineTool("member", docsTool("read_doc"), "Reading doc", {
        requires: { connection: { provider: "google", feature: "docs", shareInThread } },
      });

      const [readDoc] = harvest().tools;
      expect(readDoc?.requiresConnection?.shareInThread).toBe(shareInThread);
    });

    it("records a tool's declared redaction and no connection when none is required", () => {
      const { sdk, harvest } = makeSdk("google");
      sdk.registerInlineTool("member", { ...docsTool("ping"), redact: { args: ["q"] } }, "Pinging");

      const [ping] = harvest().tools;
      expect(ping?.redact).toEqual({ args: ["q"] });
      expect(ping?.requiresConnection).toBeUndefined();
    });
  });

  describe("connections and reference kinds", () => {
    const PROVIDER = stub<ConnectionProviderSpec>({ key: "google" });

    it("registers providers and features under the plugin's own name", () => {
      vi.mocked(registerConnectionProvider).mockReturnValue({ ok: true });
      vi.mocked(registerConnectionFeature).mockReturnValue({ ok: false, error: "nope" });
      const { sdk } = makeSdk("google");
      const feature = { provider: "google", key: "docs", label: "Docs", scopes: ["s"] };

      const provider = sdk.registerConnectionProvider(PROVIDER);
      const featureResult = sdk.registerConnectionFeature(feature);

      expect(registerConnectionProvider).toHaveBeenCalledWith("google", PROVIDER);
      expect(registerConnectionFeature).toHaveBeenCalledWith("google", feature);
      expect(provider).toEqual({ ok: true });
      expect(featureResult).toEqual({ ok: false, error: "nope" });
    });

    it("passes a feature's Where and Minimum role defaults through", () => {
      vi.mocked(registerConnectionFeature).mockReturnValue({ ok: true });
      const { sdk } = makeSdk("google");
      const feature: ConnectionFeatureSpec = {
        provider: "google",
        key: "calendar-edit",
        label: "Calendar editing",
        scopes: ["s"],
        defaultWhere: ["dm", "scheduled"],
        defaultMinRole: "dev",
      };

      expect(sdk.registerConnectionFeature(feature)).toEqual({ ok: true });
      expect(registerConnectionFeature).toHaveBeenCalledWith("google", feature);
    });

    it("has no member that registers a plugin's own permission", () => {
      const { sdk } = makeSdk("google");
      expect(Object.keys(sdk).filter((key) => /permission/i.test(key))).toEqual([]);
    });

    describe("registerConnectionToolMappings", () => {
      const MAPPING = { default: "Checking Acme", group: "Checking Acme" };

      it("stores a valid mapping under its feature key", () => {
        const { sdk, harvest } = makeSdk("acme");

        const result = sdk.registerConnectionToolMappings("admin", MAPPING);

        expect(result).toEqual({ ok: true });
        expect(harvest().connectionToolMappings.get("admin")).toEqual(MAPPING);
      });

      it("refuses a mapping without a default and stores nothing", () => {
        const { sdk, harvest } = makeSdk("acme");

        const result = sdk.registerConnectionToolMappings(
          "admin",
          stub<Parameters<typeof sdk.registerConnectionToolMappings>[1]>({
            group: "Checking Acme",
          }),
        );

        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.error).toContain("admin");
        expect(result.error).toContain("default");
        expect(harvest().connectionToolMappings.size).toBe(0);
      });

      it("refuses an unknown top-level key", () => {
        const { sdk } = makeSdk("acme");

        const withUnknownKey = { ...MAPPING, labels: {} };

        const result = sdk.registerConnectionToolMappings("admin", withUnknownKey);

        expect(result.ok).toBe(false);
        if (result.ok) return;
        expect(result.error).toContain("labels");
      });

      it("refuses a second mapping for the same feature and keeps the first", () => {
        const { sdk, harvest } = makeSdk("acme");

        sdk.registerConnectionToolMappings("admin", MAPPING);
        const second = sdk.registerConnectionToolMappings("admin", { default: "Other" });

        expect(second.ok).toBe(false);
        expect(harvest().connectionToolMappings.get("admin")).toEqual(MAPPING);
      });

      it("refuses a feature key containing ':'", () => {
        const { sdk } = makeSdk("acme");

        expect(sdk.registerConnectionToolMappings("acme:admin", MAPPING).ok).toBe(false);
      });

      it("refuses a blank feature key", () => {
        const { sdk } = makeSdk("acme");

        expect(sdk.registerConnectionToolMappings("  ", MAPPING).ok).toBe(false);
      });

      it("refuses a feature key with uppercase letters", () => {
        const { sdk } = makeSdk("acme");

        expect(sdk.registerConnectionToolMappings("Admin", MAPPING).ok).toBe(false);
      });

      it("starts empty on a fresh SDK and accepts the feature again", () => {
        makeSdk("acme").sdk.registerConnectionToolMappings("admin", MAPPING);
        const { sdk, harvest } = makeSdk("acme");

        expect(harvest().connectionToolMappings.size).toBe(0);
        expect(sdk.registerConnectionToolMappings("admin", MAPPING)).toEqual({ ok: true });
      });
    });

    it("fetches through core with the plugin's own name", async () => {
      vi.mocked(connectionsFetch).mockResolvedValue({
        ok: true,
        status: 200,
        headers: [],
        body: "{}",
      });
      const { sdk } = makeSdk("google");
      const ctx = { callId: "c" };
      const init = { method: "POST", body: "x" };

      const result = await sdk.connections.fetch(ctx, "google", "https://a.example.com/x", init);

      expect(connectionsFetch).toHaveBeenCalledWith(
        "google",
        ctx,
        "google",
        "https://a.example.com/x",
        init,
      );
      expect(result).toEqual({ ok: true, status: 200, headers: [], body: "{}" });
    });

    it("fetches bytes through core with the plugin's own name", async () => {
      const body = Buffer.from("pdf");
      vi.mocked(connectionsFetchBytes).mockResolvedValue({
        ok: true,
        status: 200,
        headers: [],
        body,
      });
      const { sdk } = makeSdk("google");
      const ctx = { callId: "c" };
      const init = { method: "GET" };

      const result = await sdk.connections.fetchBytes(
        ctx,
        "google",
        "https://a.example.com/f",
        init,
      );

      expect(connectionsFetchBytes).toHaveBeenCalledWith(
        "google",
        ctx,
        "google",
        "https://a.example.com/f",
        init,
      );
      expect(result).toEqual({ ok: true, status: 200, headers: [], body });
    });

    it("registers a connection action executor under the plugin's own name", () => {
      const { sdk } = makeSdk("google");
      const executor = vi.fn<ConnectionActionExecutor>();

      sdk.connections.registerAction("send", executor);

      expect(registerConnectionActionExecutor).toHaveBeenCalledWith("google", "send", executor);
    });

    it("passes the payload, context and choice through to the plugin's executor", async () => {
      const { sdk } = makeSdk("google");
      const executor = vi.fn<ConnectionActionExecutor>();
      executor.mockResolvedValue({ ok: true, text: "done" });
      sdk.connections.registerAction("respond", executor);
      const registered = vi.mocked(registerConnectionActionExecutor).mock.lastCall?.[2];
      const payload = { eventId: "evt1" };
      const ctx: TurnContext = { callId: "c", requesterId: "U1", conversation: "channel" };

      await registered?.(payload, ctx, "accepted");

      expect(executor).toHaveBeenCalledWith(payload, ctx, "accepted");
    });

    it("stages a connection action through core with the plugin's own name", async () => {
      vi.mocked(stageConnectionAction).mockResolvedValue({ ok: false, error: "nope" });
      const { sdk } = makeSdk("google");
      const ctx = { callId: "c" };
      const action = { key: "send", payload: { to: "x" }, summary: "Send it" };

      const result = await sdk.connections.stageAction(ctx, action);

      expect(stageConnectionAction).toHaveBeenCalledWith("google", ctx, action);
      expect(result).toEqual({ ok: false, error: "nope" });
    });

    it("registers a reference kind whose reader must be one of the plugin's tools", () => {
      vi.mocked(registerPluginRefKind).mockReturnValue({ ok: true });
      const { sdk } = makeSdk("google");
      sdk.registerInlineTool(
        "member",
        tool("read_doc", "read", { url: z.string() }, async () => ({
          content: [{ type: "text" as const, text: "ok" }],
        })),
        "Reading",
      );
      const spec = { key: "doc", pattern: /docs\/d\/([\w-]+)/, reader: "read_doc", mustOpen: true };

      const result = sdk.registerRefKind(spec);

      expect(result).toEqual({ ok: true });
      const [pluginName, passedSpec, ownsTool] = vi.mocked(registerPluginRefKind).mock.calls[0]!;
      expect(pluginName).toBe("google");
      expect(passedSpec).toBe(spec);
      expect(ownsTool("read_doc")).toBe(true);
      expect(ownsTool("other_tool")).toBe(false);
    });
  });

  describe("tool group handles (registerToolGroup)", () => {
    it("registerToolGroup returns a handle and records the spec", () => {
      const { sdk, harvest } = makeSdk("trivia");
      const handle = sdk.registerToolGroup("management", {
        description: "Manage trivia games and seasons.",
      });
      assert.equal(handle.fullName, "trivia:management");
      const result = harvest();
      assert.equal(result.mcpServers.length, 1);
      assert.deepEqual(result.mcpServers[0], {
        key: "management",
        fullName: "trivia:management",
        kind: "onDemand",
        description: "Manage trivia games and seasons.",
      });
    });

    it("rejects duplicate names within the same plugin", () => {
      const { sdk } = makeSdk("trivia");
      sdk.registerToolGroup("management", { description: "first" });
      assert.throws(
        () => sdk.registerToolGroup("management", { description: "second" }),
        /unique within a plugin/,
      );
    });

    it("handle.registerTool records the tool with the right serverKey", () => {
      const { sdk, harvest } = makeSdk("trivia");
      const handle = sdk.registerToolGroup("management", { description: "x" });
      const t = tool("upsert_season", "Upsert a season", { slug: z.string() }, async () => ({
        content: [{ type: "text" as const, text: "ok" }],
      }));
      handle.registerTool("admin", t, "Upserting season — {slug}");
      const result = harvest();
      assert.equal(result.tools.length, 1);
      assert.equal(result.tools[0].name, "upsert_season");
      assert.equal(result.tools[0].minRole, "admin");
      assert.equal(result.tools[0].serverKey, "management");
      assert.equal(result.toolMappings.get("upsert_season"), "Upserting season — {slug}");
    });

    it("handle.addInstruction stores the file under topics/<fullName>/", () => {
      const { sdk, harvest } = makeSdk("trivia");
      const handle = sdk.registerToolGroup("management", { description: "x" });
      handle.addInstruction("admin", "manage", "...content...");
      const result = harvest();
      assert.equal(result.instructions.length, 1);
      assert.equal(result.instructions[0].filename, "topics/trivia+management/trivia__manage.md");
      assert.equal(result.instructions[0].role, "admin");
      assert.equal(result.instructions[0].content, "...content...");
    });

    it("harvest returns empty mcpServers array when none are registered", () => {
      const { harvest } = makeSdk("trivia");
      const result = harvest();
      assert.deepEqual(result.mcpServers, []);
    });
  });

  describe("inline tools and tool groups", () => {
    const echo = () =>
      tool("echo", "Echo", { text: z.string() }, async () => ({
        content: [{ type: "text" as const, text: "ok" }],
      }));

    it("registerInlineTool records the tool on the inline server", () => {
      const { sdk, harvest } = makeSdk("trivia");
      sdk.registerInlineTool("member", echo(), "Echoing {text}");
      const result = harvest();
      expect(result.tools).toHaveLength(1);
      expect(result.tools[0]).toMatchObject({ name: "echo", minRole: "member" });
      expect(result.tools[0].serverKey).toBeUndefined();
      expect(result.toolMappings.get("echo")).toBe("Echoing {text}");
    });

    it("inlineToolName is mcp__<plugin>__<tool>", () => {
      const { sdk } = makeSdk("trivia");
      expect(sdk.inlineToolName("list_games")).toBe("mcp__trivia__list_games");
    });

    it.each([
      [
        "registerToolGroup",
        (sdk: ClackSdk, name: string) => sdk.registerToolGroup(name, { description: "d" }),
      ],
      ["registerCronToolGroup", (sdk: ClackSdk, name: string) => sdk.registerCronToolGroup(name)],
    ] as const)("%s rejects an empty name and a name with ':' or '+'", (_label, register) => {
      const { sdk } = makeSdk("trivia");
      expect(() => register(sdk, "")).toThrow(/non-empty name/);
      expect(() => register(sdk, "trivia:rounds")).toThrow(/must not contain ':'/);
      expect(() => register(sdk, "trivia+rounds")).toThrow(/must not contain '\+'/);
    });

    it("rejects a group name reused across kinds", () => {
      const { sdk } = makeSdk("trivia");
      sdk.registerToolGroup("rounds", { description: "d" });
      expect(() => sdk.registerCronToolGroup("rounds")).toThrow(/unique within a plugin/);
      sdk.registerCronToolGroup("prep");
      expect(() => sdk.registerToolGroup("prep", { description: "d" })).toThrow(
        /unique within a plugin/,
      );
    });

    it("registerToolGroup rejects an empty or whitespace description", () => {
      const { sdk } = makeSdk("trivia");
      expect(() => sdk.registerToolGroup("management", { description: "" })).toThrow(
        /non-empty description/,
      );
      expect(() => sdk.registerToolGroup("management", { description: "   " })).toThrow(
        /non-empty description/,
      );
    });

    it.each([
      ["onDemand", (sdk: ClackSdk) => sdk.registerToolGroup("rounds", { description: "d" })],
      ["cron", (sdk: ClackSdk) => sdk.registerCronToolGroup("rounds")],
    ] as const)(
      "a %s handle binds tools, names them and stores its instructions",
      (kind, register) => {
        const { sdk, harvest } = makeSdk("trivia");
        const handle = register(sdk);
        handle.registerTool("admin", echo(), "Echoing");
        handle.addInstruction("admin", "rules", "content");

        expect(handle).toMatchObject({ fullName: "trivia:rounds", pluginName: "trivia", kind });
        expect(handle.toolName("post_questions")).toBe("mcp__trivia_rounds__post_questions");
        const result = harvest();
        expect(result.tools[0]).toMatchObject({
          name: "echo",
          minRole: "admin",
          serverKey: "rounds",
        });
        expect(result.instructions).toEqual([
          { role: "admin", filename: "topics/trivia+rounds/trivia__rules.md", content: "content" },
        ]);
        expect(result.mcpServers).toEqual([
          kind === "cron"
            ? { key: "rounds", fullName: "trivia:rounds", kind: "cron" }
            : { key: "rounds", fullName: "trivia:rounds", kind: "onDemand", description: "d" },
        ]);
      },
    );

    it("addInlineInstruction stores a baseline file and addPluginInstruction the plugin topic", () => {
      const { sdk, harvest } = makeSdk("trivia");
      sdk.addInlineInstruction("user", "basics", "a");
      sdk.addPluginInstruction("user", "persona", "b");
      expect(harvest().instructions).toEqual([
        { role: "user", filename: "trivia__basics.md", content: "a" },
        { role: "user", filename: "topics/trivia/trivia__persona.md", content: "b" },
      ]);
    });
  });

  describe("harvest", () => {
    it("returns plugin name", () => {
      const { harvest } = makeSdk("my-plugin");
      const result = harvest();
      assert.equal(result.name, "my-plugin");
    });

    it("produces an MCP server named after the plugin", () => {
      const { harvest } = makeSdk("weather");
      const result = harvest();
      assert.equal(result.mcpServer.name, "weather");
      assert.equal(result.mcpServer.type, "sdk");
    });

    it("includes registered tools in the MCP server instance", () => {
      const { sdk, harvest } = makeSdk("weather");
      const forecast = tool("forecast", "Get a forecast", { city: z.string() }, async () => ({
        content: [{ type: "text" as const, text: "sunny" }],
      }));
      sdk.registerInlineTool("member", forecast, "Checking weather in {city}");
      const result = harvest();
      // The SDK wraps tools into a server; the `tools` field from harvest still exposes the
      // registered-tool shape for the host to assemble / wrap / role-gate as it sees fit.
      assert.equal(result.tools.length, 1);
      assert.equal(result.tools[0].name, "forecast");
      assert.equal(result.mcpServer.name, "weather");
    });
  });

  describe("dmOwner", () => {
    it("posts to the resolved DM channel for the configured owner", async () => {
      const client = new WebClient();
      const postSpy = vi.spyOn(client.chat, "postMessage").mockImplementation(async () => ({
        ok: true,
        ts: "123.456",
      }));
      const { sdk } = makeSdk("trivia", {
        getSlackClient: () => client,
        loadRoles: async () => ({ owner: "U_OWNER", admins: [], devs: [] }),
        openDmChannel: async () => "D_OWNER",
      });

      const result = await sdk.dmOwner("Hello owner");

      assert.deepEqual(result, { ok: true });
      assert.equal(postSpy.mock.calls.length, 1);
      const args = postSpy.mock.calls[0][0];
      assert.equal(args?.channel, "D_OWNER");
      const text = args && "text" in args ? (args.text ?? "") : "";
      assert.equal(text, "Hello owner");
    });

    it("fails cleanly when the Slack client is not connected", async () => {
      const { sdk } = makeSdk("trivia", { getSlackClient: () => null });
      const result = await sdk.dmOwner("hi");
      assert.equal(result.ok, false);
      if (!result.ok) assert.match(result.error, /not connected/);
    });

    it("fails cleanly when no owner is configured", async () => {
      const client = new WebClient();
      const postSpy = vi
        .spyOn(client.chat, "postMessage")
        .mockImplementation(async () => ({ ok: true }));
      const { sdk } = makeSdk("trivia", {
        getSlackClient: () => client,
        loadRoles: async () => EMPTY_ROLES,
      });
      const result = await sdk.dmOwner("hi");
      assert.equal(result.ok, false);
      if (!result.ok) assert.match(result.error, /No owner is configured/);
      assert.equal(postSpy.mock.calls.length, 0);
    });

    it("fails cleanly when the DM channel cannot be opened", async () => {
      const client = new WebClient();
      const postSpy = vi
        .spyOn(client.chat, "postMessage")
        .mockImplementation(async () => ({ ok: true }));
      const { sdk } = makeSdk("trivia", {
        getSlackClient: () => client,
        loadRoles: async () => ({ owner: "U_OWNER", admins: [], devs: [] }),
        openDmChannel: async () => null,
      });
      const result = await sdk.dmOwner("hi");
      assert.equal(result.ok, false);
      if (!result.ok) assert.match(result.error, /Could not open a DM/);
      assert.equal(postSpy.mock.calls.length, 0);
    });

    it("returns the error string when chat.postMessage throws", async () => {
      const client = new WebClient();
      vi.spyOn(client.chat, "postMessage").mockImplementation(async () => {
        throw new Error("channel_not_found");
      });
      const { sdk } = makeSdk("trivia", {
        getSlackClient: () => client,
        loadRoles: async () => ({ owner: "U_OWNER", admins: [], devs: [] }),
        openDmChannel: async () => "D_OWNER",
      });
      const result = await sdk.dmOwner("hi");
      assert.equal(result.ok, false);
      if (!result.ok) assert.match(result.error, /channel_not_found/);
    });

    it("omits unfurl flags when suppressUnfurls is not set", async () => {
      const client = new WebClient();
      const postSpy = vi.spyOn(client.chat, "postMessage").mockImplementation(async () => ({
        ok: true,
        ts: "1.0",
      }));
      const { sdk } = makeSdk("trivia", {
        getSlackClient: () => client,
        loadRoles: async () => ({ owner: "U_OWNER", admins: [], devs: [] }),
        openDmChannel: async () => "D_OWNER",
      });

      await sdk.dmOwner("hi");

      const args = postSpy.mock.calls[0][0];
      assert.ok(args);
      assert.equal("unfurl_links" in args, false);
      assert.equal("unfurl_media" in args, false);
    });

    it("sets unfurl_links and unfurl_media to false when suppressUnfurls is true", async () => {
      const client = new WebClient();
      const postSpy = vi.spyOn(client.chat, "postMessage").mockImplementation(async () => ({
        ok: true,
        ts: "1.0",
      }));
      const { sdk } = makeSdk("trivia", {
        getSlackClient: () => client,
        loadRoles: async () => ({ owner: "U_OWNER", admins: [], devs: [] }),
        openDmChannel: async () => "D_OWNER",
      });

      await sdk.dmOwner("hi", { suppressUnfurls: true });

      const args = postSpy.mock.calls[0][0];
      assert.ok(args && "unfurl_links" in args);
      assert.equal(args.unfurl_links, false);
      assert.ok(args && "unfurl_media" in args);
      assert.equal(args.unfurl_media, false);
    });
  });

  describe("dmUser", () => {
    it("posts to the DM channel for the specified user", async () => {
      const client = new WebClient();
      const postSpy = vi.spyOn(client.chat, "postMessage").mockImplementation(async () => ({
        ok: true,
        ts: "123.456",
      }));
      const { sdk } = makeSdk("trivia", {
        getSlackClient: () => client,
        openDmChannel: async () => "D_USER",
      });

      const result = await sdk.dmUser("U_USER", "Hello user");

      assert.deepEqual(result, { ok: true });
      assert.equal(postSpy.mock.calls.length, 1);
      const args = postSpy.mock.calls[0][0];
      assert.equal(args?.channel, "D_USER");
      const text = args && "text" in args ? (args.text ?? "") : "";
      assert.equal(text, "Hello user");
    });

    it("fails cleanly when the Slack client is not connected", async () => {
      const { sdk } = makeSdk("trivia", { getSlackClient: () => null });
      const result = await sdk.dmUser("U_USER", "hi");
      assert.equal(result.ok, false);
      if (!result.ok) assert.match(result.error, /not connected/);
    });

    it("fails cleanly when the DM channel cannot be opened", async () => {
      const client = new WebClient();
      const postSpy = vi
        .spyOn(client.chat, "postMessage")
        .mockImplementation(async () => ({ ok: true }));
      const { sdk } = makeSdk("trivia", {
        getSlackClient: () => client,
        openDmChannel: async () => null,
      });
      const result = await sdk.dmUser("U_USER", "hi");
      assert.equal(result.ok, false);
      if (!result.ok) assert.match(result.error, /Could not open a DM/);
      assert.equal(postSpy.mock.calls.length, 0);
    });

    it("returns the error string when chat.postMessage throws", async () => {
      const client = new WebClient();
      vi.spyOn(client.chat, "postMessage").mockImplementation(async () => {
        throw new Error("channel_not_found");
      });
      const { sdk } = makeSdk("trivia", {
        getSlackClient: () => client,
        openDmChannel: async () => "D_USER",
      });
      const result = await sdk.dmUser("U_USER", "hi");
      assert.equal(result.ok, false);
      if (!result.ok) assert.match(result.error, /channel_not_found/);
    });

    it("omits unfurl flags when suppressUnfurls is not set", async () => {
      const client = new WebClient();
      const postSpy = vi.spyOn(client.chat, "postMessage").mockImplementation(async () => ({
        ok: true,
        ts: "1.0",
      }));
      const { sdk } = makeSdk("trivia", {
        getSlackClient: () => client,
        openDmChannel: async () => "D_USER",
      });

      await sdk.dmUser("U_USER", "hi");

      const args = postSpy.mock.calls[0][0];
      assert.ok(args);
      assert.equal("unfurl_links" in args, false);
      assert.equal("unfurl_media" in args, false);
    });

    it("sets unfurl_links and unfurl_media to false when suppressUnfurls is true", async () => {
      const client = new WebClient();
      const postSpy = vi.spyOn(client.chat, "postMessage").mockImplementation(async () => ({
        ok: true,
        ts: "1.0",
      }));
      const { sdk } = makeSdk("trivia", {
        getSlackClient: () => client,
        openDmChannel: async () => "D_USER",
      });

      await sdk.dmUser("U_USER", "hi", { suppressUnfurls: true });

      const args = postSpy.mock.calls[0][0];
      assert.ok(args && "unfurl_links" in args);
      assert.equal(args.unfurl_links, false);
      assert.ok(args && "unfurl_media" in args);
      assert.equal(args.unfurl_media, false);
    });
  });

  describe("engageThread", () => {
    it("forwards a non-off level + origin + creationContext to the core helper", async () => {
      const calls: {
        channel: string;
        threadRoot: string;
        attentionLevel: AttentionLevel;
        origin: ThreadEngagementOrigin;
        creationContext?: string;
      }[] = [];
      const { sdk } = makeSdk("trivia", {
        registerThreadSession: async (channel, threadRoot, opts) => {
          calls.push({
            channel,
            threadRoot,
            attentionLevel: opts.attentionLevel,
            origin: opts.origin,
            creationContext: opts.creationContext,
          });
          return null;
        },
      });

      await sdk.engageThread("C1", "1700000000.000100", {
        attentionLevel: "high",
        origin: "opened",
        creationContext: "ctx",
      });

      assert.equal(calls.length, 1);
      assert.equal(calls[0].channel, "C1");
      assert.equal(calls[0].threadRoot, "1700000000.000100");
      assert.equal(calls[0].attentionLevel, "high");
      assert.equal(calls[0].origin, "opened");
      assert.equal(calls[0].creationContext, "ctx");
    });

    it("forwards a joined origin so the core helper can clamp it", async () => {
      const origins: ThreadEngagementOrigin[] = [];
      const { sdk } = makeSdk("trivia", {
        registerThreadSession: async (channel, threadRoot, opts) => {
          assert.equal(channel, "C1");
          assert.equal(threadRoot, "T");
          origins.push(opts.origin);
          return null;
        },
      });

      await sdk.engageThread("C1", "T", { attentionLevel: "high", origin: "joined" });

      assert.deepEqual(origins, ["joined"]);
    });

    it("is a no-op for an omitted or off attention level", async () => {
      let called = 0;
      const { sdk } = makeSdk("trivia", {
        registerThreadSession: async () => {
          called++;
          return null;
        },
      });

      await sdk.engageThread("C1", "T", { origin: "opened" });
      await sdk.engageThread("C1", "T", { attentionLevel: "off", origin: "opened" });

      assert.equal(called, 0);
    });
  });

  describe("setThreadContext", () => {
    it("forwards to the core helper and returns its result", async () => {
      const setThreadCreationContext = vi.fn<NonNullable<ClackSdkDeps["setThreadCreationContext"]>>(
        async () => true,
      );
      const { sdk } = makeSdk("trivia", { setThreadCreationContext });

      assert.equal(await sdk.setThreadContext("C1", "T", "revealed"), true);
      expect(setThreadCreationContext).toHaveBeenCalledWith("C1", "T", "revealed");
    });

    it("resolves false when the core helper is not wired", async () => {
      const { sdk } = makeSdk("trivia");
      assert.equal(await sdk.setThreadContext("C1", "T", "revealed"), false);
    });
  });

  describe("sendMessage", () => {
    it("posts a top-level channel message and returns ts + channel", async () => {
      const client = new WebClient();
      const postSpy = vi.spyOn(client.chat, "postMessage").mockImplementation(async () => ({
        ok: true,
        ts: "111.222",
        channel: "C1",
      }));
      const { sdk } = makeSdk("trivia", { getSlackClient: () => client });

      const result = await sdk.sendMessage({ channel: "C1", text: "hi" });

      assert.deepEqual(result, { ok: true, ts: "111.222", channel: "C1" });
      const args = postSpy.mock.calls[0][0];
      assert.equal(args?.channel, "C1");
      assert.equal(args && "thread_ts" in args ? args.thread_ts : undefined, undefined);
    });

    it("posts a threaded reply when threadTs is given", async () => {
      const client = new WebClient();
      const postSpy = vi
        .spyOn(client.chat, "postMessage")
        .mockImplementation(async () => ({ ok: true, ts: "9.9", channel: "C1" }));
      const { sdk } = makeSdk("trivia", { getSlackClient: () => client });

      await sdk.sendMessage({ channel: "C1", text: "reply", threadTs: "5.5" });

      const args = postSpy.mock.calls[0][0];
      assert.equal(args && "thread_ts" in args ? args.thread_ts : undefined, "5.5");
    });

    it("rejects when neither text nor blocks is supplied", async () => {
      const client = new WebClient();
      const postSpy = vi.spyOn(client.chat, "postMessage");
      const { sdk } = makeSdk("trivia", { getSlackClient: () => client });

      const result = await sdk.sendMessage({ channel: "C1" });

      assert.equal(result.ok, false);
      assert.equal(postSpy.mock.calls.length, 0);
    });

    it("fails cleanly when the Slack client is not connected", async () => {
      const { sdk } = makeSdk("trivia", { getSlackClient: () => null });
      const result = await sdk.sendMessage({ channel: "C1", text: "hi" });
      assert.equal(result.ok, false);
      if (!result.ok) assert.match(result.error, /not connected/);
    });

    it("returns the error string when chat.postMessage throws", async () => {
      const client = new WebClient();
      vi.spyOn(client.chat, "postMessage").mockImplementation(async () => {
        throw new Error("channel_not_found");
      });
      const { sdk } = makeSdk("trivia", { getSlackClient: () => client });
      const result = await sdk.sendMessage({ channel: "C1", text: "hi" });
      assert.equal(result.ok, false);
      if (!result.ok) assert.match(result.error, /channel_not_found/);
    });
  });

  describe("startThreadConversation", () => {
    type StartParams = Parameters<NonNullable<ClackSdkDeps["startThreadConversation"]>>[0];

    it("delegates to the injected dep with the resolved client and args", async () => {
      const client = new WebClient();
      const calls: StartParams[] = [];
      const { sdk } = makeSdk("trivia", {
        getSlackClient: () => client,
        startThreadConversation: async (params) => {
          calls.push(params);
        },
      });

      await sdk.startThreadConversation({
        channel: "C1",
        threadTs: "5.5",
        userId: "U1",
        prompt: "tell me more",
        additionalSystemPrompt: "ctx",
        attentionLevel: "high",
      });

      assert.equal(calls.length, 1);
      assert.equal(calls[0].client, client);
      assert.equal(calls[0].channel, "C1");
      assert.equal(calls[0].threadTs, "5.5");
      assert.equal(calls[0].userId, "U1");
      assert.equal(calls[0].pluginName, "trivia");
      assert.equal(calls[0].additionalSystemPrompt, "ctx");
      assert.equal(calls[0].attentionLevel, "high");
    });

    it("is a no-op when the dep is not wired", async () => {
      const client = new WebClient();
      const { sdk } = makeSdk("trivia", { getSlackClient: () => client });
      await assert.doesNotReject(
        sdk.startThreadConversation({ channel: "C1", threadTs: "5.5", userId: "U1", prompt: "x" }),
      );
    });

    it("is a no-op when the Slack client is not connected", async () => {
      const calls: number[] = [];
      const { sdk } = makeSdk("trivia", {
        getSlackClient: () => null,
        startThreadConversation: async () => {
          calls.push(1);
        },
      });
      await sdk.startThreadConversation({
        channel: "C1",
        threadTs: "5.5",
        userId: "U1",
        prompt: "x",
      });
      assert.equal(calls.length, 0);
    });
  });

  describe("reconcileCronJobs", () => {
    // Injected cron-store deps as vitest mocks typed from the real signatures. The store's own
    // semantics (id assignment, name trimming, null-clearing) belong to src/cronJobs.ts and are
    // covered there — these tests assert only which dep reconcile calls with which arguments.
    let findByPluginOwner: Mock<NonNullable<ClackSdkDeps["findByPluginOwner"]>>;
    let createJob: Mock<NonNullable<ClackSdkDeps["createJob"]>>;
    let updateJob: Mock<NonNullable<ClackSdkDeps["updateJob"]>>;
    let deleteJob: Mock<NonNullable<ClackSdkDeps["deleteJob"]>>;

    // Data fixture for an existing plugin-managed job returned by findByPluginOwner.
    function pluginJob(overrides: Partial<CronJob> = {}): CronJob {
      return {
        id: "job-1",
        cronExpression: "0 9 * * 1-5",
        prompt: "embedded prompt",
        createdBy: null,
        systemActor: "plugin:trivia",
        createdAt: "2026-01-01T00:00:00.000Z",
        enabled: true,
        timezone: "America/New_York",
        channel: "C123ABC",
        plugin: "trivia",
        pluginManaged: true,
        specKey: "ops:question",
        ...overrides,
      };
    }

    function makeReconcileSdk(pluginName: string) {
      return makeSdk(pluginName, { findByPluginOwner, createJob, updateJob, deleteJob });
    }

    beforeEach(() => {
      findByPluginOwner = vi.fn<NonNullable<ClackSdkDeps["findByPluginOwner"]>>();
      createJob = vi.fn<NonNullable<ClackSdkDeps["createJob"]>>();
      updateJob = vi.fn<NonNullable<ClackSdkDeps["updateJob"]>>();
      deleteJob = vi.fn<NonNullable<ClackSdkDeps["deleteJob"]>>();
      findByPluginOwner.mockResolvedValue([]);
      createJob.mockImplementation(async (params) =>
        pluginJob({
          cronExpression: params.cronExpression,
          channel: params.channel,
          prompt: params.prompt,
          createdBy: params.createdBy,
          systemActor: params.systemActor,
          timezone: params.timezone,
          plugin: params.plugin,
          pluginManaged: params.pluginManaged,
          specKey: params.specKey,
          name: params.name,
          requiredTools: params.requiredTools,
          skipConditions: params.skipConditions,
          submitResponseMode: params.submitResponseMode,
          skipDates: params.skipDates,
          attachedTopics: params.attachedTopics,
          attentionLevel: params.attentionLevel,
          jitterMinutes: params.jitterMinutes,
        }),
      );
      updateJob.mockImplementation(async (id) => pluginJob({ id }));
      deleteJob.mockResolvedValue(true);
    });

    const validSpec = {
      specKey: "ops:question",
      cronExpression: "0 9 * * 1-5",
      channel: "C123ABC",
      prompt: "embedded prompt",
      timezone: "America/New_York",
      requiredTools: ["mcp__trivia__get_ideas"],
    };

    it("creates a new spec as pluginManaged with the right owner", async () => {
      const { sdk } = makeReconcileSdk("trivia");

      await sdk.reconcileCronJobs("trivia", [validSpec]);

      expect(createJob).toHaveBeenCalledTimes(1);
      expect(createJob).toHaveBeenCalledWith(
        expect.objectContaining({
          plugin: "trivia",
          pluginManaged: true,
          specKey: "ops:question",
          cronExpression: "0 9 * * 1-5",
        }),
      );
    });

    it("passes createdBy: null and systemActor: plugin:<ownerKey> to createJob", async () => {
      const { sdk } = makeReconcileSdk("trivia");

      await sdk.reconcileCronJobs("trivia", [validSpec]);

      expect(createJob).toHaveBeenCalledWith(
        expect.objectContaining({ createdBy: null, systemActor: "plugin:trivia" }),
      );
    });

    it("empty spec list deletes all owner-managed jobs", async () => {
      const { sdk } = makeReconcileSdk("trivia");
      findByPluginOwner.mockResolvedValue([pluginJob({ id: "job-9", specKey: "ops:question" })]);

      await sdk.reconcileCronJobs("trivia", []);

      expect(deleteJob).toHaveBeenCalledWith("job-9");
      expect(createJob).not.toHaveBeenCalled();
    });

    it("updates the matching spec in place by its id instead of recreating it", async () => {
      const { sdk } = makeReconcileSdk("trivia");
      findByPluginOwner.mockResolvedValue([pluginJob({ id: "job-7", specKey: "ops:question" })]);

      await sdk.reconcileCronJobs("trivia", [
        { ...validSpec, cronExpression: "0 10 * * 1-5", prompt: "updated prompt" },
      ]);

      expect(updateJob).toHaveBeenCalledTimes(1);
      expect(updateJob).toHaveBeenCalledWith(
        "job-7",
        expect.objectContaining({ cronExpression: "0 10 * * 1-5", prompt: "updated prompt" }),
      );
      expect(createJob).not.toHaveBeenCalled();
    });

    it("removing a spec deletes the job even when admin had disabled it", async () => {
      const { sdk } = makeReconcileSdk("trivia");
      findByPluginOwner.mockResolvedValue([
        pluginJob({ id: "job-3", specKey: "ops:question", enabled: false }),
      ]);

      await sdk.reconcileCronJobs("trivia", []);

      expect(deleteJob).toHaveBeenCalledWith("job-3");
    });

    it("scopes its read and deletions to its own owner key", async () => {
      const { sdk } = makeReconcileSdk("trivia");
      findByPluginOwner.mockResolvedValue([pluginJob({ id: "trivia-1", specKey: "ops:question" })]);

      await sdk.reconcileCronJobs("trivia", []);

      // Owner scoping is delegated to findByPluginOwner: reconcile only removes jobs that read
      // returned, so jobs owned by other plugins/users (never in the result) go untouched.
      expect(findByPluginOwner).toHaveBeenCalledWith("trivia");
      expect(deleteJob).toHaveBeenCalledTimes(1);
      expect(deleteJob).toHaveBeenCalledWith("trivia-1");
    });

    it("skips invalid specs but applies valid neighbors", async () => {
      const { sdk } = makeReconcileSdk("trivia");

      await sdk.reconcileCronJobs("trivia", [
        validSpec,
        { ...validSpec, specKey: "bad", cronExpression: "not a cron" },
      ]);

      expect(createJob).toHaveBeenCalledTimes(1);
      expect(createJob).toHaveBeenCalledWith(expect.objectContaining({ specKey: "ops:question" }));
      expect(createJob).not.toHaveBeenCalledWith(expect.objectContaining({ specKey: "bad" }));
    });

    it("skips a spec with an invalid attentionLevel without dropping siblings", async () => {
      const { sdk } = makeReconcileSdk("trivia");

      await sdk.reconcileCronJobs("trivia", [
        // @ts-expect-error — testing runtime guard
        { ...validSpec, specKey: "bad", attentionLevel: "off" },
        { ...validSpec, specKey: "good", attentionLevel: "high" },
      ]);

      expect(createJob).toHaveBeenCalledTimes(1);
      expect(createJob).toHaveBeenCalledWith(
        expect.objectContaining({ specKey: "good", attentionLevel: "high" }),
      );
    });

    it("persists a spec's role on create", async () => {
      const { sdk } = makeReconcileSdk("trivia");

      await sdk.reconcileCronJobs("trivia", [{ ...validSpec, role: "dev" }]);

      expect(createJob).toHaveBeenCalledWith(expect.objectContaining({ role: "dev" }));
    });

    it("clears the role with null when a re-declared spec drops it", async () => {
      const { sdk } = makeReconcileSdk("trivia");
      findByPluginOwner.mockResolvedValue([
        pluginJob({ id: "job-6", specKey: "ops:question", role: "dev" }),
      ]);

      await sdk.reconcileCronJobs("trivia", [validSpec]);

      expect(updateJob).toHaveBeenCalledWith("job-6", expect.objectContaining({ role: null }));
    });

    it("skips a spec with a role above dev without dropping siblings", async () => {
      const { sdk } = makeReconcileSdk("trivia");

      await sdk.reconcileCronJobs("trivia", [
        // @ts-expect-error — testing runtime guard
        { ...validSpec, specKey: "bad", role: "admin" },
        { ...validSpec, specKey: "good", role: "member" },
      ]);

      expect(createJob).toHaveBeenCalledTimes(1);
      expect(createJob).toHaveBeenCalledWith(
        expect.objectContaining({ specKey: "good", role: "member" }),
      );
    });

    it("re-declaring an existing spec updates in place instead of recreating", async () => {
      const { sdk } = makeReconcileSdk("trivia");
      findByPluginOwner.mockResolvedValue([pluginJob({ id: "job-5", specKey: "ops:question" })]);

      await sdk.reconcileCronJobs("trivia", [validSpec]);

      expect(updateJob).toHaveBeenCalledTimes(1);
      expect(updateJob).toHaveBeenCalledWith(
        "job-5",
        expect.objectContaining({
          cronExpression: validSpec.cronExpression,
          prompt: validSpec.prompt,
        }),
      );
      expect(createJob).not.toHaveBeenCalled();
      expect(deleteJob).not.toHaveBeenCalled();
    });

    it("throws on non-string ownerKey", async () => {
      const { sdk } = makeReconcileSdk("trivia");
      await assert.rejects(
        () => sdk.reconcileCronJobs("", [validSpec]),
        /ownerKey must be a non-empty string/,
      );
    });

    it("rejects an ownerKey belonging to another plugin without touching the store", async () => {
      const { sdk } = makeReconcileSdk("casual-talk");

      await assert.rejects(
        () => sdk.reconcileCronJobs("trivia", []),
        /ownerKey "trivia" is not owned by plugin "casual-talk"/,
      );

      expect(findByPluginOwner).not.toHaveBeenCalled();
      expect(createJob).not.toHaveBeenCalled();
      expect(updateJob).not.toHaveBeenCalled();
      expect(deleteJob).not.toHaveBeenCalled();
    });

    it("accepts a <pluginName>:<sub-key> ownerKey and persists it as the plugin field", async () => {
      const { sdk } = makeReconcileSdk("trivia");

      await sdk.reconcileCronJobs("trivia:daily", [validSpec]);

      expect(findByPluginOwner).toHaveBeenCalledWith("trivia:daily");
      expect(createJob).toHaveBeenCalledWith(expect.objectContaining({ plugin: "trivia:daily" }));
    });

    it("rejects an ownerKey that shares the plugin name prefix without a colon", async () => {
      const { sdk } = makeReconcileSdk("trivia");

      await assert.rejects(
        () => sdk.reconcileCronJobs("trivia-extra", []),
        /ownerKey "trivia-extra" is not owned by plugin "trivia"/,
      );

      expect(findByPluginOwner).not.toHaveBeenCalled();
    });

    it("throws on non-array specs", async () => {
      const { sdk } = makeReconcileSdk("trivia");
      // @ts-expect-error — testing runtime guard
      await assert.rejects(() => sdk.reconcileCronJobs("trivia", null), /specs must be an array/);
    });

    describe("skipDates persistence", () => {
      it("creates a job with skipDates when the spec carries them", async () => {
        const { sdk } = makeReconcileSdk("trivia");
        const skipDates = [
          { date: "12-25", label: "Christmas" },
          { date: "01-01", label: "New Year's Day" },
        ];

        await sdk.reconcileCronJobs("trivia", [{ ...validSpec, skipDates }]);

        expect(createJob).toHaveBeenCalledWith(expect.objectContaining({ skipDates }));
      });

      it("omits skipDates from createJob when the spec omits them", async () => {
        const { sdk } = makeReconcileSdk("trivia");

        await sdk.reconcileCronJobs("trivia", [validSpec]);

        expect(createJob).toHaveBeenCalledTimes(1);
        expect(createJob.mock.calls[0][0]).not.toHaveProperty("skipDates");
      });

      it("updates skipDates in place on an existing job when the spec changes", async () => {
        const { sdk } = makeReconcileSdk("trivia");
        const second = [
          { date: "12-25", label: "Christmas" },
          { date: "07-01", label: "Summer Holiday" },
        ];
        findByPluginOwner.mockResolvedValue([pluginJob({ id: "job-2", specKey: "ops:question" })]);

        await sdk.reconcileCronJobs("trivia", [{ ...validSpec, skipDates: second }]);

        expect(updateJob).toHaveBeenCalledWith(
          "job-2",
          expect.objectContaining({ skipDates: second }),
        );
      });

      it("clears skipDates when a subsequent spec omits them", async () => {
        const { sdk } = makeReconcileSdk("trivia");
        findByPluginOwner.mockResolvedValue([pluginJob({ id: "job-2", specKey: "ops:question" })]);

        await sdk.reconcileCronJobs("trivia", [validSpec]);

        expect(updateJob).toHaveBeenCalledWith("job-2", expect.objectContaining({ skipDates: [] }));
      });
    });

    describe("attachedTopics propagation", () => {
      it("persists attachedTopics through createJob when the spec sets it", async () => {
        const { sdk } = makeReconcileSdk("trivia");

        await sdk.reconcileCronJobs("trivia", [{ ...validSpec, attachedTopics: ["trivia"] }]);

        expect(createJob).toHaveBeenCalledWith(
          expect.objectContaining({ attachedTopics: ["trivia"] }),
        );
      });

      it("omits attachedTopics when the spec does not set it", async () => {
        const { sdk } = makeReconcileSdk("trivia");

        await sdk.reconcileCronJobs("trivia", [validSpec]);

        expect(createJob).toHaveBeenCalledTimes(1);
        expect(createJob.mock.calls[0][0]).not.toHaveProperty("attachedTopics");
      });

      it("updates attachedTopics in place when the spec changes the value", async () => {
        const { sdk } = makeReconcileSdk("trivia");
        findByPluginOwner.mockResolvedValue([pluginJob({ id: "job-2", specKey: "ops:question" })]);

        await sdk.reconcileCronJobs("trivia", [
          { ...validSpec, attachedTopics: ["trivia", "extra"] },
        ]);

        expect(updateJob).toHaveBeenCalledWith(
          "job-2",
          expect.objectContaining({ attachedTopics: ["trivia", "extra"] }),
        );
      });

      it("clears attachedTopics when a subsequent spec omits the field", async () => {
        const { sdk } = makeReconcileSdk("trivia");
        findByPluginOwner.mockResolvedValue([pluginJob({ id: "job-2", specKey: "ops:question" })]);

        await sdk.reconcileCronJobs("trivia", [validSpec]);

        expect(updateJob).toHaveBeenCalledWith(
          "job-2",
          expect.objectContaining({ attachedTopics: [] }),
        );
      });
    });

    describe("toolGroups", () => {
      it("persists attachedTopics followed by each handle's full name, deduped", async () => {
        const { sdk } = makeReconcileSdk("trivia");
        const rounds = sdk.registerCronToolGroup("rounds");

        await sdk.reconcileCronJobs("trivia", [
          {
            ...validSpec,
            attachedTopics: ["response-rendering", "trivia:rounds"],
            toolGroups: [rounds],
          },
        ]);

        expect(createJob).toHaveBeenCalledWith(
          expect.objectContaining({ attachedTopics: ["response-rendering", "trivia:rounds"] }),
        );
      });

      it("persists a handle's full name when the spec sets no attachedTopics", async () => {
        const { sdk } = makeReconcileSdk("trivia");
        findByPluginOwner.mockResolvedValue([pluginJob({ id: "job-2", specKey: "ops:question" })]);
        const management = sdk.registerToolGroup("management", { description: "d" });

        await sdk.reconcileCronJobs("trivia", [{ ...validSpec, toolGroups: [management] }]);

        expect(updateJob).toHaveBeenCalledWith(
          "job-2",
          expect.objectContaining({ attachedTopics: ["trivia:management"] }),
        );
      });

      it("skips a spec holding another plugin's handle and leaves its job untouched", async () => {
        const { sdk } = makeReconcileSdk("trivia");
        findByPluginOwner.mockResolvedValue([pluginJob({ id: "job-2", specKey: "ops:question" })]);
        const foreign = makeSdk("idler").sdk.registerCronToolGroup("work");
        const warn = vi.spyOn(logger, "warn");

        await sdk.reconcileCronJobs("trivia", [{ ...validSpec, toolGroups: [foreign] }]);

        expect(createJob).not.toHaveBeenCalled();
        expect(updateJob).not.toHaveBeenCalled();
        expect(deleteJob).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('"idler:work"'));
      });

      it("reports a cron group none of the reconciled specs names as a load error", async () => {
        const { sdk, harvest } = makeReconcileSdk("trivia");
        const rounds = sdk.registerCronToolGroup("rounds");
        sdk.registerCronToolGroup("orphan");

        await sdk.reconcileCronJobs("trivia", [{ ...validSpec, toolGroups: [rounds] }]);

        expect(harvest().errors).toEqual([
          expect.stringContaining('Cron tool group "trivia:orphan"'),
        ]);
      });

      it("reports no load error when the plugin reconciled no spec", () => {
        const { sdk, harvest } = makeReconcileSdk("trivia");
        sdk.registerCronToolGroup("rounds");

        expect(harvest().errors).toEqual([]);
      });
    });

    describe("submitResponseMode propagation", () => {
      it("persists submitResponseMode through createJob when the spec sets it", async () => {
        const { sdk } = makeReconcileSdk("trivia");

        await sdk.reconcileCronJobs("trivia", [{ ...validSpec, submitResponseMode: "skipped" }]);

        expect(createJob).toHaveBeenCalledWith(
          expect.objectContaining({ submitResponseMode: "skipped" }),
        );
      });

      it("omits submitResponseMode when the spec does not set it", async () => {
        const { sdk } = makeReconcileSdk("trivia");

        await sdk.reconcileCronJobs("trivia", [validSpec]);

        expect(createJob).toHaveBeenCalledTimes(1);
        expect(createJob.mock.calls[0][0]).not.toHaveProperty("submitResponseMode");
      });

      it("updates submitResponseMode in place when the spec changes the value", async () => {
        const { sdk } = makeReconcileSdk("trivia");
        findByPluginOwner.mockResolvedValue([pluginJob({ id: "job-2", specKey: "ops:question" })]);

        await sdk.reconcileCronJobs("trivia", [{ ...validSpec, submitResponseMode: "skipped" }]);

        expect(updateJob).toHaveBeenCalledWith(
          "job-2",
          expect.objectContaining({ submitResponseMode: "skipped" }),
        );
      });

      it("clears submitResponseMode when a subsequent spec omits it", async () => {
        const { sdk } = makeReconcileSdk("trivia");
        findByPluginOwner.mockResolvedValue([pluginJob({ id: "job-2", specKey: "ops:question" })]);

        await sdk.reconcileCronJobs("trivia", [validSpec]);

        expect(updateJob).toHaveBeenCalledWith(
          "job-2",
          expect.objectContaining({ submitResponseMode: null }),
        );
      });
    });

    describe("model propagation", () => {
      it("passes model to createJob when the spec sets it", async () => {
        const { sdk } = makeReconcileSdk("trivia");

        await sdk.reconcileCronJobs("trivia", [{ ...validSpec, model: "claude-haiku-4-5" }]);

        expect(createJob).toHaveBeenCalledWith(
          expect.objectContaining({ model: "claude-haiku-4-5" }),
        );
      });

      it("omits model from createJob when the spec does not set it", async () => {
        const { sdk } = makeReconcileSdk("trivia");

        await sdk.reconcileCronJobs("trivia", [validSpec]);

        expect(createJob.mock.calls[0][0]).not.toHaveProperty("model");
      });

      it("updates model in place when the spec sets it", async () => {
        const { sdk } = makeReconcileSdk("trivia");
        findByPluginOwner.mockResolvedValue([pluginJob({ id: "job-2", specKey: "ops:question" })]);

        await sdk.reconcileCronJobs("trivia", [{ ...validSpec, model: "claude-haiku-4-5" }]);

        expect(updateJob).toHaveBeenCalledWith(
          "job-2",
          expect.objectContaining({ model: "claude-haiku-4-5" }),
        );
      });

      it("clears model when a subsequent spec omits it", async () => {
        const { sdk } = makeReconcileSdk("trivia");
        findByPluginOwner.mockResolvedValue([pluginJob({ id: "job-2", specKey: "ops:question" })]);

        await sdk.reconcileCronJobs("trivia", [validSpec]);

        expect(updateJob).toHaveBeenCalledWith("job-2", expect.objectContaining({ model: null }));
      });
    });

    describe("name field", () => {
      it("passes name to createJob when the spec carries one (new entry)", async () => {
        const { sdk } = makeReconcileSdk("trivia");

        await sdk.reconcileCronJobs("trivia", [{ ...validSpec, name: "Trivia: daily question" }]);

        expect(createJob).toHaveBeenCalledWith(
          expect.objectContaining({ name: "Trivia: daily question" }),
        );
      });

      it("creates a nameless job when spec omits name", async () => {
        const { sdk } = makeReconcileSdk("trivia");

        await sdk.reconcileCronJobs("trivia", [validSpec]);

        expect(createJob).toHaveBeenCalledTimes(1);
        expect(createJob.mock.calls[0][0]).not.toHaveProperty("name");
      });

      it("adopts a name on re-reconcile when the spec now has one", async () => {
        const { sdk } = makeReconcileSdk("trivia");
        findByPluginOwner.mockResolvedValue([pluginJob({ id: "job-2", specKey: "ops:question" })]);

        await sdk.reconcileCronJobs("trivia", [{ ...validSpec, name: "Game A — daily" }]);

        expect(updateJob).toHaveBeenCalledWith(
          "job-2",
          expect.objectContaining({ name: "Game A — daily" }),
        );
      });

      it("omits name from the update patch when the re-reconciled spec has none", async () => {
        const { sdk } = makeReconcileSdk("trivia");
        findByPluginOwner.mockResolvedValue([pluginJob({ id: "job-2", specKey: "ops:question" })]);

        await sdk.reconcileCronJobs("trivia", [validSpec]);

        expect(updateJob).toHaveBeenCalledTimes(1);
        expect(updateJob.mock.calls[0][1]).not.toHaveProperty("name");
      });

      it("overwrites name when the spec provides a different one", async () => {
        const { sdk } = makeReconcileSdk("trivia");
        findByPluginOwner.mockResolvedValue([
          pluginJob({ id: "job-2", specKey: "ops:question", name: "Old" }),
        ]);

        await sdk.reconcileCronJobs("trivia", [{ ...validSpec, name: "New" }]);

        expect(updateJob).toHaveBeenCalledWith("job-2", expect.objectContaining({ name: "New" }));
      });

      it("skips a spec whose name is too long", async () => {
        const { sdk } = makeReconcileSdk("trivia");
        const oversized = "x".repeat(81);

        await sdk.reconcileCronJobs("trivia", [{ ...validSpec, name: oversized }]);

        expect(createJob).not.toHaveBeenCalled();
        expect(updateJob).not.toHaveBeenCalled();
      });

      it("skips a spec whose name is whitespace-only", async () => {
        const { sdk } = makeReconcileSdk("trivia");

        await sdk.reconcileCronJobs("trivia", [{ ...validSpec, name: "   " }]);

        expect(createJob).not.toHaveBeenCalled();
      });
    });

    describe("channelless specs", () => {
      const channellessSpec = {
        specKey: "chatter",
        cronExpression: "*/15 9-16 * * 1-5",
        prompt: "Casual chatter",
        timezone: "UTC",
      };

      it("accepts a spec with no channel field", async () => {
        const { sdk } = makeReconcileSdk("casual-talk");

        await sdk.reconcileCronJobs("casual-talk", [channellessSpec]);

        expect(createJob).toHaveBeenCalledTimes(1);
        expect(createJob).toHaveBeenCalledWith(
          expect.objectContaining({ pluginManaged: true, systemActor: "plugin:casual-talk" }),
        );
        expect(createJob.mock.calls[0][0]).not.toHaveProperty("channel");
      });

      it("rejects a spec with an invalid channel string (regression for shape check)", async () => {
        const { sdk } = makeReconcileSdk("casual-talk");

        await sdk.reconcileCronJobs("casual-talk", [
          { ...channellessSpec, channel: "not-a-channel-id" },
        ]);

        expect(createJob).not.toHaveBeenCalled();
      });

      it("clears the persisted channel when a previously-bound spec is re-reconciled without one", async () => {
        const { sdk } = makeReconcileSdk("casual-talk");
        findByPluginOwner.mockResolvedValue([
          pluginJob({
            id: "job-2",
            specKey: "chatter",
            plugin: "casual-talk",
            channel: "C123ABC",
          }),
        ]);

        await sdk.reconcileCronJobs("casual-talk", [channellessSpec]);

        expect(updateJob).toHaveBeenCalledWith("job-2", expect.objectContaining({ channel: null }));
      });
    });

    describe("jitterMinutes", () => {
      it("persists jitterMinutes on create", async () => {
        const { sdk } = makeReconcileSdk("casual-talk");

        await sdk.reconcileCronJobs("casual-talk", [{ ...validSpec, jitterMinutes: 5 }]);

        expect(createJob).toHaveBeenCalledWith(expect.objectContaining({ jitterMinutes: 5 }));
      });

      it("creates a job without jitterMinutes when the spec omits it", async () => {
        const { sdk } = makeReconcileSdk("casual-talk");

        await sdk.reconcileCronJobs("casual-talk", [validSpec]);

        expect(createJob).toHaveBeenCalledTimes(1);
        expect(createJob.mock.calls[0][0]).not.toHaveProperty("jitterMinutes");
      });

      it("updates jitterMinutes in place, preserving id", async () => {
        const { sdk } = makeReconcileSdk("casual-talk");
        findByPluginOwner.mockResolvedValue([pluginJob({ id: "job-2", specKey: "ops:question" })]);

        await sdk.reconcileCronJobs("casual-talk", [{ ...validSpec, jitterMinutes: 8 }]);

        expect(updateJob).toHaveBeenCalledWith(
          "job-2",
          expect.objectContaining({ jitterMinutes: 8 }),
        );
      });

      it("clears jitterMinutes on re-reconcile without it (declarative ownership)", async () => {
        const { sdk } = makeReconcileSdk("casual-talk");
        findByPluginOwner.mockResolvedValue([pluginJob({ id: "job-2", specKey: "ops:question" })]);

        await sdk.reconcileCronJobs("casual-talk", [validSpec]);

        expect(updateJob).toHaveBeenCalledWith(
          "job-2",
          expect.objectContaining({ jitterMinutes: null }),
        );
      });

      it("skips a spec with an out-of-range jitterMinutes without dropping siblings", async () => {
        const { sdk } = makeReconcileSdk("casual-talk");

        await sdk.reconcileCronJobs("casual-talk", [
          { ...validSpec, specKey: "bad", jitterMinutes: 99 },
          { ...validSpec, specKey: "good", jitterMinutes: 4 },
        ]);

        expect(createJob).toHaveBeenCalledTimes(1);
        expect(createJob).toHaveBeenCalledWith(
          expect.objectContaining({ specKey: "good", jitterMinutes: 4 }),
        );
      });
    });

    describe("replayWindowMinutes", () => {
      it("persists replayWindowMinutes on create", async () => {
        const { sdk } = makeReconcileSdk("casual-talk");

        await sdk.reconcileCronJobs("casual-talk", [{ ...validSpec, replayWindowMinutes: 360 }]);

        expect(createJob).toHaveBeenCalledWith(
          expect.objectContaining({ replayWindowMinutes: 360 }),
        );
      });

      it("creates a job without replayWindowMinutes when the spec omits it", async () => {
        const { sdk } = makeReconcileSdk("casual-talk");

        await sdk.reconcileCronJobs("casual-talk", [validSpec]);

        expect(createJob).toHaveBeenCalledTimes(1);
        expect(createJob.mock.calls[0][0]).not.toHaveProperty("replayWindowMinutes");
      });

      it("updates replayWindowMinutes in place, preserving id", async () => {
        const { sdk } = makeReconcileSdk("casual-talk");
        findByPluginOwner.mockResolvedValue([pluginJob({ id: "job-2", specKey: "ops:question" })]);

        await sdk.reconcileCronJobs("casual-talk", [{ ...validSpec, replayWindowMinutes: 120 }]);

        expect(updateJob).toHaveBeenCalledWith(
          "job-2",
          expect.objectContaining({ replayWindowMinutes: 120 }),
        );
      });

      it("clears replayWindowMinutes on re-reconcile without it, leaving the job's state alone", async () => {
        const { sdk } = makeReconcileSdk("casual-talk");
        findByPluginOwner.mockResolvedValue([
          pluginJob({
            id: "job-2",
            specKey: "ops:question",
            replayWindowMinutes: 360,
            enabled: false,
            lastRunAt: "2026-03-01T09:00:00.000Z",
            missedThrough: "2026-03-02T09:00:00.000Z",
            runs: [{ executedAt: "2026-03-01T09:00:00.000Z", status: "success" }],
          }),
        ]);

        await sdk.reconcileCronJobs("casual-talk", [validSpec]);

        expect(createJob).not.toHaveBeenCalled();
        expect(deleteJob).not.toHaveBeenCalled();
        expect(updateJob).toHaveBeenCalledTimes(1);
        expect(updateJob).toHaveBeenCalledWith(
          "job-2",
          expect.objectContaining({ replayWindowMinutes: null }),
        );
        const params = updateJob.mock.calls[0][1];
        for (const key of ["id", "runs", "enabled", "lastRunAt", "missedThrough"]) {
          expect(params).not.toHaveProperty(key);
        }
      });

      it("skips a spec with an out-of-range replayWindowMinutes without dropping siblings", async () => {
        const { sdk } = makeReconcileSdk("casual-talk");

        await sdk.reconcileCronJobs("casual-talk", [
          { ...validSpec, specKey: "bad", replayWindowMinutes: 20161 },
          { ...validSpec, specKey: "good", replayWindowMinutes: 30 },
        ]);

        expect(createJob).toHaveBeenCalledTimes(1);
        expect(createJob).toHaveBeenCalledWith(
          expect.objectContaining({ specKey: "good", replayWindowMinutes: 30 }),
        );
      });
    });
  });

  describe("delayed-boot catch-up surface", () => {
    it("onDelayedBoot registers the handler under the plugin's name", () => {
      const registerDelayedBootHandler =
        vi.fn<(ownerKey: string, handler: () => void | Promise<void>) => void>();
      const { sdk } = makeSdk("test-plugin", { registerDelayedBootHandler });
      const handler = async () => {};

      sdk.onDelayedBoot(handler);

      assert.deepEqual(registerDelayedBootHandler.mock.calls[0], ["test-plugin", handler]);
    });

    it("onBeforeCronFire registers the gate under the plugin's name and specKey", () => {
      const registerCronFireGate = vi.fn<NonNullable<ClackSdkDeps["registerCronFireGate"]>>();
      const { sdk } = makeSdk("test-plugin", { registerCronFireGate });
      const handler = () => ({ skip: false as const });

      sdk.onBeforeCronFire("daily:question", handler);

      expect(registerCronFireGate).toHaveBeenCalledWith("test-plugin", "daily:question", handler);
    });

    it("onBeforeCronFire throws when the handler is not a function", () => {
      const registerCronFireGate = vi.fn<NonNullable<ClackSdkDeps["registerCronFireGate"]>>();
      const { sdk } = makeSdk("test-plugin", { registerCronFireGate });

      // @ts-expect-error -- exercising the runtime guard against a non-function handler
      expect(() => sdk.onBeforeCronFire("daily:question", "nope")).toThrow(
        "onBeforeCronFire: handler must be a function",
      );
      expect(registerCronFireGate).not.toHaveBeenCalled();
    });

    it("onChangeOutcome registers the listener under the plugin's name", () => {
      const registerChangeOutcomeListener =
        vi.fn<NonNullable<ClackSdkDeps["registerChangeOutcomeListener"]>>();
      const { sdk } = makeSdk("test-plugin", { registerChangeOutcomeListener });
      const handler = async () => {};

      sdk.onChangeOutcome(handler);

      expect(registerChangeOutcomeListener).toHaveBeenCalledWith("test-plugin", handler);
    });

    it("onChangeOutcome throws when the handler is not a function", () => {
      const registerChangeOutcomeListener =
        vi.fn<NonNullable<ClackSdkDeps["registerChangeOutcomeListener"]>>();
      const { sdk } = makeSdk("test-plugin", { registerChangeOutcomeListener });

      // @ts-expect-error -- exercising the runtime guard against a non-function handler
      expect(() => sdk.onChangeOutcome(42)).toThrow("onChangeOutcome: handler must be a function");
      expect(registerChangeOutcomeListener).not.toHaveBeenCalled();
    });

    it("findOpenCodeChannel returns null without reading the registry while code channels are disabled", async () => {
      vi.mocked(getConfig).mockReturnValue(stub<Config>({ codeChannels: { enabled: false } }));
      const { sdk } = makeSdk();

      await expect(sdk.findOpenCodeChannel("web", "feat/x")).resolves.toBeNull();
      expect(findOpenCodeChannel).not.toHaveBeenCalled();
    });

    it("findOpenCodeChannel returns the registry's open channel id when code channels are enabled", async () => {
      vi.mocked(getConfig).mockReturnValue(stub<Config>({ codeChannels: { enabled: true } }));
      vi.mocked(findOpenCodeChannel).mockResolvedValue(
        stub<CodeChannelEntry>({ repo: "web", branch: "feat/x", channelId: "C123" }),
      );
      const { sdk } = makeSdk();

      await expect(sdk.findOpenCodeChannel("web", "feat/x")).resolves.toEqual({
        channelId: "C123",
      });
      expect(findOpenCodeChannel).toHaveBeenCalledWith("web", "feat/x");
    });

    it("findOpenCodeChannel logs and returns null when the lookup throws", async () => {
      const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
      const { sdk } = makeSdk("test-plugin", {
        findOpenCodeChannel: vi.fn<NonNullable<ClackSdkDeps["findOpenCodeChannel"]>>(async () => {
          throw new Error("boom");
        }),
      });

      await expect(sdk.findOpenCodeChannel("web", "feat/x")).resolves.toBeNull();
      expect(warn).toHaveBeenCalledWith("[test-plugin]", expect.stringContaining("boom"));
    });
  });

  describe("watchFile", () => {
    it("rejects ../ in relative paths", () => {
      const { sdk } = makeSdk();
      assert.throws(() => sdk.watchFile("../other/data.json", () => {}), /Path traversal/);
    });

    it("rejects absolute paths", () => {
      const { sdk } = makeSdk();
      assert.throws(() => sdk.watchFile("/etc/passwd", () => {}), /Absolute paths/);
    });

    it("does not throw when the file does not exist yet", () => {
      const { sdk } = makeSdk();
      const watcher = sdk.watchFile("future-file.json", () => {});
      assert.ok(watcher, "returns a watcher even when the target is missing");
      watcher.close();
    });

    it("tracks the watcher on the plugin's load result for teardown", () => {
      const { sdk, harvest } = makeSdk("trivia");
      const w1 = sdk.watchFile("file-1.json", () => {});
      const w2 = sdk.watchFile("file-2.json", () => {});
      const result = harvest();
      assert.equal(result.watchers?.length, 2, "both watchers recorded for reload-time teardown");
      w1.close();
      w2.close();
    });

    it("drops a pending change when the watcher is closed", async () => {
      vi.useFakeTimers();
      try {
        const dataDir = mkdtempSync(join(tmpdir(), "clack-sdk-test-"));
        mkdirSync(join(dataDir, "test-plugin"));
        const { sdk } = createTestClackSdk("test-plugin", dataDir);
        const callback = vi.fn();
        const watcher = sdk.watchFile("future-file.json", callback);
        watcher.emit("change", "rename", "future-file.json");
        watcher.close();
        await new Promise<void>((resolve) => watcher.once("close", () => resolve()));
        vi.advanceTimersByTime(1000);
        expect(callback).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("registerAction / registerView", () => {
    it("prefixes a literal string key with plugin:<name>:", () => {
      const { sdk, harvest } = makeSdk("trivia");
      sdk.registerAction("answer", async () => {});
      const result = harvest();
      assert.equal(result.actionHandlers.length, 1);
      assert.equal(result.actionHandlers[0].key, "plugin:trivia:answer");
    });

    it("prefixes a RegExp key by splicing into the source", () => {
      const { sdk, harvest } = makeSdk("trivia");
      sdk.registerAction(/^answer:[a-z0-9-]+$/, async () => {});
      const result = harvest();
      const key = result.actionHandlers[0].key;
      assert.ok(key instanceof RegExp, "key should be a RegExp");
      assert.equal(key.source, "^plugin:trivia:answer:[a-z0-9-]+$");
    });

    it("preserves RegExp flags when prefixing", () => {
      const { sdk, harvest } = makeSdk("trivia");
      sdk.registerAction(/^answer:foo$/i, async () => {});
      const result = harvest();
      const key = result.actionHandlers[0].key;
      assert.ok(key instanceof RegExp);
      assert.equal(key.flags, "i");
    });

    it("rejects a literal key that already starts with plugin:", () => {
      const { sdk } = makeSdk("trivia");
      assert.throws(
        () => sdk.registerAction("plugin:trivia:answer", async () => {}),
        /auto-prefixes/,
      );
    });

    it("rejects a RegExp whose source starts with plugin:", () => {
      const { sdk } = makeSdk("trivia");
      assert.throws(
        () => sdk.registerAction(/^plugin:trivia:answer$/, async () => {}),
        /auto-prefixes/,
      );
    });

    it("registerView mirrors registerAction prefix semantics", () => {
      const { sdk, harvest } = makeSdk("trivia");
      sdk.registerView("freeform-modal", async () => {});
      sdk.registerView(/^freeform-modal:[a-z0-9-]+$/, async () => {});
      const result = harvest();
      assert.equal(result.viewHandlers.length, 2);
      assert.equal(result.viewHandlers[0].key, "plugin:trivia:freeform-modal");
      const re = result.viewHandlers[1].key;
      assert.ok(re instanceof RegExp);
      assert.equal(re.source, "^plugin:trivia:freeform-modal:[a-z0-9-]+$");
    });

    it("harvest exposes empty arrays when nothing was registered", () => {
      const { harvest } = makeSdk("trivia");
      const result = harvest();
      assert.deepEqual(result.actionHandlers, []);
      assert.deepEqual(result.viewHandlers, []);
    });

    it("actionId returns the prefixed string", () => {
      const { sdk } = makeSdk("trivia");
      assert.equal(sdk.actionId("answer"), "plugin:trivia:answer");
      assert.equal(sdk.actionId("answer:q-123"), "plugin:trivia:answer:q-123");
    });

    it("viewCallbackId returns the prefixed string", () => {
      const { sdk } = makeSdk("trivia");
      assert.equal(sdk.viewCallbackId("freeform-modal"), "plugin:trivia:freeform-modal");
    });

    it("actionId rejects keys that already include the prefix", () => {
      const { sdk } = makeSdk("trivia");
      assert.throws(() => sdk.actionId("plugin:trivia:answer"), /auto-prefixes/);
    });
  });

  describe("askClaude", () => {
    it("flattens system + messages into one prompt and returns assistant text + usage", async () => {
      let capturedPrompt: string | undefined;
      let capturedModel: string | undefined;

      const fakeClackQuery: ClackSdkDeps["clackQuery"] = (params) => {
        capturedPrompt = params.prompt;
        if (typeof params.options?.model === "string") capturedModel = params.options.model;
        return scriptedQueryResult([
          { kind: "assistant", text: "Paris" },
          { kind: "success", text: "Paris", inputTokens: 12, outputTokens: 3 },
        ]);
      };

      const { sdk } = makeSdk("trivia", { clackQuery: fakeClackQuery });

      const out = await sdk.askClaude({
        model: "haiku",
        system: "You are a strict judge.",
        messages: [{ role: "user", content: "What is the capital of France?" }],
        max_tokens: 100,
      });

      assert.equal(out.text, "Paris");
      assert.equal(out.stopReason, "end_turn");
      assert.equal(out.usage.inputTokens, 12);
      assert.equal(out.usage.outputTokens, 3);
      assert.equal(capturedModel, "haiku");
      assert.match(capturedPrompt ?? "", /strict judge/);
      assert.match(capturedPrompt ?? "", /capital of France/);
    });

    it("surfaces non-success result subtypes as stopReason", async () => {
      const fakeClackQuery: ClackSdkDeps["clackQuery"] = () =>
        scriptedQueryResult([
          { kind: "assistant", text: "partial" },
          { kind: "error", subtype: "error_max_turns" },
        ]);
      const { sdk } = makeSdk("trivia", { clackQuery: fakeClackQuery });

      const out = await sdk.askClaude({
        model: "haiku",
        messages: [{ role: "user", content: "go" }],
      });

      assert.equal(out.stopReason, "error_max_turns");
      assert.equal(out.text, "partial");
    });

    it("reports an API-error turn as stopReason api_error", async () => {
      const fakeClackQuery: ClackSdkDeps["clackQuery"] = () =>
        scriptedQueryResult([{ kind: "apiError", text: "API Error: 400" }]);
      const { sdk } = makeSdk("trivia", { clackQuery: fakeClackQuery });

      const out = await sdk.askClaude({
        model: "haiku",
        messages: [{ role: "user", content: "go" }],
      });

      assert.equal(out.stopReason, "api_error");
    });
  });

  describe("capabilities", () => {
    it("defaults to crons: true when deps does not provide capabilities", () => {
      const { sdk } = makeSdk();
      assert.equal(sdk.capabilities.crons, true);
    });

    it("reflects crons: false when deps.capabilities.crons is false", () => {
      const { sdk } = makeSdk("p", { capabilities: { crons: false } });
      assert.equal(sdk.capabilities.crons, false);
    });

    it("reflects crons: true when deps.capabilities.crons is true", () => {
      const { sdk } = makeSdk("p", { capabilities: { crons: true } });
      assert.equal(sdk.capabilities.crons, true);
    });
  });

  describe("sdk.error", () => {
    it("appends a single reason to errors[]", () => {
      const { sdk, harvest } = makeSdk();
      sdk.error("crons are disabled");
      const result = harvest();
      assert.deepEqual(result.errors, ["crons are disabled"]);
    });

    it("accumulates multiple errors in call order", () => {
      const { sdk, harvest } = makeSdk();
      sdk.error("reason A");
      sdk.error("reason B");
      const result = harvest();
      assert.deepEqual(result.errors, ["reason A", "reason B"]);
    });

    it("does not throw; plugin may continue and register tools after calling error", () => {
      const { sdk, harvest } = makeSdk();
      sdk.error("partial-failure reason");
      sdk.addInlineInstruction("user", "instructions", "still useful");
      const result = harvest();
      assert.equal(result.errors.length, 1);
      assert.equal(result.instructions.length, 1);
    });

    it("returns an empty errors[] when never called", () => {
      const { harvest } = makeSdk();
      const result = harvest();
      assert.deepEqual(result.errors, []);
    });
  });

  describe("registerPreferences", () => {
    it("registers toggle fields with schema and translates labels", () => {
      const { sdk, harvest } = makeSdk();
      sdk.registerDictionary({
        en: { notify_pref: "Daily Notifications", vibrate_pref: "Vibrate on Answer" },
      });
      sdk.registerPreferences({
        schema: z.object({
          notifyDaily: z.boolean().optional(),
          vibrateOnAnswer: z.boolean().optional(),
        }),
        fields: [
          { key: "notifyDaily", type: "toggle", label: "notify_pref", default: false },
          { key: "vibrateOnAnswer", type: "toggle", label: "vibrate_pref", default: true },
        ],
      });
      const result = harvest();
      assert.ok(result.preferences);
      assert.equal(result.preferences.fields.length, 2);
      assert.equal(result.preferences.fields[0].key, "notifyDaily");
      assert.equal(result.preferences.fields[0].type, "toggle");
      assert.equal(result.preferences.fields[0].default, false);
      assert.equal(result.preferences.translate("notify_pref"), "Daily Notifications");
    });

    it("harvests an optional localized section title when provided", () => {
      const { sdk, harvest } = makeSdk();
      sdk.registerDictionary({ en: { section_title: "My Preferences", x: "X" } });
      sdk.registerPreferences({
        schema: z.record(z.string(), z.boolean()),
        title: "section_title",
        fields: [{ key: "a", type: "toggle", label: "x", default: false }],
      });
      const result = harvest();
      assert.ok(result.preferences);
      assert.equal(result.preferences.title, "section_title");
      assert.equal(result.preferences.translate(result.preferences.title!), "My Preferences");
    });

    it("leaves the title absent when not provided", () => {
      const { sdk, harvest } = makeSdk();
      sdk.registerDictionary({ en: { x: "X" } });
      sdk.registerPreferences({
        schema: z.record(z.string(), z.boolean()),
        fields: [{ key: "a", type: "toggle", label: "x", default: false }],
      });
      const result = harvest();
      assert.ok(result.preferences);
      assert.equal(result.preferences.title, undefined);
    });

    it("drops non-toggle field types", () => {
      const { sdk, harvest } = makeSdk();
      sdk.registerDictionary({ en: { x: "X" } });
      sdk.registerPreferences({
        schema: z.object({ a: z.boolean(), b: z.number() }),
        fields: [
          { key: "a", type: "toggle", label: "x", default: false },
          // @ts-expect-error — testing invalid field type
          { key: "b", type: "text", label: "x", default: false },
        ],
      });
      const result = harvest();
      assert.ok(result.preferences);
      assert.equal(result.preferences.fields.length, 1);
      assert.equal(result.preferences.fields[0].key, "a");
    });

    it("drops fields whose key is not on the schema", () => {
      const { sdk, harvest } = makeSdk();
      sdk.registerDictionary({ en: { x: "X" } });
      sdk.registerPreferences({
        schema: z.object({ aField: z.boolean() }),
        fields: [
          { key: "aField", type: "toggle", label: "x", default: false },
          { key: "bField", type: "toggle", label: "x", default: false },
        ],
      });
      const result = harvest();
      assert.ok(result.preferences);
      assert.equal(result.preferences.fields.length, 1);
      assert.equal(result.preferences.fields[0].key, "aField");
    });

    it("records an error when input is null or invalid", () => {
      const { sdk, harvest } = makeSdk();
      // @ts-expect-error — testing runtime guard
      sdk.registerPreferences(null);
      const result = harvest();
      assert.equal(result.errors.length, 1);
      assert.match(result.errors[0], /registerPreferences requires/);
    });

    it("leaves preferences absent when all fields are dropped", () => {
      const { sdk, harvest } = makeSdk();
      sdk.registerDictionary({ en: {} });
      sdk.registerPreferences({
        schema: z.object({ a: z.boolean() }),
        fields: [{ key: "b", type: "toggle", label: "x", default: false }],
      });
      const result = harvest();
      assert.equal(result.preferences, undefined);
    });

    it("includes preferences in harvest when fields are present", () => {
      const { sdk, harvest } = makeSdk();
      sdk.registerDictionary({ en: { label: "Label" } });
      sdk.registerPreferences({
        schema: z.object({ enabled: z.boolean() }),
        fields: [{ key: "enabled", type: "toggle", label: "label", default: true }],
      });
      const result = harvest();
      assert.ok(result.preferences);
      assert.equal(result.preferences.fields.length, 1);
    });
  });
});

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
  type MockInstance,
} from "vitest";
import assert from "node:assert/strict";
import {
  createSdkMcpServer,
  type McpServerConfig,
  type McpStdioServerConfig,
} from "@anthropic-ai/claude-agent-sdk";
import {
  McpServerManager,
  prepareMcpSession,
  type ConnectionServerBinding,
  completeSessionStart,
  type McpSessionSetupDeps,
} from "./mcpServerManager.js";
import { connected, okReconnect, okSetMcpServers, statusSequence } from "./testMcpSdkStubs.js";
import type { McpServerStatusFn, ReconnectMcpServerFn, SetMcpServersFn } from "../tools/types.js";
import type { McpServerStatus } from "@anthropic-ai/claude-agent-sdk";
import { join } from "node:path";
import { getDownloadsDir, type Config, type McpServerRegistry } from "../config.js";
import {
  hiddenMcpServers,
  resolveEffectiveRegistry,
  visibleMcpRegistry,
  type ConnectionMcpServer,
} from "../mcp.js";
import { getLoadedPluginIntegrations } from "../plugins-core/state.js";
import { logger } from "../logger.js";
import type { SessionContext } from "../sessions.js";
import type { ConnectionServerConfig } from "../connections/mcpServers.js";

vi.mock("../mcp.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../mcp.js")>()),
  resolveEffectiveRegistry: vi.fn(),
  hiddenMcpServers: vi.fn(),
  visibleMcpRegistry: vi.fn(),
}));
vi.mock("../plugins-core/state.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../plugins-core/state.js")>()),
  getLoadedPluginIntegrations: vi.fn(),
}));

const BASELINE_CLACK: McpServerConfig = {
  type: "stdio",
  command: "clack-mcp",
  args: [],
  env: {},
};

const METABASE_CFG: McpServerConfig = {
  type: "stdio",
  command: "metabase-mcp",
  args: [],
  env: {},
};

function makeRegistry(): McpServerRegistry {
  return {
    metabase: { alwaysLoad: false, description: "Metabase" },
    monday: { alwaysLoad: false, description: "Monday" },
  };
}

describe("McpServerManager", () => {
  describe("markGroupUnavailable", () => {
    it("reports a marked group unavailable and others available", () => {
      const manager = new McpServerManager({}, makeRegistry());
      manager.markGroupUnavailable("clack:admin");

      assert.equal(manager.isGroupUnavailable("clack:admin"), true);
      assert.equal(manager.isGroupUnavailable("clack:scheduling"), false);
    });

    it("keeps the mark per instance", () => {
      const a = new McpServerManager({}, makeRegistry());
      const b = new McpServerManager({}, makeRegistry());
      a.markGroupUnavailable("trivia:rounds");

      assert.equal(b.isGroupUnavailable("trivia:rounds"), false);
    });
  });

  describe("seedAttached", () => {
    it("marks a name as attached without calling setMcpServers", () => {
      const setMcpServers = okSetMcpServers();
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(setMcpServers);

      manager.seedAttached("metabase", METABASE_CFG);

      assert.equal(manager.isRegistered("metabase"), true);
      assert.deepEqual(manager.attachedNames(), ["metabase"]);
      assert.equal(setMcpServers.mock.calls.length, 0);
    });

    it("is safe to call before bind(…)", () => {
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.seedAttached("metabase", METABASE_CFG);
      assert.deepEqual(manager.attachedNames(), ["metabase"]);
    });

    it("subsequent attach() of the same name is idempotent", async () => {
      const setMcpServers = okSetMcpServers();
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(setMcpServers);
      manager.seedAttached("metabase", METABASE_CFG);

      const result = await manager.attach("metabase", METABASE_CFG);

      assert.equal(result.ok, true);
      assert.equal(setMcpServers.mock.calls.length, 0);
    });
  });

  describe("attach", () => {
    it("passes sessionStart + attached + new to setMcpServers", async () => {
      let received: Record<string, McpServerConfig> | undefined;
      const setMcpServers = vi.fn<SetMcpServersFn>(async (servers) => {
        received = servers;
        return { added: [], removed: [], errors: {} };
      });
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(setMcpServers);
      manager.seedAttached("monday", {
        type: "stdio",
        command: "monday-mcp",
        args: [],
        env: {},
      });

      const result = await manager.attach("metabase", METABASE_CFG);

      assert.equal(result.ok, true);
      assert.ok(received);
      assert.deepEqual(Object.keys(received ?? {}).sort(), ["clack", "metabase", "monday"]);
      assert.deepEqual(manager.attachedNames().sort(), ["metabase", "monday"]);
    });

    it("returns error when the connection fails, and does not update attached set", async () => {
      const setMcpServers = vi.fn<SetMcpServersFn>(async () => ({
        added: [],
        removed: [],
        errors: { metabase: "connection refused" },
      }));
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(setMcpServers);

      const result = await manager.attach("metabase", METABASE_CFG);

      assert.equal(result.ok, false);
      assert.match(result.ok ? "" : result.error, /connection refused/);
      assert.equal(result.ok ? undefined : result.retryable, true);
      assert.deepEqual(manager.attachedNames(), []);
    });

    it("returns error when the manager hasn't been bound", async () => {
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());

      const result = await manager.attach("metabase", METABASE_CFG);

      assert.equal(result.ok, false);
      assert.match(result.ok ? "" : result.error, /not yet bound/);
    });

    it("returns ok without a setMcpServers call when already attached (idempotent)", async () => {
      const setMcpServers = okSetMcpServers();
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(setMcpServers);
      await manager.attach("metabase", METABASE_CFG);
      const callsBefore = setMcpServers.mock.calls.length;

      const result = await manager.attach("metabase", METABASE_CFG);

      assert.equal(result.ok, true);
      assert.equal(setMcpServers.mock.calls.length, callsBefore);
    });
  });

  describe("attach — session downloads placeholder", () => {
    const PLACEHOLDER_CFG: McpServerConfig = {
      type: "stdio",
      command: "files-mcp",
      args: [],
      env: { OUT: "${CLACK_SESSION_DOWNLOADS_DIR}/out" },
    };

    it("sends and stores the config resolved against the session downloads dir", async () => {
      const setMcpServers = okSetMcpServers();
      const manager = new McpServerManager({}, makeRegistry(), "/dl/s1");
      manager.bind(setMcpServers);

      await manager.attach("metabase", PLACEHOLDER_CFG);

      const expected = { ...PLACEHOLDER_CFG, env: { OUT: "/dl/s1/out" } };
      assert.deepEqual(setMcpServers.mock.calls[0]?.[0], { metabase: expected });

      await manager.attach("monday", METABASE_CFG);
      assert.deepEqual(setMcpServers.mock.calls[1]?.[0].metabase, expected);
    });

    it("resolves differently for managers with different downloads dirs", async () => {
      const setA = okSetMcpServers();
      const setB = okSetMcpServers();
      const a = new McpServerManager({}, makeRegistry(), "/dl/a");
      const b = new McpServerManager({}, makeRegistry(), "/dl/b");
      a.bind(setA);
      b.bind(setB);

      await a.attach("metabase", PLACEHOLDER_CFG);
      await b.attach("metabase", PLACEHOLDER_CFG);

      assert.deepEqual(setA.mock.calls[0]?.[0].metabase, {
        ...PLACEHOLDER_CFG,
        env: { OUT: "/dl/a/out" },
      });
      assert.deepEqual(setB.mock.calls[0]?.[0].metabase, {
        ...PLACEHOLDER_CFG,
        env: { OUT: "/dl/b/out" },
      });
    });

    it("leaves the placeholder untouched when no downloads dir is set", async () => {
      const setMcpServers = okSetMcpServers();
      const manager = new McpServerManager({}, makeRegistry());
      manager.bind(setMcpServers);

      await manager.attach("metabase", PLACEHOLDER_CFG);

      assert.equal(setMcpServers.mock.calls[0]?.[0].metabase, PLACEHOLDER_CFG);
    });
  });

  describe("isInSessionStart", () => {
    it("is true for names in the session-start baseline and false otherwise", () => {
      const manager = new McpServerManager(
        { clack: BASELINE_CLACK, "mongodb-prod": METABASE_CFG },
        makeRegistry(),
      );
      assert.equal(manager.isInSessionStart("clack"), true);
      assert.equal(manager.isInSessionStart("mongodb-prod"), true);
      assert.equal(manager.isInSessionStart("metabase"), false);
    });

    it("reflects servers added via hydrateSessionStart", () => {
      const manager = new McpServerManager({}, makeRegistry());
      manager.hydrateSessionStart({ clack: BASELINE_CLACK });
      assert.equal(manager.isInSessionStart("clack"), true);
    });
  });

  describe("isRegistered", () => {
    it("is true for session-start and attached servers and false otherwise", () => {
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.seedAttached("metabase", METABASE_CFG);
      assert.equal(manager.isRegistered("clack"), true);
      assert.equal(manager.isRegistered("metabase"), true);
      assert.equal(manager.isRegistered("monday"), false);
    });
  });

  describe("topic tracking", () => {
    it("reports only topics recorded as attached", () => {
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.recordTopicAttached("response-rendering");
      assert.equal(manager.isTopicAttached("response-rendering"), true);
      assert.equal(manager.isTopicAttached("metabase"), false);
    });

    it("is independent of server registration", async () => {
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(okSetMcpServers());
      vi.spyOn(logger, "warn").mockImplementation(() => {});
      await manager.attach("metabase", METABASE_CFG);
      assert.equal(manager.isRegistered("metabase"), true);
      assert.equal(manager.isTopicAttached("metabase"), false);
    });
  });

  describe("attach — liveness", () => {
    const failed = (name: string, error?: string): McpServerStatus => ({
      name,
      status: "failed",
      error,
    });
    const pending = (name: string): McpServerStatus => ({ name, status: "pending" });

    let warn: MockInstance<typeof logger.warn>;
    beforeEach(() => {
      warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    });

    it("connected registered server: no SDK call, alreadyLive", async () => {
      const setMcpServers = okSetMcpServers();
      const reconnect = okReconnect();
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.seedAttached("metabase", METABASE_CFG);
      manager.bind(setMcpServers, statusSequence([connected("metabase")]), reconnect);

      const result = await manager.attach("metabase");

      assert.deepEqual(result, { ok: true, alreadyLive: true });
      expect(setMcpServers).not.toHaveBeenCalled();
      expect(reconnect).not.toHaveBeenCalled();
    });

    it("connected server the manager doesn't hold: records the given config, no SDK call", async () => {
      const setMcpServers = okSetMcpServers();
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(setMcpServers, statusSequence([connected("metabase")]), okReconnect());

      const result = await manager.attach("metabase", METABASE_CFG);

      assert.deepEqual(result, { ok: true, alreadyLive: true });
      assert.deepEqual(manager.attachedNames(), ["metabase"]);
      expect(setMcpServers).not.toHaveBeenCalled();
    });

    it("absent → setMcpServers → connected: records and succeeds", async () => {
      const setMcpServers = okSetMcpServers();
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(setMcpServers, statusSequence([], [connected("metabase")]), okReconnect());

      const result = await manager.attach("metabase", METABASE_CFG);

      assert.deepEqual(result, { ok: true, alreadyLive: false });
      expect(setMcpServers).toHaveBeenCalledWith({ clack: BASELINE_CLACK, metabase: METABASE_CFG });
      assert.deepEqual(manager.attachedNames(), ["metabase"]);
    });

    it("absent → setMcpServers with no error → failed: retryable failure, not recorded", async () => {
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(
        okSetMcpServers(),
        statusSequence([], [failed("metabase", "connect timeout")]),
        okReconnect(),
      );

      const result = await manager.attach("metabase", METABASE_CFG);

      assert.deepEqual(result, { ok: false, error: "failed: connect timeout", retryable: true });
      assert.deepEqual(manager.attachedNames(), []);
    });

    it("absent → setMcpServers error → needs-auth: names the status with the SDK error, not retryable", async () => {
      const setMcpServers = vi.fn<SetMcpServersFn>(async () => ({
        added: [],
        removed: [],
        errors: { monday: "auth failed" },
      }));
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(
        setMcpServers,
        statusSequence([], [{ name: "monday", status: "needs-auth" }]),
        okReconnect(),
      );

      const result = await manager.attach("monday", METABASE_CFG);

      assert.deepEqual(result, { ok: false, error: "needs-auth: auth failed", retryable: false });
      assert.deepEqual(manager.attachedNames(), []);
    });

    it("absent with no config anywhere: not-retryable failure, no SDK call", async () => {
      const setMcpServers = okSetMcpServers();
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(setMcpServers, statusSequence([]), okReconnect());

      const result = await manager.attach("metabase");

      assert.deepEqual(result, {
        ok: false,
        error: "no server config for 'metabase'",
        retryable: false,
      });
      expect(setMcpServers).not.toHaveBeenCalled();
    });

    it("absent → setMcpServers ok → still absent: retryable failure, not recorded", async () => {
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(okSetMcpServers(), statusSequence([], []), okReconnect());

      const result = await manager.attach("metabase", METABASE_CFG);

      assert.deepEqual(result, { ok: false, error: "absent", retryable: true });
      assert.deepEqual(manager.attachedNames(), []);
    });

    it("absent seeded server with no config: re-sends its remembered config and succeeds", async () => {
      const setMcpServers = okSetMcpServers();
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.seedAttached("metabase", METABASE_CFG);
      manager.bind(setMcpServers, statusSequence([], [connected("metabase")]), okReconnect());

      const result = await manager.attach("metabase");

      assert.deepEqual(result, { ok: true, alreadyLive: false });
      expect(setMcpServers).toHaveBeenCalledWith({ clack: BASELINE_CLACK, metabase: METABASE_CFG });
      assert.ok(manager.attachedNames().includes("metabase"));
    });

    it("setMcpServers throwing is a retryable failure", async () => {
      const setMcpServers = vi.fn<SetMcpServersFn>(async () => {
        throw new Error("transport closed");
      });
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(setMcpServers, statusSequence([]), okReconnect());

      const result = await manager.attach("metabase", METABASE_CFG);

      assert.deepEqual(result, { ok: false, error: "transport closed", retryable: true });
      assert.deepEqual(manager.attachedNames(), []);
    });

    it("failed → reconnect → connected: succeeds without setMcpServers", async () => {
      const setMcpServers = okSetMcpServers();
      const reconnect = okReconnect();
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.seedAttached("metabase", METABASE_CFG);
      manager.bind(
        setMcpServers,
        statusSequence([failed("metabase", "boom")], [connected("metabase")]),
        reconnect,
      );

      const result = await manager.attach("metabase");

      assert.deepEqual(result, { ok: true, alreadyLive: false });
      expect(reconnect).toHaveBeenCalledWith("metabase");
      expect(setMcpServers).not.toHaveBeenCalled();
      assert.deepEqual(manager.attachedNames(), ["metabase"]);
    });

    it("failed → reconnect → still failed: retryable failure; an attached server stays attached", async () => {
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.seedAttached("metabase", METABASE_CFG);
      manager.bind(
        okSetMcpServers(),
        statusSequence([failed("metabase", "boom")], [failed("metabase", "still down")]),
        okReconnect(),
      );

      const result = await manager.attach("metabase");

      assert.deepEqual(result, { ok: false, error: "failed: still down", retryable: true });
      assert.deepEqual(manager.attachedNames(), ["metabase"]);
    });

    it("failed → reconnect throws: retryable failure carrying the thrown error", async () => {
      const reconnect = vi.fn<ReconnectMcpServerFn>(async () => {
        throw new Error("reconnect exploded");
      });
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(okSetMcpServers(), statusSequence([failed("metabase", "boom")]), reconnect);

      const result = await manager.attach("metabase", METABASE_CFG);

      assert.deepEqual(result, { ok: false, error: "reconnect exploded", retryable: true });
      assert.deepEqual(manager.attachedNames(), []);
    });

    it("failed with no reconnect fn bound: retryable failure", async () => {
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(okSetMcpServers(), statusSequence([failed("metabase")]));

      const result = await manager.attach("metabase", METABASE_CFG);

      assert.deepEqual(result, {
        ok: false,
        error: "reconnect not available for 'metabase'",
        retryable: true,
      });
    });

    it.each(["needs-auth", "disabled"] as const)(
      "%s: not-retryable failure with no SDK call",
      async (status) => {
        const setMcpServers = okSetMcpServers();
        const reconnect = okReconnect();
        const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
        manager.bind(setMcpServers, statusSequence([{ name: "monday", status }]), reconnect);

        const result = await manager.attach("monday", METABASE_CFG);

        assert.deepEqual(result, { ok: false, error: status, retryable: false });
        expect(setMcpServers).not.toHaveBeenCalled();
        expect(reconnect).not.toHaveBeenCalled();
      },
    );

    describe("pending settle", () => {
      beforeEach(() => {
        vi.useFakeTimers();
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      it("settles a pending server to connected", async () => {
        const status = statusSequence(
          [pending("metabase")],
          [pending("metabase")],
          [connected("metabase")],
        );
        const manager = new McpServerManager({ metabase: METABASE_CFG }, makeRegistry());
        manager.bind(okSetMcpServers(), status, okReconnect());

        const promise = manager.attach("metabase");
        await vi.advanceTimersByTimeAsync(1000);

        assert.deepEqual(await promise, { ok: true, alreadyLive: true });
        expect(status).toHaveBeenCalledTimes(3);
      });

      it("times out a server still pending after 10 re-reads as a retryable failure", async () => {
        const status = vi.fn<McpServerStatusFn>();
        status.mockResolvedValue([pending("metabase")]);
        const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
        manager.bind(okSetMcpServers(), status, okReconnect());

        const promise = manager.attach("metabase", METABASE_CFG);
        await vi.advanceTimersByTimeAsync(5000);

        assert.deepEqual(await promise, { ok: false, error: "pending", retryable: true });
        expect(status).toHaveBeenCalledTimes(11);
        assert.deepEqual(manager.attachedNames(), []);
      });

      it("settles after setMcpServers before deciding", async () => {
        const status = statusSequence([], [pending("metabase")], [connected("metabase")]);
        const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
        manager.bind(okSetMcpServers(), status, okReconnect());

        const promise = manager.attach("metabase", METABASE_CFG);
        await vi.advanceTimersByTimeAsync(500);

        assert.deepEqual(await promise, { ok: true, alreadyLive: false });
        assert.deepEqual(manager.attachedNames(), ["metabase"]);
      });

      it("reconnects a pending server that settles to failed", async () => {
        const status = statusSequence(
          [pending("metabase")],
          [failed("metabase", "boom")],
          [connected("metabase")],
        );
        const setMcpServers = okSetMcpServers();
        const reconnect = okReconnect();
        const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
        manager.seedAttached("metabase", METABASE_CFG);
        manager.bind(setMcpServers, status, reconnect);

        const promise = manager.attach("metabase");
        await vi.advanceTimersByTimeAsync(500);

        assert.deepEqual(await promise, { ok: true, alreadyLive: false });
        expect(reconnect).toHaveBeenCalledWith("metabase");
        expect(setMcpServers).not.toHaveBeenCalled();
      });

      it("a registered pending server whose status read throws mid-settle succeeds with no SDK call", async () => {
        const status = vi.fn<McpServerStatusFn>();
        status
          .mockResolvedValueOnce([pending("metabase")])
          .mockRejectedValueOnce(new Error("status transport closed"));
        const setMcpServers = okSetMcpServers();
        const reconnect = okReconnect();
        const manager = new McpServerManager({ metabase: METABASE_CFG }, makeRegistry());
        manager.bind(setMcpServers, status, reconnect);

        const promise = manager.attach("metabase");
        await vi.advanceTimersByTimeAsync(500);

        assert.deepEqual(await promise, { ok: true, alreadyLive: true });
        expect(setMcpServers).not.toHaveBeenCalled();
        expect(reconnect).not.toHaveBeenCalled();
      });
    });

    describe("status known before, unknown after setMcpServers", () => {
      it("a no-error setMcpServers succeeds and records", async () => {
        const status = vi.fn<McpServerStatusFn>();
        status
          .mockResolvedValueOnce([])
          .mockRejectedValueOnce(new Error("status transport closed"));
        const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
        manager.bind(okSetMcpServers(), status, okReconnect());

        const result = await manager.attach("metabase", METABASE_CFG);

        assert.deepEqual(result, { ok: true, alreadyLive: false });
        assert.deepEqual(manager.attachedNames(), ["metabase"]);
      });

      it("a setMcpServers error for the name is a retryable failure, not recorded", async () => {
        const status = vi.fn<McpServerStatusFn>();
        status
          .mockResolvedValueOnce([])
          .mockRejectedValueOnce(new Error("status transport closed"));
        const setMcpServers = vi.fn<SetMcpServersFn>(async () => ({
          added: [],
          removed: [],
          errors: { metabase: "connection refused" },
        }));
        const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
        manager.bind(setMcpServers, status, okReconnect());

        const result = await manager.attach("metabase", METABASE_CFG);

        assert.deepEqual(result, { ok: false, error: "connection refused", retryable: true });
        assert.deepEqual(manager.attachedNames(), []);
      });
    });

    it("serializes concurrent attaches so the second payload keeps the first server", async () => {
      const MONDAY_CFG: McpServerConfig = {
        type: "stdio",
        command: "monday-mcp",
        args: [],
        env: {},
      };
      const status = statusSequence([], [connected("metabase")], [], [connected("monday")]);
      const setMcpServers = okSetMcpServers();
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(setMcpServers, status, okReconnect());

      const first = manager.attach("metabase", METABASE_CFG);
      const second = manager.attach("monday", MONDAY_CFG);

      assert.deepEqual(await first, { ok: true, alreadyLive: false });
      assert.deepEqual(await second, { ok: true, alreadyLive: false });
      assert.deepEqual(setMcpServers.mock.calls[1]?.[0], {
        clack: BASELINE_CLACK,
        metabase: METABASE_CFG,
        monday: MONDAY_CFG,
      });
      assert.deepEqual(manager.attachedNames().sort(), ["metabase", "monday"]);
    });

    describe("status unknown before acting", () => {
      function throwingStatus(): Mock<McpServerStatusFn> {
        return vi.fn<McpServerStatusFn>(async () => {
          throw new Error("status transport closed");
        });
      }

      it("registered server succeeds with no SDK call and a warning", async () => {
        const setMcpServers = okSetMcpServers();
        const reconnect = okReconnect();
        const manager = new McpServerManager({ metabase: METABASE_CFG }, makeRegistry());
        manager.bind(setMcpServers, throwingStatus(), reconnect);

        const result = await manager.attach("metabase");

        assert.deepEqual(result, { ok: true, alreadyLive: true });
        expect(setMcpServers).not.toHaveBeenCalled();
        expect(reconnect).not.toHaveBeenCalled();
        assert.ok(warn.mock.calls.some((c) => String(c[0]).includes("'metabase'")));
      });

      it("unregistered server: setMcpServers with no error succeeds and records", async () => {
        const setMcpServers = okSetMcpServers();
        const status = throwingStatus();
        const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
        manager.bind(setMcpServers, status, okReconnect());

        const result = await manager.attach("metabase", METABASE_CFG);

        assert.deepEqual(result, { ok: true, alreadyLive: false });
        expect(setMcpServers).toHaveBeenCalledTimes(1);
        assert.deepEqual(manager.attachedNames(), ["metabase"]);
        expect(status).toHaveBeenCalledTimes(1);
      });

      it("unregistered server: setMcpServers error is a retryable failure with its text", async () => {
        const setMcpServers = vi.fn<SetMcpServersFn>(async () => ({
          added: [],
          removed: [],
          errors: { metabase: "connection refused" },
        }));
        const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
        manager.bind(setMcpServers, throwingStatus(), okReconnect());

        const result = await manager.attach("metabase", METABASE_CFG);

        assert.deepEqual(result, { ok: false, error: "connection refused", retryable: true });
        assert.deepEqual(manager.attachedNames(), []);
      });
    });

    describe("status known before, unknown after a reconnect", () => {
      it("a resolved reconnect succeeds with a warning", async () => {
        const status = vi.fn<McpServerStatusFn>();
        status
          .mockResolvedValueOnce([failed("metabase", "boom")])
          .mockRejectedValueOnce(new Error("status transport closed"));
        const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
        manager.bind(okSetMcpServers(), status, okReconnect());

        const result = await manager.attach("metabase", METABASE_CFG);

        assert.deepEqual(result, { ok: true, alreadyLive: false });
        assert.deepEqual(manager.attachedNames(), ["metabase"]);
        assert.ok(warn.mock.calls.some((c) => String(c[0]).includes("unreadable after")));
      });

      it("a thrown reconnect is a retryable failure", async () => {
        const status = vi.fn<McpServerStatusFn>();
        status.mockResolvedValueOnce([failed("metabase", "boom")]);
        const reconnect = vi.fn<ReconnectMcpServerFn>(async () => {
          throw new Error("reconnect exploded");
        });
        const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
        manager.bind(okSetMcpServers(), status, reconnect);

        const result = await manager.attach("metabase", METABASE_CFG);

        assert.deepEqual(result, { ok: false, error: "reconnect exploded", retryable: true });
        assert.deepEqual(manager.attachedNames(), []);
      });
    });

    describe("session-start servers", () => {
      it("are never added to attached after a reconnect", async () => {
        const manager = new McpServerManager({ metabase: METABASE_CFG }, makeRegistry());
        manager.bind(
          okSetMcpServers(),
          statusSequence([failed("metabase")], [connected("metabase")]),
          okReconnect(),
        );

        const result = await manager.attach("metabase", METABASE_CFG);

        assert.deepEqual(result, { ok: true, alreadyLive: false });
        assert.deepEqual(manager.attachedNames(), []);
      });

      it("are re-sent with their held config and never added to attached when absent", async () => {
        const setMcpServers = okSetMcpServers();
        const manager = new McpServerManager({ metabase: METABASE_CFG }, makeRegistry());
        manager.bind(setMcpServers, statusSequence([], [connected("metabase")]), okReconnect());

        const result = await manager.attach("metabase");

        assert.deepEqual(result, { ok: true, alreadyLive: false });
        expect(setMcpServers).toHaveBeenCalledWith({ metabase: METABASE_CFG });
        assert.deepEqual(manager.attachedNames(), []);
      });
    });

    it("incident sequence: a timeout then a no-error resend that stays failed never succeeds", async () => {
      const setMcpServers = vi.fn<SetMcpServersFn>();
      setMcpServers.mockResolvedValueOnce({
        added: [],
        removed: [],
        errors: { metabase: "connect timeout" },
      });
      const reconnect = okReconnect();
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(
        setMcpServers,
        statusSequence(
          [],
          [failed("metabase", "connect timeout")],
          [failed("metabase", "connect timeout")],
          [failed("metabase", "connect timeout")],
        ),
        reconnect,
      );

      const first = await manager.attach("metabase", METABASE_CFG);
      const second = await manager.attach("metabase", METABASE_CFG);

      const expected = { ok: false, error: "failed: connect timeout", retryable: true };
      assert.deepEqual(first, expected);
      assert.deepEqual(second, expected);
      expect(setMcpServers).toHaveBeenCalledTimes(1);
      expect(reconnect).toHaveBeenCalledWith("metabase");
      assert.deepEqual(manager.attachedNames(), []);
    });

    describe("tool group server keys", () => {
      let cfg: McpServerConfig;
      beforeEach(() => {
        cfg = createSdkMcpServer({ name: "acme_calendar", version: "1.0.0", tools: [] });
      });

      it("reports a registered public name by its server key", () => {
        const manager = new McpServerManager({}, makeRegistry());
        manager.registerIntegrationServer("acme:calendar", "acme_calendar", cfg);
        manager.hydrateSessionStart({ acme_calendar: cfg });

        assert.equal(manager.isRegistered("acme:calendar"), true);
        assert.equal(manager.isInSessionStart("acme:calendar"), true);
      });

      it("finds a connected group under its server key: no SDK call", async () => {
        const setMcpServers = okSetMcpServers();
        const reconnect = okReconnect();
        const manager = new McpServerManager({}, makeRegistry());
        manager.registerIntegrationServer("acme:calendar", "acme_calendar", cfg);
        manager.hydrateSessionStart({ acme_calendar: cfg });
        manager.bind(setMcpServers, statusSequence([connected("acme_calendar")]), reconnect);

        const result = await manager.attach("acme:calendar");

        assert.deepEqual(result, { ok: true, alreadyLive: true });
        expect(setMcpServers).not.toHaveBeenCalled();
        expect(reconnect).not.toHaveBeenCalled();
      });

      it("sends an absent group under its server key, not its public name", async () => {
        const setMcpServers = okSetMcpServers();
        const manager = new McpServerManager({}, makeRegistry());
        manager.registerIntegrationServer("acme:calendar", "acme_calendar", cfg);
        manager.bind(
          setMcpServers,
          statusSequence([], [connected("acme_calendar")]),
          okReconnect(),
        );

        await manager.attach("acme:calendar", cfg);

        const sent = setMcpServers.mock.calls[0]?.[0];
        assert.ok(sent);
        expect(sent).toHaveProperty("acme_calendar");
        expect(sent).not.toHaveProperty(["acme:calendar"]);
      });

      it("re-sends a session-start group with its held config", async () => {
        const setMcpServers = okSetMcpServers();
        const manager = new McpServerManager({}, makeRegistry());
        manager.registerIntegrationServer("acme:calendar", "acme_calendar", cfg);
        manager.hydrateSessionStart({ acme_calendar: cfg });
        manager.bind(
          setMcpServers,
          statusSequence([], [connected("acme_calendar")]),
          okReconnect(),
        );

        const result = await manager.attach("acme:calendar");

        assert.deepEqual(result, { ok: true, alreadyLive: false });
        expect(setMcpServers).toHaveBeenCalledWith(expect.objectContaining({ acme_calendar: cfg }));
      });

      it("fails with the SDK's error for the server key", async () => {
        const setMcpServers = vi.fn<SetMcpServersFn>(async () => ({
          added: [],
          removed: [],
          errors: { acme_calendar: "boom" },
        }));
        const manager = new McpServerManager({}, makeRegistry());
        manager.registerIntegrationServer("acme:calendar", "acme_calendar", cfg);
        manager.bind(setMcpServers, statusSequence([], []), okReconnect());

        const result = await manager.attach("acme:calendar", cfg);

        assert.equal(result.ok, false);
        assert.ok(!result.ok);
        expect(result.error).toContain("boom");
      });

      it("fails a failed in-process group without retry", async () => {
        const reconnect = okReconnect();
        const manager = new McpServerManager({}, makeRegistry());
        manager.registerIntegrationServer("acme:calendar", "acme_calendar", cfg);
        manager.hydrateSessionStart({ acme_calendar: cfg });
        manager.bind(
          okSetMcpServers(),
          statusSequence([failed("acme_calendar", "Already connected to a transport")]),
          reconnect,
        );

        const result = await manager.attach("acme:calendar");

        assert.ok(!result.ok);
        assert.equal(result.retryable, false);
        expect(result.error).toContain("Already connected to a transport");
        expect(reconnect).not.toHaveBeenCalled();
      });

      it("reconnects a failed external server", async () => {
        const reconnect = okReconnect();
        const external: McpServerConfig = { type: "stdio", command: "x" };
        const manager = new McpServerManager({ ext: external }, makeRegistry());
        manager.bind(
          okSetMcpServers(),
          statusSequence([failed("ext")], [connected("ext")]),
          reconnect,
        );

        await manager.attach("ext");

        expect(reconnect).toHaveBeenCalledWith("ext");
      });
    });
  });

  describe("attachConnectionServer", () => {
    const TOKEN = "tok-secret-123";
    const NEW_TOKEN = "tok-secret-456";
    const NOW = 1_800_000_000_000;
    const EXPIRES_IN = 600_000;

    function tokenConfig(token: string): McpServerConfig {
      return {
        type: "http",
        url: "https://mcp.example.com/mcp",
        headers: { Authorization: `Bearer ${token}` },
      };
    }

    let warn: MockInstance<typeof logger.warn>;
    let info: MockInstance<typeof logger.info>;
    let error: MockInstance<typeof logger.error>;
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(NOW);
      warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
      info = vi.spyOn(logger, "info").mockImplementation(() => {});
      error = vi.spyOn(logger, "error").mockImplementation(() => {});
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    function loggedNothingContaining(secret: string): void {
      for (const spy of [warn, info, error]) {
        for (const call of spy.mock.calls) {
          for (const arg of call) {
            assert.ok(!JSON.stringify(arg ?? null).includes(secret), "a log line holds the token");
          }
        }
      }
    }

    it("sends the token config and refreshes it one minute before expiry", async () => {
      const setMcpServers = okSetMcpServers();
      const status = vi.fn<McpServerStatusFn>();
      status.mockResolvedValueOnce([]).mockResolvedValue([connected("gmail")]);
      const getConfig = vi.fn<() => Promise<ConnectionServerConfig>>();
      getConfig
        .mockResolvedValueOnce({
          ok: true,
          config: tokenConfig(TOKEN),
          expiresAt: NOW + EXPIRES_IN,
        })
        .mockResolvedValueOnce({
          ok: true,
          config: tokenConfig(NEW_TOKEN),
          expiresAt: NOW + 2 * EXPIRES_IN,
        });
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(setMcpServers, status);

      const result = await manager.attachConnectionServer("gmail", getConfig);

      assert.deepEqual(result, { ok: true, alreadyLive: false });
      expect(setMcpServers).toHaveBeenCalledWith({
        clack: BASELINE_CLACK,
        gmail: tokenConfig(TOKEN),
      });
      assert.equal(vi.getTimerCount(), 1);

      await vi.advanceTimersByTimeAsync(EXPIRES_IN - 60_000 - 1);
      expect(getConfig).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);

      expect(getConfig).toHaveBeenCalledTimes(2);
      expect(setMcpServers).toHaveBeenLastCalledWith({
        clack: BASELINE_CLACK,
        gmail: tokenConfig(NEW_TOKEN),
      });
      assert.equal(vi.getTimerCount(), 1);
      manager.dispose();
    });

    it("keeps the current config when the refresh fails and logs without the token", async () => {
      const setMcpServers = okSetMcpServers();
      const status = vi.fn<McpServerStatusFn>();
      status.mockResolvedValueOnce([]).mockResolvedValue([connected("gmail")]);
      const getConfig = vi.fn<() => Promise<ConnectionServerConfig>>();
      getConfig
        .mockResolvedValueOnce({
          ok: true,
          config: tokenConfig(TOKEN),
          expiresAt: NOW + EXPIRES_IN,
        })
        .mockResolvedValueOnce({ ok: false, error: "expired" });
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(setMcpServers, status);

      await manager.attachConnectionServer("gmail", getConfig);
      await vi.advanceTimersByTimeAsync(EXPIRES_IN);

      expect(getConfig).toHaveBeenCalledTimes(2);
      expect(setMcpServers).toHaveBeenCalledTimes(1);
      assert.equal(vi.getTimerCount(), 0);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("'gmail'"));
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("expired"));
      loggedNothingContaining(TOKEN);
    });

    it("a second attach of a live server sends the new token and re-arms from its expiry", async () => {
      const setMcpServers = okSetMcpServers();
      const status = vi.fn<McpServerStatusFn>();
      status.mockResolvedValueOnce([]).mockResolvedValue([connected("gmail")]);
      const first = vi.fn<() => Promise<ConnectionServerConfig>>();
      first.mockResolvedValue({
        ok: true,
        config: tokenConfig(TOKEN),
        expiresAt: NOW + EXPIRES_IN,
      });
      const second = vi.fn<() => Promise<ConnectionServerConfig>>();
      second
        .mockResolvedValueOnce({
          ok: true,
          config: tokenConfig(NEW_TOKEN),
          expiresAt: NOW + 2 * EXPIRES_IN,
        })
        .mockResolvedValue({
          ok: true,
          config: tokenConfig(NEW_TOKEN),
          expiresAt: NOW + 10 * EXPIRES_IN,
        });
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(setMcpServers, status);

      await manager.attachConnectionServer("gmail", first);
      const result = await manager.attachConnectionServer("gmail", second);

      assert.deepEqual(result, { ok: true, alreadyLive: true });
      expect(setMcpServers).toHaveBeenLastCalledWith({
        clack: BASELINE_CLACK,
        gmail: tokenConfig(NEW_TOKEN),
      });
      assert.equal(vi.getTimerCount(), 1);

      await vi.advanceTimersByTimeAsync(EXPIRES_IN);
      expect(second).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(EXPIRES_IN);
      expect(second).toHaveBeenCalledTimes(2);
      expect(first).toHaveBeenCalledTimes(1);
      manager.dispose();
    });

    it("waits 30 s before refreshing again when the refresh returns a near-expired token", async () => {
      const status = vi.fn<McpServerStatusFn>();
      status.mockResolvedValueOnce([]).mockResolvedValue([connected("gmail")]);
      const getConfig = vi.fn<() => Promise<ConnectionServerConfig>>();
      getConfig.mockResolvedValue({
        ok: true,
        config: tokenConfig(TOKEN),
        expiresAt: NOW + EXPIRES_IN,
      });
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(okSetMcpServers(), status);

      await manager.attachConnectionServer("gmail", getConfig);
      await vi.advanceTimersByTimeAsync(EXPIRES_IN - 60_000);
      expect(getConfig).toHaveBeenCalledTimes(2);

      await vi.advanceTimersByTimeAsync(29_000);
      expect(getConfig).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(getConfig).toHaveBeenCalledTimes(3);
      manager.dispose();
    });

    it("dispose before the timer stops the refresh", async () => {
      const status = vi.fn<McpServerStatusFn>();
      status.mockResolvedValueOnce([]).mockResolvedValue([connected("gmail")]);
      const getConfig = vi.fn<() => Promise<ConnectionServerConfig>>();
      getConfig.mockResolvedValue({
        ok: true,
        config: tokenConfig(TOKEN),
        expiresAt: NOW + EXPIRES_IN,
      });
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(okSetMcpServers(), status);

      await manager.attachConnectionServer("gmail", getConfig);
      manager.dispose();
      await vi.advanceTimersByTimeAsync(2 * EXPIRES_IN);

      expect(getConfig).toHaveBeenCalledTimes(1);
      assert.equal(vi.getTimerCount(), 0);
    });

    describe("a refresh whose send fails retries after 30 s", () => {
      const failures: [string, (fn: Mock<SetMcpServersFn>) => void][] = [
        [
          "when setMcpServers rejects",
          (fn) => {
            fn.mockRejectedValueOnce(new Error("transport closed"));
          },
        ],
        [
          "when setMcpServers reports an error for the server",
          (fn) => {
            fn.mockResolvedValueOnce({ added: [], removed: [], errors: { gmail: "401" } });
          },
        ],
      ];

      it.each(failures)("%s", async (_label, failSend) => {
        const setMcpServers = okSetMcpServers();
        const status = vi.fn<McpServerStatusFn>();
        status.mockResolvedValueOnce([]).mockResolvedValue([connected("gmail")]);
        const getConfig = vi.fn<() => Promise<ConnectionServerConfig>>();
        getConfig
          .mockResolvedValueOnce({
            ok: true,
            config: tokenConfig(TOKEN),
            expiresAt: NOW + EXPIRES_IN,
          })
          .mockResolvedValue({
            ok: true,
            config: tokenConfig(NEW_TOKEN),
            expiresAt: NOW + 10 * EXPIRES_IN,
          });
        const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
        manager.bind(setMcpServers, status);

        await manager.attachConnectionServer("gmail", getConfig);
        failSend(setMcpServers);
        await vi.advanceTimersByTimeAsync(EXPIRES_IN - 60_000);
        expect(getConfig).toHaveBeenCalledTimes(2);

        await vi.advanceTimersByTimeAsync(29_999);
        expect(getConfig).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(1);
        expect(getConfig).toHaveBeenCalledTimes(3);
        loggedNothingContaining(NEW_TOKEN);
        manager.dispose();
      });
    });

    it("after dispose returns an error without building a config or sending", async () => {
      const setMcpServers = okSetMcpServers();
      const getConfig = vi.fn<() => Promise<ConnectionServerConfig>>();
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(
        setMcpServers,
        vi.fn<McpServerStatusFn>(async () => []),
      );
      manager.dispose();

      const result = await manager.attachConnectionServer("gmail", getConfig);

      assert.deepEqual(result, { ok: false, error: "the run has ended", retryable: false });
      expect(getConfig).not.toHaveBeenCalled();
      expect(setMcpServers).not.toHaveBeenCalled();
    });

    it("dispose while the config is being built sends nothing afterward", async () => {
      const setMcpServers = okSetMcpServers();
      let resolve: (value: ConnectionServerConfig) => void = () => {};
      const getConfig = vi.fn<() => Promise<ConnectionServerConfig>>(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      );
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(
        setMcpServers,
        vi.fn<McpServerStatusFn>(async () => []),
      );

      const pending = manager.attachConnectionServer("gmail", getConfig);
      manager.dispose();
      resolve({ ok: true, config: tokenConfig(TOKEN), expiresAt: NOW + EXPIRES_IN });
      const result = await pending;

      assert.deepEqual(result, { ok: false, error: "the run has ended", retryable: false });
      expect(setMcpServers).not.toHaveBeenCalled();
      assert.equal(vi.getTimerCount(), 0);
    });

    it("returns a retryable error and sends nothing when the first config can't be built", async () => {
      const setMcpServers = okSetMcpServers();
      const getConfig = vi.fn<() => Promise<ConnectionServerConfig>>();
      getConfig.mockResolvedValue({ ok: false, error: "not_connected" });
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(
        setMcpServers,
        vi.fn<McpServerStatusFn>(async () => []),
      );

      const result = await manager.attachConnectionServer("gmail", getConfig);

      assert.deepEqual(result, { ok: false, error: "not_connected", retryable: true });
      expect(setMcpServers).not.toHaveBeenCalled();
      assert.equal(vi.getTimerCount(), 0);
    });

    it("a failed attach logs nothing holding the token and arms no refresh", async () => {
      const setMcpServers = vi.fn<SetMcpServersFn>(async () => ({
        added: [],
        removed: [],
        errors: { gmail: "401 Unauthorized", other: "boom" },
      }));
      const getConfig = vi.fn<() => Promise<ConnectionServerConfig>>();
      getConfig.mockResolvedValue({
        ok: true,
        config: tokenConfig(TOKEN),
        expiresAt: NOW + EXPIRES_IN,
      });
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(setMcpServers);

      const result = await manager.attachConnectionServer("gmail", getConfig);

      assert.equal(result.ok, false);
      assert.equal(vi.getTimerCount(), 0);
      loggedNothingContaining(TOKEN);
    });

    it("succeeds when the server reports connected after the send", async () => {
      // A transport's non-fatal SSE GET error leaves the server `connected`.
      const status = vi.fn<McpServerStatusFn>();
      status.mockResolvedValueOnce([]).mockResolvedValue([connected("gmail")]);
      const getConfig = vi.fn<() => Promise<ConnectionServerConfig>>();
      getConfig.mockResolvedValue({
        ok: true,
        config: tokenConfig(TOKEN),
        expiresAt: NOW + EXPIRES_IN,
      });
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(okSetMcpServers(), status);

      const result = await manager.attachConnectionServer("gmail", getConfig);

      assert.deepEqual(result, { ok: true, alreadyLive: false });
      assert.deepEqual(manager.attachedNames(), ["gmail"]);
      manager.dispose();
    });

    describe("dropServers", () => {
      it("drops the attached names and sends the remaining set", async () => {
        const setMcpServers = okSetMcpServers();
        const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
        manager.seedAttached("gmail", tokenConfig(TOKEN));
        manager.seedAttached("metabase", METABASE_CFG);
        manager.bind(setMcpServers);

        await manager.dropServers(["gmail"]);

        expect(setMcpServers).toHaveBeenCalledTimes(1);
        expect(setMcpServers).toHaveBeenCalledWith({
          clack: BASELINE_CLACK,
          metabase: METABASE_CFG,
        });
        assert.deepEqual(manager.attachedNames(), ["metabase"]);
      });

      it("never drops a session-start server", async () => {
        const setMcpServers = okSetMcpServers();
        const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
        manager.bind(setMcpServers);

        await manager.dropServers(["clack"]);

        expect(setMcpServers).toHaveBeenCalledWith({ clack: BASELINE_CLACK });
      });

      it("clears a pending token refresh", async () => {
        const setMcpServers = okSetMcpServers();
        const status = vi.fn<McpServerStatusFn>();
        status.mockResolvedValueOnce([]).mockResolvedValue([connected("gmail")]);
        const getConfig = vi.fn<() => Promise<ConnectionServerConfig>>();
        getConfig.mockResolvedValue({
          ok: true,
          config: tokenConfig(TOKEN),
          expiresAt: NOW + EXPIRES_IN,
        });
        const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
        manager.bind(setMcpServers, status);

        await manager.attachConnectionServer("gmail", getConfig);
        assert.equal(vi.getTimerCount(), 1);
        await manager.dropServers(["gmail"]);
        assert.equal(vi.getTimerCount(), 0);
        await vi.advanceTimersByTimeAsync(2 * EXPIRES_IN);

        expect(getConfig).toHaveBeenCalledTimes(1);
        expect(setMcpServers).toHaveBeenLastCalledWith({ clack: BASELINE_CLACK });
        manager.dispose();
      });

      it("keeps a server dropped while its token refresh is in flight", async () => {
        const setMcpServers = okSetMcpServers();
        const status = vi.fn<McpServerStatusFn>();
        status.mockResolvedValueOnce([]).mockResolvedValue([connected("gmail")]);
        let releaseRefresh: (value: ConnectionServerConfig) => void = () => {};
        const getConfig = vi.fn<() => Promise<ConnectionServerConfig>>();
        getConfig
          .mockResolvedValueOnce({
            ok: true,
            config: tokenConfig(TOKEN),
            expiresAt: NOW + EXPIRES_IN,
          })
          .mockImplementationOnce(
            () =>
              new Promise((resolve) => {
                releaseRefresh = resolve;
              }),
          );
        const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
        manager.bind(setMcpServers, status);

        await manager.attachConnectionServer("gmail", getConfig);
        await vi.advanceTimersByTimeAsync(EXPIRES_IN);
        expect(getConfig).toHaveBeenCalledTimes(2);
        await manager.dropServers(["gmail"]);
        releaseRefresh({
          ok: true,
          config: tokenConfig("tok-new"),
          expiresAt: NOW + 2 * EXPIRES_IN,
        });
        await vi.advanceTimersByTimeAsync(0);

        expect(setMcpServers).toHaveBeenLastCalledWith({ clack: BASELINE_CLACK });
        assert.deepEqual(manager.attachedNames(), []);
        assert.equal(vi.getTimerCount(), 0);
        manager.dispose();
      });

      it("does nothing once disposed", async () => {
        const setMcpServers = okSetMcpServers();
        const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
        manager.seedAttached("gmail", tokenConfig(TOKEN));
        manager.bind(setMcpServers);
        manager.dispose();

        await manager.dropServers(["gmail"]);

        expect(setMcpServers).not.toHaveBeenCalled();
        assert.deepEqual(manager.attachedNames(), ["gmail"]);
      });

      it("makes no SDK call for an empty list", async () => {
        const setMcpServers = okSetMcpServers();
        const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
        manager.seedAttached("gmail", tokenConfig(TOKEN));
        manager.bind(setMcpServers);

        await manager.dropServers([]);

        expect(setMcpServers).not.toHaveBeenCalled();
        assert.deepEqual(manager.attachedNames(), ["gmail"]);
      });

      it("logs a scrubbed warning when the SDK call throws", async () => {
        const setMcpServers = vi.fn<SetMcpServersFn>();
        setMcpServers.mockRejectedValue(new Error("boom"));
        const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
        manager.seedAttached("gmail", tokenConfig(TOKEN));
        manager.bind(setMcpServers);

        await manager.dropServers(["gmail"]);

        expect(warn).toHaveBeenCalledWith(expect.stringContaining("boom"));
        assert.deepEqual(manager.attachedNames(), []);
      });
    });

    describe("Disconnected mid-turn", () => {
      const USER = "U_ALICE";
      const DETACHED =
        "Detached MCP server 'gmail': the requester's connection is no longer usable";
      let listeners: ((userId: string, provider: string) => void)[];
      let unsubscribes: Mock<() => void>[];
      let subscribe: Mock<ConnectionServerBinding["subscribe"]>;

      function fireGrantChanged(userId: string, provider: string): void {
        for (const listener of listeners) listener(userId, provider);
      }

      beforeEach(() => {
        listeners = [];
        unsubscribes = [];
        subscribe = vi.fn<ConnectionServerBinding["subscribe"]>((listener) => {
          listeners.push(listener);
          const unsubscribe = vi.fn<() => void>();
          unsubscribes.push(unsubscribe);
          return unsubscribe;
        });
      });

      async function attachBound(isUsable: Mock<() => Promise<boolean>>) {
        const setMcpServers = okSetMcpServers();
        const status = vi.fn<McpServerStatusFn>();
        status.mockResolvedValueOnce([]).mockResolvedValue([connected("gmail")]);
        const getConfig = vi.fn<() => Promise<ConnectionServerConfig>>();
        getConfig.mockResolvedValue({
          ok: true,
          config: tokenConfig(TOKEN),
          expiresAt: NOW + EXPIRES_IN,
        });
        const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
        manager.bind(setMcpServers, status);
        const binding: ConnectionServerBinding = {
          userId: USER,
          provider: "google",
          isUsable,
          subscribe,
        };
        const result = await manager.attachConnectionServer("gmail", getConfig, binding);
        assert.deepEqual(result, { ok: true, alreadyLive: false });
        return { manager, setMcpServers, getConfig };
      }

      it("subscribes once per server, replacing the earlier subscription", async () => {
        const isUsable = vi.fn<() => Promise<boolean>>(async () => true);
        const { manager, getConfig } = await attachBound(isUsable);
        await manager.attachConnectionServer("gmail", getConfig, {
          userId: USER,
          provider: "google",
          isUsable,
          subscribe,
        });

        expect(subscribe).toHaveBeenCalledTimes(2);
        expect(unsubscribes[0]).toHaveBeenCalledTimes(1);
        expect(unsubscribes[1]).not.toHaveBeenCalled();
        manager.dispose();
      });

      it("drops the server and stops its refresh when the grant is no longer usable", async () => {
        const isUsable = vi.fn<() => Promise<boolean>>(async () => false);
        const { manager, setMcpServers, getConfig } = await attachBound(isUsable);
        assert.equal(vi.getTimerCount(), 1);

        fireGrantChanged(USER, "google");
        await vi.advanceTimersByTimeAsync(0);

        expect(isUsable).toHaveBeenCalledTimes(1);
        expect(setMcpServers).toHaveBeenLastCalledWith({ clack: BASELINE_CLACK });
        assert.deepEqual(manager.attachedNames(), []);
        assert.equal(vi.getTimerCount(), 0);
        expect(unsubscribes[0]).toHaveBeenCalledTimes(1);
        expect(info).toHaveBeenCalledWith(DETACHED);
        await vi.advanceTimersByTimeAsync(2 * EXPIRES_IN);
        expect(getConfig).toHaveBeenCalledTimes(1);
        manager.dispose();
      });

      it("treats a throwing usability check as unusable", async () => {
        const isUsable = vi.fn<() => Promise<boolean>>(async () => {
          throw new Error("store unreadable");
        });
        const { manager, setMcpServers } = await attachBound(isUsable);

        fireGrantChanged(USER, "google");
        await vi.advanceTimersByTimeAsync(0);

        expect(setMcpServers).toHaveBeenLastCalledWith({ clack: BASELINE_CLACK });
        assert.deepEqual(manager.attachedNames(), []);
        expect(warn).toHaveBeenCalledWith(
          "Connection check for MCP server 'gmail' failed; treating it as unusable: store unreadable",
        );
        manager.dispose();
      });

      it("keeps the server when the grant is still usable", async () => {
        const isUsable = vi.fn<() => Promise<boolean>>(async () => true);
        const { manager, setMcpServers } = await attachBound(isUsable);

        fireGrantChanged(USER, "google");
        await vi.advanceTimersByTimeAsync(0);

        expect(isUsable).toHaveBeenCalledTimes(1);
        expect(setMcpServers).toHaveBeenCalledTimes(1);
        assert.deepEqual(manager.attachedNames(), ["gmail"]);
        assert.equal(vi.getTimerCount(), 1);
        manager.dispose();
      });

      it("ignores an event for another user or provider", async () => {
        const isUsable = vi.fn<() => Promise<boolean>>(async () => false);
        const { manager, setMcpServers } = await attachBound(isUsable);

        fireGrantChanged("U_BOB", "google");
        fireGrantChanged(USER, "github");
        await vi.advanceTimersByTimeAsync(0);

        expect(isUsable).not.toHaveBeenCalled();
        expect(setMcpServers).toHaveBeenCalledTimes(1);
        assert.deepEqual(manager.attachedNames(), ["gmail"]);
        manager.dispose();
      });

      it("a due refresh drops the server instead of re-attaching when the grant is unusable", async () => {
        const isUsable = vi.fn<() => Promise<boolean>>(async () => false);
        const { manager, setMcpServers, getConfig } = await attachBound(isUsable);

        await vi.advanceTimersByTimeAsync(EXPIRES_IN);

        expect(isUsable).toHaveBeenCalledTimes(1);
        expect(getConfig).toHaveBeenCalledTimes(1);
        expect(setMcpServers).toHaveBeenLastCalledWith({ clack: BASELINE_CLACK });
        assert.deepEqual(manager.attachedNames(), []);
        assert.equal(vi.getTimerCount(), 0);
        expect(info).toHaveBeenCalledWith(DETACHED);
        manager.dispose();
      });

      it("a refresh whose config fails drops the server when the grant became unusable", async () => {
        const isUsable = vi.fn<() => Promise<boolean>>();
        isUsable.mockResolvedValueOnce(true).mockResolvedValue(false);
        const { manager, setMcpServers, getConfig } = await attachBound(isUsable);
        getConfig.mockResolvedValue({ ok: false, error: "expired" });

        await vi.advanceTimersByTimeAsync(EXPIRES_IN);

        expect(getConfig).toHaveBeenCalledTimes(2);
        expect(isUsable).toHaveBeenCalledTimes(2);
        expect(setMcpServers).toHaveBeenLastCalledWith({ clack: BASELINE_CLACK });
        assert.deepEqual(manager.attachedNames(), []);
        manager.dispose();
      });

      it("dispose unsubscribes every server", async () => {
        const isUsable = vi.fn<() => Promise<boolean>>(async () => false);
        const { manager, setMcpServers } = await attachBound(isUsable);

        manager.dispose();
        expect(unsubscribes[0]).toHaveBeenCalledTimes(1);
        fireGrantChanged(USER, "google");
        await vi.advanceTimersByTimeAsync(0);
        expect(isUsable).not.toHaveBeenCalled();
        expect(setMcpServers).toHaveBeenCalledTimes(1);
      });
    });
  });

  describe("dropServersWithin", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("rejects at the timeout while later queued work keeps waiting for the real call", async () => {
      const setMcpServers = okSetMcpServers();
      let resolveFirst: (value: Awaited<ReturnType<SetMcpServersFn>>) => void = () => {};
      setMcpServers.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
      );
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(setMcpServers);
      manager.seedAttached("monday", METABASE_CFG);

      const onRejected = vi.fn<(error: Error) => void>();
      const dropped = manager.dropServersWithin(["monday"], 1_000).catch(onRejected);
      const attached = manager.attach("metabase", METABASE_CFG);

      await vi.advanceTimersByTimeAsync(999);
      expect(onRejected).not.toHaveBeenCalled();
      expect(setMcpServers).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      await dropped;
      expect(onRejected).toHaveBeenCalledWith(
        expect.objectContaining({ message: "not dropped within 1000 ms" }),
      );
      expect(setMcpServers).toHaveBeenCalledTimes(1);

      resolveFirst({ added: [], removed: [], errors: {} });
      const result = await attached;

      expect(result.ok).toBe(true);
      expect(setMcpServers).toHaveBeenCalledTimes(2);
    });

    it("rejects when setMcpServers rejects", async () => {
      const setMcpServers = okSetMcpServers();
      setMcpServers.mockRejectedValueOnce(new Error("boom"));
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      manager.bind(setMcpServers);
      manager.seedAttached("monday", METABASE_CFG);

      await expect(manager.dropServersWithin(["monday"], 1_000)).rejects.toThrow("boom");
    });
  });

  describe("registry queries", () => {
    it("knowsServer reflects registry entries", () => {
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      assert.equal(manager.knowsServer("metabase"), true);
      assert.equal(manager.knowsServer("nonexistent"), false);
    });

    it("knownNames returns sorted registry keys", () => {
      const manager = new McpServerManager({ clack: BASELINE_CLACK }, makeRegistry());
      assert.deepEqual(manager.knownNames(), ["metabase", "monday"]);
    });
  });
});

describe("prepareMcpSession + completeSessionStart — pre-attached topic servers", () => {
  const REGISTRY: McpServerRegistry = {
    metabase: { alwaysLoad: false, description: "Metabase" },
    sentry: { alwaysLoad: false, description: "Sentry" },
    "trivia:management": { alwaysLoad: false, description: "Trivia admin" },
  };

  function stdioCfg(name: string): McpServerConfig {
    return { type: "stdio", command: `${name}-mcp`, args: [], env: {} };
  }

  function makeSetupSession(overrides: Partial<SessionContext> = {}): SessionContext {
    return {
      sessionId: "s1",
      channelId: "C1",
      messageTs: "1.0",
      threadTs: "1.0",
      userId: "U123",
      trigger: { type: "mentions", userId: "U123", messageTs: "1.0", messageText: "test" },
      messages: [],
      threadContext: [],
      errors: [],
      lastActivity: Date.now(),
      createdAt: Date.now(),
      ...overrides,
    };
  }

  function makeDeps(overrides: Partial<McpSessionSetupDeps> = {}): McpSessionSetupDeps {
    return {
      getConfiguredMcpServerNames: vi.fn(() => []),
      loadAlwaysOnMcpServers: vi.fn(async () => undefined),
      updateSession: vi.fn(async () => null),
      loadMcpServer: vi.fn(async (name: string) =>
        name === "metabase" || name === "sentry" ? stdioCfg(name) : undefined,
      ),
      ensureSessionDownloadsDir: vi.fn(async (id: string) => `/downloads/${id}`),
      getConnectionServer: vi.fn(() => undefined),
      ...overrides,
    };
  }

  const config = { mcpServers: {} } as Config;

  beforeEach(() => {
    vi.mocked(getLoadedPluginIntegrations).mockReturnValue([]);
    vi.mocked(resolveEffectiveRegistry).mockReturnValue({ registry: REGISTRY, unmapped: [] });
    vi.mocked(hiddenMcpServers).mockReturnValue([]);
    vi.mocked(visibleMcpRegistry).mockImplementation((registry) => registry);
  });

  describe("servers hidden from the role", () => {
    beforeEach(() => {
      vi.mocked(hiddenMcpServers).mockReturnValue(["sentry"]);
      vi.mocked(visibleMcpRegistry).mockReturnValue({
        metabase: REGISTRY.metabase,
        "trivia:management": REGISTRY["trivia:management"],
      });
    });

    it("asks which servers are hidden from the full registry and the role", async () => {
      await prepareMcpSession(makeSetupSession(), config, "dev", [], makeDeps());

      expect(hiddenMcpServers).toHaveBeenCalledWith(REGISTRY, "dev");
      expect(visibleMcpRegistry).toHaveBeenCalledWith(REGISTRY, "dev");
    });

    it("returns the registry without hidden names, alongside those names", async () => {
      const setup = await prepareMcpSession(makeSetupSession(), config, "member", [], makeDeps());

      assert.ok(!("sentry" in setup.registry));
      assert.ok("metabase" in setup.registry);
      assert.deepEqual(setup.hiddenNames, ["sentry"]);
    });

    it("returns the registry unchanged with no hidden names when none is hidden", async () => {
      vi.mocked(hiddenMcpServers).mockReturnValue([]);
      vi.mocked(visibleMcpRegistry).mockReturnValue(REGISTRY);

      const setup = await prepareMcpSession(makeSetupSession(), config, "member", [], makeDeps());

      assert.deepEqual(setup.registry, REGISTRY);
      assert.deepEqual(setup.hiddenNames, []);
    });

    it("does not give a hidden alwaysLoad server to always-on loading", async () => {
      const metabase = { alwaysLoad: true, description: "Metabase" };
      vi.mocked(resolveEffectiveRegistry).mockReturnValue({
        registry: { metabase, sentry: { alwaysLoad: true, description: "Sentry" } },
        unmapped: [],
      });
      vi.mocked(visibleMcpRegistry).mockReturnValue({ metabase });
      const deps = makeDeps();

      await prepareMcpSession(makeSetupSession(), config, "member", [], deps);

      expect(deps.loadAlwaysOnMcpServers).toHaveBeenCalledWith({ metabase });
    });

    it("keeps a hidden persisted name on the session without loading or seeding it", async () => {
      const deps = makeDeps();

      const setup = await prepareMcpSession(
        makeSetupSession({ attachedIntegrations: ["sentry"] }),
        config,
        "member",
        [],
        deps,
      );

      expect(deps.loadMcpServer).not.toHaveBeenCalled();
      assert.deepEqual(setup.resumedAttached, {});
      assert.equal(setup.manager.isRegistered("sentry"), false);
      expect(deps.updateSession).not.toHaveBeenCalled();
    });

    it("keeps a hidden persisted name when rewriting out a stale one", async () => {
      vi.spyOn(logger, "warn").mockImplementation(() => {});
      const deps = makeDeps();

      await prepareMcpSession(
        makeSetupSession({ attachedIntegrations: ["gone", "sentry", "metabase"] }),
        config,
        "member",
        [],
        deps,
      );

      expect(deps.updateSession).toHaveBeenCalledWith("s1", {
        attachedIntegrations: ["sentry", "metabase"],
      });
      expect(deps.loadMcpServer).toHaveBeenCalledTimes(1);
      expect(deps.loadMcpServer).toHaveBeenCalledWith("metabase");
    });

    it("does not load a hidden pre-attached name", async () => {
      const deps = makeDeps();

      const setup = await prepareMcpSession(makeSetupSession(), config, "member", ["sentry"], deps);

      expect(deps.loadMcpServer).not.toHaveBeenCalled();
      assert.deepEqual(setup.preAttached, {});
    });

    it("tells the manager what is hidden, and keeps it out of the known names", async () => {
      const { manager } = await prepareMcpSession(
        makeSetupSession(),
        config,
        "member",
        [],
        makeDeps(),
      );

      assert.equal(manager.isHidden("sentry"), true);
      assert.equal(manager.isHidden("metabase"), false);
      assert.deepEqual(manager.knownNames(), ["metabase", "trivia:management"]);
      assert.equal(manager.knowsServer("sentry"), false);
    });
  });

  it("loads the server behind a pre-attached registry name into the session-start map", async () => {
    const deps = makeDeps();
    const setup = await prepareMcpSession(
      makeSetupSession(),
      config,
      "member",
      ["response-rendering", "metabase"],
      deps,
    );
    const result = completeSessionStart(setup, { clack: BASELINE_CLACK });

    assert.ok("metabase" in result);
    assert.equal(setup.manager.isInSessionStart("metabase"), true);
    const loadedNames = vi.mocked(deps.loadMcpServer).mock.calls.map((c) => c[0]);
    assert.ok(loadedNames.includes("metabase"));
    assert.ok(!loadedNames.includes("response-rendering"));
  });

  it("skips a registry name with no mcp.json server (plugin on-demand / instructions-only)", async () => {
    const deps = makeDeps();
    const setup = await prepareMcpSession(
      makeSetupSession(),
      config,
      "member",
      ["trivia:management"],
      deps,
    );

    assert.deepEqual(setup.preAttached, {});
    const loadedNames = vi.mocked(deps.loadMcpServer).mock.calls.map((c) => c[0]);
    assert.ok(loadedNames.includes("trivia:management"));
  });

  it("logs and skips a server whose config fails to load", async () => {
    const deps = makeDeps({
      loadMcpServer: vi.fn(async (name: string) => {
        if (name === "metabase") throw new Error("boom");
        return undefined;
      }),
    });
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const setup = await prepareMcpSession(makeSetupSession(), config, "member", ["metabase"], deps);

    assert.deepEqual(setup.preAttached, {});
    assert.ok(warn.mock.calls.some((c) => String(c[0]).includes("pre-attached topic 'metabase'")));
  });

  it("keeps a persisted name whose load throws when rewriting out a stale one", async () => {
    const deps = makeDeps({
      loadMcpServer: vi.fn(async (name: string) => {
        if (name === "metabase") throw new Error("boom");
        return undefined;
      }),
    });
    vi.spyOn(logger, "warn").mockImplementation(() => {});

    await prepareMcpSession(
      makeSetupSession({ attachedIntegrations: ["gone", "metabase"] }),
      config,
      "member",
      [],
      deps,
    );

    expect(deps.updateSession).toHaveBeenCalledWith("s1", { attachedIntegrations: ["metabase"] });
  });

  it("does not load a pre-attached name twice when it is already resumed", async () => {
    const deps = makeDeps();
    const setup = await prepareMcpSession(
      makeSetupSession({ attachedIntegrations: ["metabase"] }),
      config,
      "member",
      ["metabase"],
      deps,
    );

    assert.equal(vi.mocked(deps.loadMcpServer).mock.calls.length, 1);
    assert.deepEqual(setup.preAttached, {});
    assert.ok("metabase" in setup.resumedAttached);
  });

  it("does not load a pre-attached name that is already an always-on external", async () => {
    vi.mocked(resolveEffectiveRegistry).mockReturnValue({
      registry: { ...REGISTRY, github: { alwaysLoad: true, description: "GitHub" } },
      unmapped: [],
    });
    const deps = makeDeps({
      loadAlwaysOnMcpServers: vi.fn(async () => ({ github: stdioCfg("github") })),
    });
    const setup = await prepareMcpSession(makeSetupSession(), config, "member", ["github"], deps);

    assert.deepEqual(setup.preAttached, {});
    assert.equal(vi.mocked(deps.loadMcpServer).mock.calls.length, 0);
  });

  it("orders pre-attached servers by the topic list, after always-on externals and before clack/plugin servers", async () => {
    const deps = makeDeps({
      loadAlwaysOnMcpServers: vi.fn(async () => ({ github: stdioCfg("github") })),
    });
    const setup = await prepareMcpSession(
      makeSetupSession(),
      config,
      "member",
      ["sentry", "metabase"],
      deps,
    );
    const result = completeSessionStart(setup, { clack: BASELINE_CLACK });

    assert.deepEqual(Object.keys(result), ["github", "sentry", "metabase", "clack"]);
  });

  it("resolves the session downloads placeholder in always-on, resumed and pre-attached configs", async () => {
    function placeholderCfg(name: string): McpStdioServerConfig {
      return {
        type: "stdio",
        command: `${name}-mcp`,
        args: [],
        env: { OUT: "${CLACK_SESSION_DOWNLOADS_DIR}" },
      };
    }
    const deps = makeDeps({
      loadAlwaysOnMcpServers: vi.fn(async () => ({ github: placeholderCfg("github") })),
      loadMcpServer: vi.fn(async (name: string) => placeholderCfg(name)),
    });
    const setup = await prepareMcpSession(
      makeSetupSession({ sessionId: "sess-9", attachedIntegrations: ["sentry"] }),
      config,
      "member",
      ["metabase"],
      deps,
    );

    expect(deps.ensureSessionDownloadsDir).toHaveBeenCalledWith("sess-9");
    const resolved = (name: string): McpServerConfig => ({
      ...placeholderCfg(name),
      env: { OUT: "/downloads/sess-9" },
    });
    assert.deepEqual(setup.alwaysOnExternals, { github: resolved("github") });
    assert.deepEqual(setup.resumedAttached, { sentry: resolved("sentry") });
    assert.deepEqual(setup.preAttached, { metabase: resolved("metabase") });
  });

  it("still resolves the placeholder, with a warning, when the session folder can't be created", async () => {
    const deps = makeDeps({
      loadAlwaysOnMcpServers: vi.fn(async () => ({
        github: { ...stdioCfg("github"), env: { OUT: "${CLACK_SESSION_DOWNLOADS_DIR}" } },
      })),
      ensureSessionDownloadsDir: vi.fn(async () => {
        throw new Error("ENOSPC");
      }),
    });
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const setup = await prepareMcpSession(
      makeSetupSession({ sessionId: "sess-9" }),
      config,
      "member",
      [],
      deps,
    );

    const expected = join(getDownloadsDir(), "sess-9");
    assert.deepEqual(setup.alwaysOnExternals, {
      github: { ...stdioCfg("github"), env: { OUT: expected } },
    });
    assert.ok(warn.mock.calls.some((c) => String(c[0]).includes("ENOSPC")));
  });

  describe("connection-bound servers", () => {
    const gmailEntry = (): ConnectionMcpServer => ({
      feature: "google:gmail",
      config: {
        type: "http",
        url: "https://gmail.example.com/mcp",
        headers: { Authorization: "Bearer ${CLACK_CONNECTION_TOKEN}" },
      },
      redactResults: true,
    });

    const connectionDeps = (entry: ConnectionMcpServer = gmailEntry()): McpSessionSetupDeps =>
      makeDeps({
        getConnectionServer: vi.fn((name: string) => (name === "gmail" ? entry : undefined)),
        loadMcpServer: vi.fn(async () => undefined),
      });

    describe.each([
      {
        label: "alwaysLoad on a connection-bound server",
        alwaysLoad: true,
        topics: [],
        text: "alwaysLoad is ignored",
      },
      {
        label: "a pre-attached topic naming a connection-bound server",
        alwaysLoad: false,
        topics: ["gmail"],
        text: "not pre-loaded",
      },
    ])("warns once per mcp.json load about $label", ({ alwaysLoad, topics, text }) => {
      beforeEach(() => {
        vi.mocked(resolveEffectiveRegistry).mockReturnValue({
          registry: { ...REGISTRY, gmail: { alwaysLoad, description: "Gmail" } },
          unmapped: [],
        });
      });

      const countWarnings = (warn: MockInstance<typeof logger.warn>): number =>
        warn.mock.calls.filter((c) => String(c[0]).includes(text)).length;

      it("warns once across turns with the same loaded entry", async () => {
        const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
        const deps = connectionDeps();

        await prepareMcpSession(makeSetupSession(), config, "member", topics, deps);
        await prepareMcpSession(makeSetupSession(), config, "member", topics, deps);

        assert.equal(countWarnings(warn), 1);
      });

      it("warns again for the entry of a new load", async () => {
        const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});

        await prepareMcpSession(makeSetupSession(), config, "member", topics, connectionDeps());
        await prepareMcpSession(makeSetupSession(), config, "member", topics, connectionDeps());

        assert.equal(countWarnings(warn), 2);
      });
    });

    it("warns that alwaysLoad is ignored and keeps the server out of the session start", async () => {
      vi.mocked(resolveEffectiveRegistry).mockReturnValue({
        registry: { ...REGISTRY, gmail: { alwaysLoad: true, description: "Gmail" } },
        unmapped: [],
      });
      const deps = connectionDeps();
      const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
      const setup = await prepareMcpSession(makeSetupSession(), config, "member", [], deps);
      const result = completeSessionStart(setup, { clack: BASELINE_CLACK });

      expect(deps.getConnectionServer).toHaveBeenCalledWith("gmail");
      const warnings = warn.mock.calls.map((c) => String(c[0]));
      assert.equal(warnings.filter((w) => w.includes("'gmail'")).length, 1);
      assert.ok(warnings.some((w) => w.includes("alwaysLoad is ignored")));
      assert.ok(!("gmail" in setup.alwaysOnExternals));
      assert.ok(!("gmail" in setup.preAttached));
      assert.ok(!("gmail" in result));
    });

    it("warns that a pre-attached connection-bound server is not pre-loaded", async () => {
      vi.mocked(resolveEffectiveRegistry).mockReturnValue({
        registry: { ...REGISTRY, gmail: { alwaysLoad: false, description: "Gmail" } },
        unmapped: [],
      });
      const deps = connectionDeps();
      const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
      const setup = await prepareMcpSession(makeSetupSession(), config, "member", ["gmail"], deps);
      const result = completeSessionStart(setup, { clack: BASELINE_CLACK });

      const warnings = warn.mock.calls.map((c) => String(c[0]));
      assert.equal(warnings.filter((w) => w.includes("'gmail'")).length, 1);
      assert.ok(warnings.some((w) => w.includes("not pre-loaded")));
      expect(deps.loadMcpServer).not.toHaveBeenCalledWith("gmail");
      assert.ok(!("gmail" in setup.alwaysOnExternals));
      assert.ok(!("gmail" in setup.preAttached));
      assert.ok(!("gmail" in result));
    });

    it("keeps a persisted connection-bound attachment without loading it", async () => {
      vi.mocked(resolveEffectiveRegistry).mockReturnValue({
        registry: { ...REGISTRY, gmail: { alwaysLoad: false, description: "Gmail" } },
        unmapped: [],
      });
      const deps = connectionDeps();
      const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
      const setup = await prepareMcpSession(
        makeSetupSession({ attachedIntegrations: ["gone", "gmail"] }),
        config,
        "member",
        [],
        deps,
      );

      expect(deps.loadMcpServer).not.toHaveBeenCalledWith("gmail");
      assert.ok(!("gmail" in setup.resumedAttached));
      expect(deps.updateSession).toHaveBeenCalledWith("s1", { attachedIntegrations: ["gmail"] });
      assert.ok(!warn.mock.calls.some((c) => String(c[0]).includes("'gmail'")));
    });
  });

  it("gives the manager the session downloads dir for later attaches", async () => {
    const deps = makeDeps();
    const setup = await prepareMcpSession(
      makeSetupSession({ sessionId: "sess-2" }),
      config,
      "member",
      [],
      deps,
    );
    const setMcpServers = okSetMcpServers();
    setup.manager.bind(setMcpServers);

    await setup.manager.attach("metabase", {
      type: "http",
      url: "https://x",
      headers: { "X-Dir": "${CLACK_SESSION_DOWNLOADS_DIR}" },
    });

    assert.deepEqual(setMcpServers.mock.calls[0]?.[0].metabase, {
      type: "http",
      url: "https://x",
      headers: { "X-Dir": "/downloads/sess-2" },
    });
  });
});

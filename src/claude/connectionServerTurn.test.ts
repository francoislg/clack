import { describe, it, expect, vi, beforeEach } from "vitest";
import { reattachConnectionServers } from "./connectionServerTurn.js";
import { McpServerManager } from "./mcpServerManager.js";
import type { ConversationChoice } from "./privateConversations.js";
import { isFeatureUsable } from "../connections/featureUsable.js";
import {
  connectionServerConfig,
  resolveConnectionServer,
  type ConnectionServer,
  type ConnectionServerConfig,
} from "../connections/mcpServers.js";
import { NO_CONNECTION_ACCESS, type TurnConnectionAccess } from "../tools/pluginConnectionGate.js";
import { makeSession } from "../slack/requesterAccess.testHelpers.js";
import { logger } from "../logger.js";
import { onGrantChanged } from "../connections/store.js";
import type { SessionContext } from "../sessions.js";

vi.mock("../connections/mcpServers.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../connections/mcpServers.js")>()),
  resolveConnectionServer: vi.fn(),
  connectionServerConfig: vi.fn(),
}));
vi.mock("../connections/featureUsable.js", () => ({
  isFeatureUsable: vi.fn(),
}));

const OWNER = "U_ALICE";
const FEATURE = "google:gmail";

function server(name: string): ConnectionServer {
  return {
    name,
    feature: FEATURE,
    provider: "google",
    server: {
      feature: FEATURE,
      config: { type: "http", url: `https://www.googleapis.com/${name}` },
      redactResults: true,
    },
  };
}

function sessionWith(attachedServers: string[]): SessionContext {
  return {
    ...makeSession(),
    privateConversations: [{ userId: OWNER, sdkSessionId: "sdk-1", attachedServers }],
  };
}

function access(requesterId: string, usable: string[] = [FEATURE]): TurnConnectionAccess {
  return {
    ...NO_CONNECTION_ACCESS,
    requesterId,
    connectionUserId: requesterId,
    usableFeatures: new Set(usable),
  };
}

function binding(userId: string = OWNER) {
  return { userId, provider: "google", isUsable: expect.any(Function), subscribe: onGrantChanged };
}

const PRIVATE: ConversationChoice = {
  kind: "private",
  ownerId: OWNER,
  resumeId: "sdk-1",
  fork: false,
};

describe("reattachConnectionServers", () => {
  let manager: ReturnType<typeof vi.mockObject<McpServerManager>>;

  beforeEach(() => {
    manager = vi.mockObject(new McpServerManager({}, {}));
    manager.attachConnectionServer.mockResolvedValue({ ok: true, alreadyLive: false });
    vi.mocked(resolveConnectionServer).mockImplementation((name) => server(name));
  });

  it("re-attaches the owner's servers in their private turn, building the config with the owner's token", async () => {
    const built: ConnectionServerConfig = { ok: false, error: "x" };
    vi.mocked(connectionServerConfig).mockResolvedValue(built);

    await reattachConnectionServers({
      session: sessionWith(["gmail"]),
      conversation: PRIVATE,
      access: access(OWNER),
      manager,
    });

    expect(manager.attachConnectionServer).toHaveBeenCalledWith(
      "gmail",
      expect.any(Function),
      binding(),
    );
    const [, getConfig, passedBinding] = manager.attachConnectionServer.mock.calls[0];
    await expect(getConfig()).resolves.toBe(built);
    expect(connectionServerConfig).toHaveBeenCalledWith(server("gmail"), OWNER, undefined);
    vi.mocked(isFeatureUsable).mockResolvedValue(false);
    await expect(passedBinding!.isUsable()).resolves.toBe(false);
    expect(isFeatureUsable).toHaveBeenCalledWith(FEATURE, OWNER);
    expect(manager.recordTopicAttached).toHaveBeenCalledWith("gmail");
  });

  it("re-attaches with the job creator's token in a scheduled run run-now'd by another user", async () => {
    await reattachConnectionServers({
      session: sessionWith(["gmail"]),
      conversation: PRIVATE,
      access: { ...access("U_BOB"), connectionUserId: OWNER, scheduled: true },
      manager,
    });

    expect(manager.attachConnectionServer).toHaveBeenCalledWith(
      "gmail",
      expect.any(Function),
      binding(),
    );
  });

  it("requests no token for a server hidden from the role, drops it and leaves the session as is", async () => {
    vi.mocked(connectionServerConfig).mockClear();
    manager.isHidden.mockImplementation((name) => name === "gmail");
    const session = sessionWith(["gmail"]);

    await reattachConnectionServers({
      session,
      conversation: PRIVATE,
      access: access(OWNER),
      manager,
    });

    expect(manager.attachConnectionServer).not.toHaveBeenCalled();
    expect(connectionServerConfig).not.toHaveBeenCalled();
    expect(manager.dropServers).toHaveBeenCalledWith(["gmail"]);
    expect(session.privateConversations).toEqual(sessionWith(["gmail"]).privateConversations);
  });

  it("attaches nothing in a shared conversation", async () => {
    await reattachConnectionServers({
      session: sessionWith(["gmail"]),
      conversation: { kind: "shared", fork: false },
      access: access(OWNER),
      manager,
    });
    expect(manager.attachConnectionServer).not.toHaveBeenCalled();
  });

  it("attaches nothing in another user's private turn", async () => {
    await reattachConnectionServers({
      session: sessionWith(["gmail"]),
      conversation: { kind: "private", ownerId: "U_BOB", fork: false },
      access: access("U_BOB"),
      manager,
    });
    expect(manager.attachConnectionServer).not.toHaveBeenCalled();
  });

  it("attaches nothing when the feature isn't usable this turn", async () => {
    await reattachConnectionServers({
      session: sessionWith(["gmail"]),
      conversation: PRIVATE,
      access: access(OWNER, []),
      manager,
    });
    expect(manager.attachConnectionServer).not.toHaveBeenCalled();
    expect(manager.dropServers).toHaveBeenCalledWith(["gmail"]);
  });

  it("attaches nothing when a permission denies the feature this turn", async () => {
    await reattachConnectionServers({
      session: sessionWith(["gmail"]),
      conversation: PRIVATE,
      access: {
        ...access(OWNER, []),
        featureStatus: new Map([[FEATURE, "not_permitted"]]),
        deniedFeatures: new Map([
          [FEATURE, { permissionId: `${FEATURE}/where`, reason: "Gmail only works in a DM." }],
        ]),
      },
      manager,
    });
    expect(manager.attachConnectionServer).not.toHaveBeenCalled();
    expect(manager.dropServers).toHaveBeenCalledWith(["gmail"]);
  });

  it("does not drop a server it re-attached", async () => {
    await reattachConnectionServers({
      session: sessionWith(["gmail"]),
      conversation: PRIVATE,
      access: access(OWNER),
      manager,
    });
    expect(manager.attachConnectionServer).toHaveBeenCalledWith(
      "gmail",
      expect.any(Function),
      binding(),
    );
    expect(manager.dropServers).not.toHaveBeenCalled();
  });

  it("drops a server whose attach throws", async () => {
    manager.attachConnectionServer.mockRejectedValue(new Error("boom"));
    await reattachConnectionServers({
      session: sessionWith(["gmail"]),
      conversation: PRIVATE,
      access: access(OWNER),
      manager,
    });
    expect(manager.dropServers).toHaveBeenCalledWith(["gmail"]);
  });

  it("skips a server that no longer resolves", async () => {
    vi.mocked(resolveConnectionServer).mockReturnValue(undefined);
    await reattachConnectionServers({
      session: sessionWith(["gmail"]),
      conversation: PRIVATE,
      access: access(OWNER),
      manager,
    });
    expect(resolveConnectionServer).toHaveBeenCalledWith("gmail");
    expect(manager.attachConnectionServer).not.toHaveBeenCalled();
    expect(manager.dropServers).toHaveBeenCalledWith(["gmail"]);
  });

  it("builds each requester's re-attach config with their own userId only", async () => {
    const BOB = "U_BOB";
    const session: SessionContext = {
      ...makeSession(),
      privateConversations: [
        { userId: OWNER, sdkSessionId: "sdk-1", attachedServers: ["gmail"] },
        { userId: BOB, sdkSessionId: "sdk-2", attachedServers: ["gmail"] },
      ],
    };
    vi.mocked(connectionServerConfig).mockResolvedValue({ ok: false, error: "x" });

    for (const userId of [OWNER, BOB]) {
      manager.attachConnectionServer.mockClear();
      vi.mocked(connectionServerConfig).mockClear();

      await reattachConnectionServers({
        session,
        conversation: { kind: "private", ownerId: userId, resumeId: "sdk", fork: false },
        access: access(userId),
        manager,
      });

      expect(manager.attachConnectionServer).toHaveBeenCalledTimes(1);
      expect(manager.attachConnectionServer).toHaveBeenCalledWith(
        "gmail",
        expect.any(Function),
        binding(userId),
      );
      await manager.attachConnectionServer.mock.calls[0][1]();
      expect(connectionServerConfig).toHaveBeenCalledTimes(1);
      expect(connectionServerConfig).toHaveBeenCalledWith(server("gmail"), userId, undefined);
    }
  });

  it("builds the re-attach config with each turn's child selection for the server's feature", async () => {
    vi.mocked(connectionServerConfig).mockResolvedValue({ ok: false, error: "x" });

    for (const selection of [new Set(["orgs"]), new Set(["licences"])]) {
      manager.attachConnectionServer.mockClear();
      vi.mocked(connectionServerConfig).mockClear();

      await reattachConnectionServers({
        session: sessionWith(["gmail"]),
        conversation: PRIVATE,
        access: { ...access(OWNER), usableChildren: new Map([[FEATURE, selection]]) },
        manager,
      });

      await manager.attachConnectionServer.mock.calls[0][1]();
      expect(connectionServerConfig).toHaveBeenCalledWith(server("gmail"), OWNER, selection);
    }
  });

  it("builds the re-attach config with no child selection when the turn has none for the feature", async () => {
    vi.mocked(connectionServerConfig).mockClear();
    vi.mocked(connectionServerConfig).mockResolvedValue({ ok: false, error: "x" });

    await reattachConnectionServers({
      session: sessionWith(["gmail"]),
      conversation: PRIVATE,
      access: access(OWNER),
      manager,
    });

    await manager.attachConnectionServer.mock.calls[0][1]();
    expect(connectionServerConfig).toHaveBeenCalledWith(server("gmail"), OWNER, undefined);
  });

  it("starts every server's attach without waiting for the previous one", async () => {
    let releaseFirst!: (value: { ok: true; alreadyLive: false }) => void;
    manager.attachConnectionServer.mockReturnValueOnce(
      new Promise((resolve) => {
        releaseFirst = resolve;
      }),
    );

    const done = reattachConnectionServers({
      session: sessionWith(["gmail", "calendar"]),
      conversation: PRIVATE,
      access: access(OWNER),
      manager,
    });

    expect(manager.attachConnectionServer).toHaveBeenCalledTimes(2);
    expect(manager.attachConnectionServer).toHaveBeenNthCalledWith(
      2,
      "calendar",
      expect.any(Function),
      binding(),
    );
    releaseFirst({ ok: true, alreadyLive: false });
    await done;
    expect(manager.recordTopicAttached).toHaveBeenCalledWith("gmail");
    expect(manager.recordTopicAttached).toHaveBeenCalledWith("calendar");
    expect(manager.dropServers).not.toHaveBeenCalled();
  });

  it("logs a failed attach and continues with the next server", async () => {
    const warn = vi.spyOn(logger, "warn");
    manager.attachConnectionServer
      .mockResolvedValueOnce({ ok: false, error: "needs-auth", retryable: false })
      .mockResolvedValueOnce({ ok: true, alreadyLive: false });

    await reattachConnectionServers({
      session: sessionWith(["gmail", "calendar"]),
      conversation: PRIVATE,
      access: access(OWNER),
      manager,
    });

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"gmail"'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("needs-auth"));
    expect(manager.attachConnectionServer).toHaveBeenCalledWith(
      "calendar",
      expect.any(Function),
      binding(),
    );
    expect(manager.recordTopicAttached).toHaveBeenCalledTimes(1);
    expect(manager.recordTopicAttached).toHaveBeenCalledWith("calendar");
    expect(manager.dropServers).toHaveBeenCalledTimes(1);
    expect(manager.dropServers).toHaveBeenCalledWith(["gmail"]);
  });
});

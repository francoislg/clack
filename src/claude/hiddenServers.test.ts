import { beforeEach, describe, expect, it, vi } from "vitest";
import { dropHiddenServers, hiddenPersistedServers, visibleTopics } from "./hiddenServers.js";
import { McpServerManager } from "./mcpServerManager.js";
import type { ConversationChoice } from "./privateConversations.js";
import { logger } from "../logger.js";
import { makeSession } from "../slack/requesterAccess.testHelpers.js";

const SHARED: ConversationChoice = { kind: "shared", fork: false };
const PRIVATE: ConversationChoice = { kind: "private", ownerId: "U_ALICE", fork: false };

describe("visibleTopics", () => {
  it("removes hidden names and keeps the others in order", () => {
    expect(visibleTopics(["a", "secret", "b"], ["secret"])).toEqual(["a", "b"]);
  });

  it("keeps undefined undefined", () => {
    expect(visibleTopics(undefined, ["secret"])).toBeUndefined();
  });
});

describe("hiddenPersistedServers", () => {
  const session = () => ({
    ...makeSession(),
    attachedIntegrations: ["metabase", "secret"],
    privateConversations: [
      { userId: "U_ALICE", attachedServers: ["secret", "gmail"] },
      { userId: "U_BOB", attachedServers: ["drive"] },
    ],
  });

  it("reads only the session's integrations in a shared conversation", () => {
    expect(hiddenPersistedServers(session(), SHARED, ["secret", "gmail", "drive"])).toEqual([
      "secret",
    ]);
  });

  it("adds the owner's private servers in a private conversation, deduped", () => {
    expect(hiddenPersistedServers(session(), PRIVATE, ["secret", "gmail", "drive"])).toEqual([
      "secret",
      "gmail",
    ]);
  });

  it("is empty when nothing persisted is hidden", () => {
    expect(hiddenPersistedServers(session(), PRIVATE, ["other"])).toEqual([]);
  });

  it("is empty for a session with nothing attached", () => {
    expect(hiddenPersistedServers(makeSession(), PRIVATE, ["secret"])).toEqual([]);
  });
});

describe("dropHiddenServers", () => {
  let manager: ReturnType<typeof vi.mockObject<McpServerManager>>;

  beforeEach(() => {
    manager = vi.mockObject(new McpServerManager({}, {}));
  });

  it("does nothing for an empty list", async () => {
    await dropHiddenServers(manager, []);

    expect(manager.dropServersWithin).not.toHaveBeenCalled();
  });

  it("drops the names within 15 seconds", async () => {
    manager.dropServersWithin.mockResolvedValue(undefined);

    await dropHiddenServers(manager, ["secret"]);

    expect(manager.dropServersWithin).toHaveBeenCalledWith(["secret"], 15_000);
  });

  it("logs and throws a message naming no server when the drop rejects", async () => {
    manager.dropServersWithin.mockRejectedValue(new Error("boom"));
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});

    await expect(dropHiddenServers(manager, ["secret"])).rejects.toThrow(
      new Error("Hidden MCP servers were not dropped from the run"),
    );

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("boom"));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("secret"));
  });
});

import { join } from "node:path";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { logger } from "../logger.js";
import { stub } from "../testStubs.js";
import type { PrivateConversation } from "../claude/privateConversations.js";
import type { SessionContext } from "../sessions.js";
import {
  purgePrivateConversations,
  type PurgePrivateConversationsDeps,
} from "./privateTranscripts.js";

const UUID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const CONFIG = "/cfg";

function session(sessionId: string, privateConversations: PrivateConversation[]): SessionContext {
  return stub<SessionContext>({ sessionId, privateConversations });
}

let deps: { [K in keyof PurgePrivateConversationsDeps]: Mock<PurgePrivateConversationsDeps[K]> };

beforeEach(() => {
  deps = {
    listSessionIds: vi.fn<PurgePrivateConversationsDeps["listSessionIds"]>(),
    getSession: vi.fn<PurgePrivateConversationsDeps["getSession"]>(),
    removePrivateConversation: vi.fn<PurgePrivateConversationsDeps["removePrivateConversation"]>(),
    getClaudeConfigDir: vi.fn<PurgePrivateConversationsDeps["getClaudeConfigDir"]>(() => CONFIG),
    readdir: vi.fn<PurgePrivateConversationsDeps["readdir"]>(async () => ["a", "b"]),
    rm: vi.fn<PurgePrivateConversationsDeps["rm"]>(async () => {}),
    deletePrivateDownloads: vi.fn<PurgePrivateConversationsDeps["deletePrivateDownloads"]>(
      async () => 0,
    ),
  };
});

describe("purgePrivateConversations", () => {
  it("removes the user's entry and both transcript paths under every projects folder", async () => {
    const entry = { userId: "U1", sdkSessionId: UUID };
    deps.listSessionIds.mockResolvedValue(["S1"]);
    deps.getSession.mockResolvedValue(session("S1", [entry]));
    deps.removePrivateConversation.mockResolvedValue(entry);

    await expect(purgePrivateConversations("U1", deps)).resolves.toBe(1);

    expect(deps.removePrivateConversation).toHaveBeenCalledWith("S1", "U1");
    expect(deps.readdir).toHaveBeenCalledWith(join(CONFIG, "projects"));
    const opts = { recursive: true, force: true };
    expect(deps.rm.mock.calls).toEqual([
      [join(CONFIG, "projects", "a", `${UUID}.jsonl`), opts],
      [join(CONFIG, "projects", "a", UUID), opts],
      [join(CONFIG, "projects", "b", `${UUID}.jsonl`), opts],
      [join(CONFIG, "projects", "b", UUID), opts],
    ]);
  });

  it("leaves a session holding only another user's entry untouched", async () => {
    deps.listSessionIds.mockResolvedValue(["S1"]);
    deps.getSession.mockResolvedValue(session("S1", [{ userId: "U2", sdkSessionId: UUID }]));

    await expect(purgePrivateConversations("U1", deps)).resolves.toBe(0);

    expect(deps.removePrivateConversation).not.toHaveBeenCalled();
    expect(deps.rm).not.toHaveBeenCalled();
  });

  it("removes an entry whose sdkSessionId is not a UUID without deleting any file", async () => {
    const entry = { userId: "U1", sdkSessionId: "../../etc" };
    deps.listSessionIds.mockResolvedValue(["S1"]);
    deps.getSession.mockResolvedValue(session("S1", [entry]));
    deps.removePrivateConversation.mockResolvedValue(entry);

    await expect(purgePrivateConversations("U1", deps)).resolves.toBe(1);

    expect(deps.removePrivateConversation).toHaveBeenCalledWith("S1", "U1");
    expect(deps.rm).not.toHaveBeenCalled();
  });

  it("keeps going past a session whose read throws", async () => {
    const entry = { userId: "U1" };
    deps.listSessionIds.mockResolvedValue(["S1", "S2"]);
    deps.getSession
      .mockRejectedValueOnce(new Error("disk gone"))
      .mockResolvedValueOnce(session("S2", [entry]));
    deps.removePrivateConversation.mockResolvedValue(entry);

    await expect(purgePrivateConversations("U1", deps)).resolves.toBe(1);

    expect(deps.removePrivateConversation.mock.calls).toEqual([["S2", "U1"]]);
  });

  it("deletes the user's private downloads once", async () => {
    deps.listSessionIds.mockResolvedValue([]);

    await purgePrivateConversations("U1", deps);

    expect(deps.deletePrivateDownloads.mock.calls).toEqual([["U1"]]);
  });

  it("logs a failure to delete the private downloads without throwing", async () => {
    const error = vi.spyOn(logger, "error").mockImplementation(() => false);
    deps.listSessionIds.mockResolvedValue([]);
    deps.deletePrivateDownloads.mockRejectedValue(new Error("disk gone"));

    await expect(purgePrivateConversations("U1", deps)).resolves.toBe(0);

    expect(error).toHaveBeenCalledWith(
      "[connections] Could not delete the private downloads of U1: disk gone",
    );
  });
});

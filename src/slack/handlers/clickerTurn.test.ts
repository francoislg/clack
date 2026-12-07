import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionInfo } from "../activeSessions.js";
import { createSlackClientMock, type MockSlackClient } from "../testSlackClient.js";
import { prepareClickerTurn, type ClickerTurnDeps } from "./clickerTurn.js";
import { requesterGithubUsername } from "./requesterGithub.js";

vi.mock("./requesterGithub.js", () => ({
  requesterGithubUsername: vi.fn(),
}));

const sessionInfo: SessionInfo = {
  channelId: "C001",
  threadTs: "1.1",
  userId: "U_OWNER",
  triggerType: "mentions",
  dmChannel: "D1",
  dmThreadTs: "2.2",
};

describe("prepareClickerTurn", () => {
  let client: MockSlackClient;
  let deps: {
    getUserInfo: ReturnType<typeof vi.fn<ClickerTurnDeps["getUserInfo"]>>;
    getUserRecord: ReturnType<typeof vi.fn<ClickerTurnDeps["getUserRecord"]>>;
    getHandlerClaudeOptions: ReturnType<typeof vi.fn<ClickerTurnDeps["getHandlerClaudeOptions"]>>;
  };

  beforeEach(() => {
    client = createSlackClientMock();
    deps = {
      getUserInfo: vi.fn<ClickerTurnDeps["getUserInfo"]>(),
      getUserRecord: vi.fn<ClickerTurnDeps["getUserRecord"]>(),
      getHandlerClaudeOptions: vi.fn<ClickerTurnDeps["getHandlerClaudeOptions"]>(),
    };
    deps.getHandlerClaudeOptions.mockResolvedValue({ role: "member" });
    deps.getUserInfo.mockResolvedValue({
      userId: "U_CLICKER",
      username: "clicker",
      displayName: "Clicker Person",
    });
    vi.mocked(requesterGithubUsername).mockResolvedValue("clicker-gh");
  });

  it("acts as the clicker while keeping the session's delivery coordinates", async () => {
    const original = { ...sessionInfo };

    const turn = await prepareClickerTurn(client, sessionInfo, "U_CLICKER", deps);

    expect(turn.sessionInfo).toEqual({ ...original, userId: "U_CLICKER" });
    expect(sessionInfo).toEqual(original);
  });

  it("builds the clicker's Claude options and requester identity", async () => {
    const turn = await prepareClickerTurn(client, sessionInfo, "U_CLICKER", deps);

    expect(deps.getHandlerClaudeOptions).toHaveBeenCalledWith({
      ...sessionInfo,
      userId: "U_CLICKER",
    });
    expect(deps.getUserInfo).toHaveBeenCalledWith(client, "U_CLICKER");
    expect(requesterGithubUsername).toHaveBeenCalledWith(deps.getUserRecord, "U_CLICKER");
    expect(turn.claudeOptions).toEqual({
      role: "member",
      requester: {
        userId: "U_CLICKER",
        username: "clicker",
        displayName: "Clicker Person",
        githubUsername: "clicker-gh",
      },
    });
  });

  it("leaves username and displayName undefined when the user is unknown", async () => {
    deps.getUserInfo.mockResolvedValue(undefined);

    const turn = await prepareClickerTurn(client, sessionInfo, "U_CLICKER", deps);

    expect(turn.claudeOptions.requester).toEqual({
      userId: "U_CLICKER",
      username: undefined,
      displayName: undefined,
      githubUsername: "clicker-gh",
    });
  });
});

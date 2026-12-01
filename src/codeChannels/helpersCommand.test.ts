import type { RespondFn } from "@slack/bolt";
import { type Mock, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Config, RepositoryConfig } from "../config.js";
import { t } from "../i18n/t.js";
import { createSlackClientMock, type MockSlackClient } from "../slack/testSlackClient.js";
import { stub } from "../testStubs.js";
import {
  handleHelpersCommand,
  type HelpersCommandDeps,
  parseHelperTarget,
} from "./helpersCommand.js";
import type { CodeChannelEntry } from "./registry.js";

const repo: RepositoryConfig = {
  name: "app",
  url: "https://example.com/app.git",
  description: "The app",
};

function entry(overrides: Partial<CodeChannelEntry> = {}): CodeChannelEntry {
  return {
    repo: "app",
    branch: "feature",
    channelId: "C_A",
    frontSessionId: "session-1",
    kickoffTs: "1.000",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("parseHelperTarget", () => {
  it("accepts a labelled mention, a bare mention and a bare id", () => {
    expect(parseHelperTarget("<@U123ABC|maya>")).toBe("U123ABC");
    expect(parseHelperTarget("<@W123ABC>")).toBe("W123ABC");
    expect(parseHelperTarget("U123ABC")).toBe("U123ABC");
  });

  it("rejects a plain name, a channel reference and empty text", () => {
    expect(parseHelperTarget("@maya")).toBeNull();
    expect(parseHelperTarget("<#C123>")).toBeNull();
    expect(parseHelperTarget("")).toBeNull();
  });
});

describe("handleHelpersCommand", () => {
  const NOW = new Date("2026-03-04T05:06:07.000Z");
  let deps: { [K in keyof HelpersCommandDeps]: Mock<HelpersCommandDeps[K]> };
  let client: MockSlackClient;
  let respond: Mock<RespondFn>;
  let config: Config;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    config = stub<Config>({});
    deps = {
      getRole: vi.fn<HelpersCommandDeps["getRole"]>(),
      getConfig: vi.fn<HelpersCommandDeps["getConfig"]>().mockReturnValue(config),
      findRepoByName: vi.fn<HelpersCommandDeps["findRepoByName"]>().mockReturnValue(repo),
      canReadRepo: vi.fn<HelpersCommandDeps["canReadRepo"]>().mockReturnValue(true),
      canWriteRepo: vi.fn<HelpersCommandDeps["canWriteRepo"]>().mockReturnValue(true),
      resolveCodeChannelAccess: vi
        .fn<HelpersCommandDeps["resolveCodeChannelAccess"]>()
        .mockResolvedValue("dev"),
      addCodeChannelHelper: vi.fn<HelpersCommandDeps["addCodeChannelHelper"]>(),
      removeCodeChannelHelper: vi.fn<HelpersCommandDeps["removeCodeChannelHelper"]>(),
    };
    deps.getRole.mockImplementation(async (id) => (id === "U_DEV" ? "dev" : "member"));
    client = createSlackClientMock();
    respond = vi.fn<RespondFn>();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const run = (text: string, userId = "U_DEV", e: CodeChannelEntry = entry()) =>
    handleHelpersCommand({ client, entry: e, userId, text, respond }, deps);

  const ephemeral = (text: string) => ({ response_type: "ephemeral", text });

  it("lists every helper", async () => {
    const e = entry({
      helpers: [
        { userId: "U_H1", grantedBy: "U_DEV", grantedAt: "2026-01-02" },
        { userId: "U_H2", grantedBy: "U_DEV2", grantedAt: "2026-01-03" },
      ],
    });
    await run("  ", "U_MEMBER", e);
    const list = [
      t("codeChannels.helpers_list_line", { user: "U_H1", by: "U_DEV" }),
      t("codeChannels.helpers_list_line", { user: "U_H2", by: "U_DEV2" }),
    ].join("\n");
    expect(respond).toHaveBeenCalledWith(ephemeral(t("codeChannels.helpers_list", { list })));
  });

  it("says when the channel has no helpers", async () => {
    await run("");
    expect(respond).toHaveBeenCalledWith(ephemeral(t("codeChannels.helpers_none")));
  });

  it("lets a dev add a member as a helper", async () => {
    deps.addCodeChannelHelper.mockResolvedValue(true);
    await run("add <@UNEW1|newbie>");
    expect(deps.addCodeChannelHelper).toHaveBeenCalledWith("C_A", {
      userId: "UNEW1",
      grantedBy: "U_DEV",
      grantedAt: NOW.toISOString(),
    });
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: "C_A",
      text: t("codeChannels.helpers_added", { dev: "U_DEV", user: "UNEW1" }),
    });
  });

  it.each([
    ["member", "none"],
    ["helper", "helper"],
  ] as const)("refuses add to a %s", async (_who, access) => {
    deps.resolveCodeChannelAccess.mockResolvedValue(access);
    await run("add UNEW1", "U_OTHER");
    expect(respond).toHaveBeenCalledWith(ephemeral(t("codeChannels.dev_only")));
    expect(deps.addCodeChannelHelper).not.toHaveBeenCalled();
  });

  it.each(["add", "remove"])("refuses %s to a dev without write access", async (verb) => {
    deps.resolveCodeChannelAccess.mockResolvedValue("none");
    await run(`${verb} UNEW1`);
    expect(deps.resolveCodeChannelAccess).toHaveBeenCalledWith(
      { userId: "U_DEV", role: "dev" },
      entry(),
    );
    expect(respond).toHaveBeenCalledWith(ephemeral(t("codeChannels.dev_only")));
    expect(deps.addCodeChannelHelper).not.toHaveBeenCalled();
    expect(deps.removeCodeChannelHelper).not.toHaveBeenCalled();
  });

  it("refuses to add a developer with write access", async () => {
    deps.getRole.mockResolvedValue("dev");
    await run("add UDEV2");
    expect(deps.canWriteRepo).toHaveBeenCalledWith("dev", repo);
    expect(respond).toHaveBeenCalledWith(
      ephemeral(t("codeChannels.helpers_is_dev", { user: "UDEV2" })),
    );
    expect(deps.addCodeChannelHelper).not.toHaveBeenCalled();
  });

  it("adds a developer below the write threshold as a helper", async () => {
    deps.getRole.mockResolvedValue("dev");
    deps.canWriteRepo.mockReturnValue(false);
    deps.addCodeChannelHelper.mockResolvedValue(true);
    await run("add UDEV2");
    expect(deps.addCodeChannelHelper).toHaveBeenCalledWith("C_A", {
      userId: "UDEV2",
      grantedBy: "U_DEV",
      grantedAt: NOW.toISOString(),
    });
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: "C_A",
      text: t("codeChannels.helpers_added", { dev: "U_DEV", user: "UDEV2" }),
    });
  });

  it("refuses to add someone who can't read the repository", async () => {
    deps.canReadRepo.mockReturnValue(false);
    await run("add UNEW1");
    expect(deps.canReadRepo).toHaveBeenCalledWith("member", repo);
    expect(respond).toHaveBeenCalledWith(
      ephemeral(t("codeChannels.helpers_no_read", { user: "UNEW1" })),
    );
    expect(deps.addCodeChannelHelper).not.toHaveBeenCalled();
  });

  it("says when the user is already a helper", async () => {
    deps.addCodeChannelHelper.mockResolvedValue(false);
    await run("add UNEW1");
    expect(respond).toHaveBeenCalledWith(
      ephemeral(t("codeChannels.helpers_already", { user: "UNEW1" })),
    );
    expect(client.chat.postMessage).not.toHaveBeenCalled();
  });

  it("lets a dev remove a helper", async () => {
    deps.removeCodeChannelHelper.mockResolvedValue(true);
    await run("REMOVE <@UNEW1>");
    expect(deps.removeCodeChannelHelper).toHaveBeenCalledWith("C_A", "UNEW1");
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: "C_A",
      text: t("codeChannels.helpers_removed", { dev: "U_DEV", user: "UNEW1" }),
    });
  });

  it("says when the user to remove is not a helper", async () => {
    deps.removeCodeChannelHelper.mockResolvedValue(false);
    await run("remove UNEW1");
    expect(respond).toHaveBeenCalledWith(
      ephemeral(t("codeChannels.helpers_not_helper", { user: "UNEW1" })),
    );
    expect(client.chat.postMessage).not.toHaveBeenCalled();
  });

  it.each(["add", "add hello", "promote UNEW1"])("answers usage for %j", async (text) => {
    await run(text);
    expect(respond).toHaveBeenCalledWith(ephemeral(t("codeChannels.helpers_usage")));
    expect(deps.addCodeChannelHelper).not.toHaveBeenCalled();
    expect(deps.removeCodeChannelHelper).not.toHaveBeenCalled();
  });
});

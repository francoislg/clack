import { beforeEach, describe, expect, it, vi } from "vitest";
import { getActiveChange, type ActiveChangeState } from "../changes/activeState.js";
import { t } from "../i18n/t.js";
import { logger } from "../logger.js";
import { getRole } from "../roles.js";
import { createSlackClientMock, type MockSlackClient } from "../slack/testSlackClient.js";
import {
  createSlackAppMock,
  createSlashCommandArgs,
  type MockSlackApp,
} from "../slack/testBoltApp.js";
import { stub } from "../testStubs.js";
import { forwardContextAction } from "./actionListener.js";
import {
  CODE_CHANNEL_COMMANDS,
  registerCodeChannelCommandListener,
  registerCodeChannelCommands,
} from "./commands.js";
import { stageAndPostPrConfirm } from "./confirm.js";
import { progressText } from "./progressText.js";
import { findCodeChannelByChannel, isCodeChannel, type CodeChannelEntry } from "./registry.js";
import { setCodeChannelCommands } from "./slackApi.js";
import { recentCodeChannelMilestones } from "./stepBuffers.js";

vi.mock("../changes/activeState.js", () => ({ getActiveChange: vi.fn() }));
vi.mock("../roles.js", () => ({ getRole: vi.fn() }));
vi.mock("./actionListener.js", () => ({ forwardContextAction: vi.fn() }));
vi.mock("./confirm.js", () => ({ stageAndPostPrConfirm: vi.fn() }));
vi.mock("./progressText.js", () => ({ progressText: vi.fn() }));
vi.mock("./registry.js", () => ({ findCodeChannelByChannel: vi.fn(), isCodeChannel: vi.fn() }));
vi.mock("./slackApi.js", () => ({ setCodeChannelCommands: vi.fn() }));
vi.mock("./stepBuffers.js", () => ({ recentCodeChannelMilestones: vi.fn() }));

const ENTRY: CodeChannelEntry = {
  repo: "my-repo",
  branch: "clack/fix/x",
  channelId: "C_CODE",
  frontSessionId: "sess-front",
  kickoffTs: "100.0",
  createdAt: "2026-01-01T00:00:00.000Z",
};

describe("registerCodeChannelCommands", () => {
  let client: MockSlackClient;
  beforeEach(() => {
    vi.clearAllMocks();
    client = createSlackClientMock();
  });

  it("registers the five commands with their descriptions", async () => {
    vi.mocked(setCodeChannelCommands).mockResolvedValue({ ok: true });
    await registerCodeChannelCommands(client, "C_CODE");
    expect(setCodeChannelCommands).toHaveBeenCalledWith(client, "C_CODE", [
      { name: "progress", description: t("codeChannels.cmd_progress_desc") },
      { name: "rebase", description: t("codeChannels.cmd_rebase_desc") },
      { name: "reviews", description: t("codeChannels.cmd_reviews_desc") },
      { name: "merge", description: t("codeChannels.cmd_merge_desc") },
      { name: "close-pr", description: t("codeChannels.cmd_close_desc") },
    ]);
    expect(CODE_CHANNEL_COMMANDS.map((c) => c.name)).toEqual([
      "progress",
      "rebase",
      "reviews",
      "merge",
      "close-pr",
    ]);
  });

  it("only logs a failure", async () => {
    vi.mocked(setCodeChannelCommands).mockResolvedValue({
      ok: false,
      error: "colliding_with_builtin",
    });
    const warn = vi.spyOn(logger, "warn");
    await expect(registerCodeChannelCommands(client, "C_CODE")).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("colliding_with_builtin"));
  });
});

describe("registerCodeChannelCommandListener", () => {
  let app: MockSlackApp;
  let client: MockSlackClient;

  async function invoke(command: string, userId = "U_DEV", channelId = "C_CODE") {
    const [pattern, listener] = app.command.mock.calls[0] ?? [];
    const args = createSlashCommandArgs({ command, userId, channelId, client });
    expect(pattern).toBeInstanceOf(RegExp);
    expect(typeof listener).toBe("function");
    if (typeof listener !== "function") throw new Error("no listener");
    await listener(args);
    return args;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    app = createSlackAppMock();
    client = createSlackClientMock();
    vi.mocked(isCodeChannel).mockReturnValue(true);
    vi.mocked(findCodeChannelByChannel).mockResolvedValue(ENTRY);
    vi.mocked(getRole).mockResolvedValue("dev");
    vi.mocked(forwardContextAction).mockResolvedValue(true);
    vi.mocked(stageAndPostPrConfirm).mockResolvedValue();
    vi.mocked(progressText).mockReturnValue("PROGRESS");
    vi.mocked(recentCodeChannelMilestones).mockReturnValue(["Tests pass"]);
    registerCodeChannelCommandListener(app);
  });

  it("matches the five commands by name", () => {
    const [pattern] = app.command.mock.calls[0] ?? [];
    if (!(pattern instanceof RegExp)) throw new Error("no pattern");
    for (const name of ["progress", "rebase", "reviews", "merge", "close-pr"]) {
      expect(pattern.test(`/${name}`)).toBe(true);
    }
    expect(pattern.test("/remind")).toBe(false);
    expect(pattern.test("/close")).toBe(false);
  });

  it("acks and logs the command without its token or response url", async () => {
    const info = vi.spyOn(logger, "info");
    const args = await invoke("/progress");
    expect(args.ack).toHaveBeenCalledTimes(1);
    const logged = info.mock.calls.map(([line]) => String(line)).join("\n");
    expect(logged).toContain("/progress from U_DEV in C_CODE");
    expect(logged).not.toContain(args.body.token);
    expect(logged).not.toContain(args.body.response_url);
  });

  it("replies to /progress ephemerally with the progress text, for any role", async () => {
    const active = stub<ActiveChangeState>({ status: "executing" });
    vi.mocked(getActiveChange).mockReturnValue(active);
    vi.mocked(getRole).mockResolvedValue("member");

    const args = await invoke("/progress", "U_MEMBER");

    expect(getActiveChange).toHaveBeenCalledWith("sess-front");
    expect(recentCodeChannelMilestones).toHaveBeenCalledWith("C_CODE");
    expect(progressText).toHaveBeenCalledWith({
      entry: ENTRY,
      active,
      milestones: ["Tests pass"],
    });
    expect(args.respond).toHaveBeenCalledWith({ response_type: "ephemeral", text: "PROGRESS" });
  });

  it.each(["rebase", "reviews"])("forwards /%s like the context-bar action", async (name) => {
    await invoke(`/${name}`);
    expect(getRole).toHaveBeenCalledWith("U_DEV");
    expect(forwardContextAction).toHaveBeenCalledWith(client, ENTRY, name, "U_DEV");
    expect(stageAndPostPrConfirm).not.toHaveBeenCalled();
  });

  it.each([
    ["/merge", "merge" as const],
    ["/close-pr", "close" as const],
  ])("stages %s and posts its confirm button", async (command, action) => {
    await invoke(command);
    expect(stageAndPostPrConfirm).toHaveBeenCalledWith(client, { entry: ENTRY, action });
    expect(forwardContextAction).not.toHaveBeenCalled();
  });

  it.each(["/rebase", "/reviews", "/merge", "/close-pr"])(
    "refuses %s to a member",
    async (command) => {
      vi.mocked(getRole).mockResolvedValue("member");
      const args = await invoke(command, "U_MEMBER");
      expect(args.respond).toHaveBeenCalledWith({
        response_type: "ephemeral",
        text: t("codeChannels.dev_only"),
      });
      expect(forwardContextAction).not.toHaveBeenCalled();
      expect(stageAndPostPrConfirm).not.toHaveBeenCalled();
    },
  );

  it("ignores a channel that is not a code channel", async () => {
    vi.mocked(isCodeChannel).mockReturnValue(false);
    const args = await invoke("/merge", "U_DEV", "C_OTHER");
    expect(isCodeChannel).toHaveBeenCalledWith("C_OTHER");
    expect(args.ack).toHaveBeenCalledTimes(1);
    expect(findCodeChannelByChannel).not.toHaveBeenCalled();
    expect(args.respond).not.toHaveBeenCalled();
    expect(stageAndPostPrConfirm).not.toHaveBeenCalled();
  });

  it.each(["/progress", "/rebase", "/merge"])(
    "ignores %s in an archived code channel",
    async (command) => {
      vi.mocked(findCodeChannelByChannel).mockResolvedValue({
        ...ENTRY,
        archivedAt: "2026-01-02T00:00:00.000Z",
      });
      const args = await invoke(command);
      expect(findCodeChannelByChannel).toHaveBeenCalledWith("C_CODE");
      expect(args.respond).not.toHaveBeenCalled();
      expect(stageAndPostPrConfirm).not.toHaveBeenCalled();
      expect(forwardContextAction).not.toHaveBeenCalled();
    },
  );

  it("does not throw when a command fails", async () => {
    vi.mocked(stageAndPostPrConfirm).mockRejectedValue(new Error("disk full"));
    const error = vi.spyOn(logger, "error");
    await invoke("/merge");
    expect(error).toHaveBeenCalledWith(expect.stringContaining("disk full"));
  });
});

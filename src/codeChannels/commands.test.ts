import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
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
import { resolveCodeChannelAccess } from "./access.js";
import { resolveChannelChange } from "./channelChange.js";
import { forwardContextAction } from "./contextActions.js";
import {
  CODE_CHANNEL_COMMANDS,
  registerCodeChannelCommandListener,
  registerCodeChannelCommands,
  reregisterOpenCodeChannelCommands,
} from "./commands.js";
import { postDoneConfirm, stageAndPostPrConfirm } from "./confirm.js";
import { handleHelpersCommand } from "./helpersCommand.js";
import { codeChannelPorts, type CodeChannelPorts } from "./ports.js";
import { progressText } from "./progressText.js";
import type { RecordRequestOutcome } from "./record.js";
import { releaseWorkSession, type ReleaseOutcome } from "./release.js";
import { isRecording, recordingSessionId } from "./recordingState.js";
import {
  findCodeChannelByChannel,
  isCodeChannel,
  updateCodeChannel,
  type CodeChannelEntry,
} from "./registry.js";
import { setCodeChannelCommands } from "./slackApi.js";
import { recentCodeChannelMilestones, recentCodeChannelSteps } from "./stepBuffers.js";

vi.mock("../changes/activeState.js", () => ({ getActiveChange: vi.fn() }));
vi.mock("../roles.js", () => ({ getRole: vi.fn() }));
vi.mock("./access.js", () => ({ resolveCodeChannelAccess: vi.fn() }));
vi.mock("./channelChange.js", () => ({ resolveChannelChange: vi.fn() }));
vi.mock("./release.js", () => ({ releaseWorkSession: vi.fn() }));
vi.mock("./contextActions.js", () => ({ forwardContextAction: vi.fn() }));
vi.mock("./confirm.js", () => ({ stageAndPostPrConfirm: vi.fn(), postDoneConfirm: vi.fn() }));
vi.mock("./helpersCommand.js", () => ({ handleHelpersCommand: vi.fn() }));
vi.mock("./ports.js", () => ({ codeChannelPorts: vi.fn() }));
vi.mock("./progressText.js", () => ({ progressText: vi.fn() }));
vi.mock("./recordingState.js", () => ({ isRecording: vi.fn(), recordingSessionId: vi.fn() }));
vi.mock("./registry.js", () => ({
  findCodeChannelByChannel: vi.fn(),
  isCodeChannel: vi.fn(),
  listOpenCodeChannels: vi.fn(),
  updateCodeChannel: vi.fn(),
}));
vi.mock("./slackApi.js", () => ({ setCodeChannelCommands: vi.fn() }));
vi.mock("./stepBuffers.js", () => ({
  recentCodeChannelMilestones: vi.fn(),
  recentCodeChannelSteps: vi.fn(),
}));

const ENTRY: CodeChannelEntry = {
  repo: "my-repo",
  branch: "clack/fix/x",
  channelId: "C_CODE",
  frontSessionId: "sess-front",
  kickoffTs: "100.0",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const PR_URL = "https://github.com/o/my-repo/pull/1";
const PR_ENTRY: CodeChannelEntry = { ...ENTRY, prUrl: PR_URL };

describe("registerCodeChannelCommands", () => {
  let client: MockSlackClient;
  beforeEach(() => {
    vi.clearAllMocks();
    client = createSlackClientMock();
  });

  it("registers the eleven commands with their descriptions", async () => {
    vi.mocked(setCodeChannelCommands).mockResolvedValue({ ok: true });
    await registerCodeChannelCommands(client, "C_CODE");
    expect(setCodeChannelCommands).toHaveBeenCalledWith(client, "C_CODE", [
      { name: "progress", description: t("codeChannels.cmd_progress_desc") },
      { name: "start", description: t("codeChannels.cmd_start_desc") },
      { name: "rebase", description: t("codeChannels.cmd_rebase_desc") },
      { name: "reviews", description: t("codeChannels.cmd_reviews_desc") },
      { name: "test", description: t("codeChannels.cmd_record_desc") },
      { name: "untest", description: t("codeChannels.cmd_untest_desc") },
      { name: "merge", description: t("codeChannels.cmd_merge_desc") },
      { name: "close-pr", description: t("codeChannels.cmd_close_desc") },
      { name: "done", description: t("codeChannels.cmd_done_desc") },
      { name: "release", description: t("codeChannels.cmd_release_desc") },
      {
        name: "helpers",
        description: t("codeChannels.cmd_helpers_desc"),
        argument_hint: t("codeChannels.helpers_hint"),
        should_escape: true,
      },
    ]);
    expect(CODE_CHANNEL_COMMANDS.map((c) => c.name)).toEqual([
      "progress",
      "start",
      "rebase",
      "reviews",
      "test",
      "untest",
      "merge",
      "close-pr",
      "done",
      "release",
      "helpers",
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

describe("reregisterOpenCodeChannelCommands", () => {
  const KNOWN: CodeChannelEntry = { ...ENTRY, isPrivate: false };
  let client: MockSlackClient;
  let deps: {
    listOpenCodeChannels: Mock<() => Promise<CodeChannelEntry[]>>;
    registerCodeChannelCommands: Mock<typeof registerCodeChannelCommands>;
    updateCodeChannel: Mock<typeof updateCodeChannel>;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    client = createSlackClientMock();
    deps = {
      listOpenCodeChannels: vi.fn<() => Promise<CodeChannelEntry[]>>(),
      registerCodeChannelCommands: vi.fn<typeof registerCodeChannelCommands>(),
      updateCodeChannel: vi.fn<typeof updateCodeChannel>(),
    };
  });

  it("registers the commands of each open channel in turn", async () => {
    deps.listOpenCodeChannels.mockResolvedValue([KNOWN, { ...KNOWN, channelId: "C_TWO" }]);
    deps.registerCodeChannelCommands.mockResolvedValue();

    await reregisterOpenCodeChannelCommands(client, deps);

    expect(deps.registerCodeChannelCommands.mock.calls).toEqual([
      [client, "C_CODE"],
      [client, "C_TWO"],
    ]);
  });

  it("logs a channel's failure and goes on with the next", async () => {
    deps.listOpenCodeChannels.mockResolvedValue([KNOWN, { ...KNOWN, channelId: "C_TWO" }]);
    deps.registerCodeChannelCommands
      .mockRejectedValueOnce(new Error("rate_limited"))
      .mockResolvedValueOnce();
    const warn = vi.spyOn(logger, "warn");

    await expect(reregisterOpenCodeChannelCommands(client, deps)).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("C_CODE: rate_limited"));
    expect(deps.registerCodeChannelCommands).toHaveBeenCalledWith(client, "C_TWO");
  });

  it("logs a listing failure and resolves", async () => {
    deps.listOpenCodeChannels.mockRejectedValue(new Error("disk gone"));
    const warn = vi.spyOn(logger, "warn");

    await expect(reregisterOpenCodeChannelCommands(client, deps)).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("disk gone"));
    expect(deps.registerCodeChannelCommands).not.toHaveBeenCalled();
  });

  it("records the privacy Slack reports for a channel that has none", async () => {
    deps.listOpenCodeChannels.mockResolvedValue([ENTRY, { ...ENTRY, channelId: "C_TWO" }]);
    deps.registerCodeChannelCommands.mockResolvedValue();
    deps.updateCodeChannel.mockResolvedValue();
    client.conversations.info
      .mockResolvedValueOnce({ ok: true, channel: { id: "C_CODE", is_private: true } })
      .mockResolvedValueOnce({ ok: true, channel: { id: "C_TWO", is_private: false } });

    await reregisterOpenCodeChannelCommands(client, deps);

    expect(client.conversations.info.mock.calls).toEqual([
      [{ channel: "C_CODE" }],
      [{ channel: "C_TWO" }],
    ]);
    expect(deps.updateCodeChannel.mock.calls).toEqual([
      ["C_CODE", { isPrivate: true }],
      ["C_TWO", { isPrivate: false }],
    ]);
  });

  it("leaves a channel whose privacy is recorded alone", async () => {
    deps.listOpenCodeChannels.mockResolvedValue([{ ...ENTRY, isPrivate: true }]);
    deps.registerCodeChannelCommands.mockResolvedValue();

    await reregisterOpenCodeChannelCommands(client, deps);

    expect(client.conversations.info).not.toHaveBeenCalled();
    expect(deps.updateCodeChannel).not.toHaveBeenCalled();
  });

  it("records nothing when Slack returns no channel", async () => {
    deps.listOpenCodeChannels.mockResolvedValue([ENTRY]);
    deps.registerCodeChannelCommands.mockResolvedValue();
    client.conversations.info.mockResolvedValue({ ok: true });

    await reregisterOpenCodeChannelCommands(client, deps);

    expect(deps.updateCodeChannel).not.toHaveBeenCalled();
  });

  it("logs a privacy lookup failure and goes on with the next channel", async () => {
    deps.listOpenCodeChannels.mockResolvedValue([ENTRY, { ...ENTRY, channelId: "C_TWO" }]);
    deps.registerCodeChannelCommands.mockResolvedValue();
    deps.updateCodeChannel.mockResolvedValue();
    client.conversations.info
      .mockRejectedValueOnce(new Error("channel_not_found"))
      .mockResolvedValueOnce({ ok: true, channel: { id: "C_TWO", is_private: true } });
    const warn = vi.spyOn(logger, "warn");

    await expect(reregisterOpenCodeChannelCommands(client, deps)).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("C_CODE: channel_not_found"));
    expect(deps.registerCodeChannelCommands).toHaveBeenCalledWith(client, "C_TWO");
    expect(deps.updateCodeChannel.mock.calls).toEqual([["C_TWO", { isPrivate: true }]]);
  });
});

describe("registerCodeChannelCommandListener", () => {
  let app: MockSlackApp;
  let client: MockSlackClient;
  let requestRecording: Mock<CodeChannelPorts["requestRecording"]>;
  let forwardToCodeChannelWorker: Mock<CodeChannelPorts["forwardToCodeChannelWorker"]>;
  let cancelAutoTest: Mock<CodeChannelPorts["cancelAutoTest"]>;

  async function invoke(command: string, userId = "U_DEV", channelId = "C_CODE", text?: string) {
    const [pattern, listener] = app.command.mock.calls[0] ?? [];
    const args = createSlashCommandArgs({ command, userId, channelId, client, text });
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
    vi.mocked(resolveCodeChannelAccess).mockResolvedValue("dev");
    vi.mocked(forwardContextAction).mockResolvedValue(true);
    vi.mocked(stageAndPostPrConfirm).mockResolvedValue();
    vi.mocked(postDoneConfirm).mockResolvedValue();
    vi.mocked(progressText).mockReturnValue("PROGRESS");
    vi.mocked(recentCodeChannelMilestones).mockReturnValue(["Tests pass"]);
    vi.mocked(isRecording).mockReturnValue(false);
    requestRecording = vi.fn<CodeChannelPorts["requestRecording"]>();
    forwardToCodeChannelWorker = vi.fn<CodeChannelPorts["forwardToCodeChannelWorker"]>();
    cancelAutoTest = vi.fn<CodeChannelPorts["cancelAutoTest"]>();
    vi.mocked(codeChannelPorts).mockReturnValue(
      stub<CodeChannelPorts>({ requestRecording, forwardToCodeChannelWorker, cancelAutoTest }),
    );
    vi.mocked(resolveChannelChange).mockResolvedValue(null);
    registerCodeChannelCommandListener(app);
  });

  it("matches the eleven commands by name", () => {
    const [pattern] = app.command.mock.calls[0] ?? [];
    if (!(pattern instanceof RegExp)) throw new Error("no pattern");
    for (const name of [
      "progress",
      "start",
      "rebase",
      "reviews",
      "test",
      "untest",
      "merge",
      "close-pr",
      "done",
      "release",
      "helpers",
    ]) {
      expect(pattern.test(`/${name}`)).toBe(true);
    }
    expect(pattern.test("/record")).toBe(true);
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

  it("reports a running recording on /progress instead of the front worker", async () => {
    const front = stub<ActiveChangeState>({ status: "pr_created" });
    const startedAt = new Date("2026-01-01T00:00:00.000Z");
    const recording = stub<ActiveChangeState>({
      status: "executing",
      description: "the login flow",
      startedAt,
    });
    vi.mocked(isRecording).mockReturnValue(true);
    vi.mocked(recordingSessionId).mockReturnValue("sess-front:record");
    vi.mocked(getActiveChange).mockImplementation((id) =>
      id === "sess-front:record" ? recording : front,
    );
    vi.mocked(recentCodeChannelSteps).mockReturnValue(["Opening the page"]);

    const args = await invoke("/progress");

    expect(isRecording).toHaveBeenCalledWith("C_CODE");
    expect(recordingSessionId).toHaveBeenCalledWith("sess-front");
    expect(getActiveChange).toHaveBeenCalledWith("sess-front:record");
    expect(recentCodeChannelSteps).toHaveBeenCalledWith("C_CODE");
    expect(progressText).toHaveBeenCalledWith({
      entry: ENTRY,
      active: front,
      milestones: ["Tests pass"],
      recording: { focus: "the login flow", startedAt, steps: ["Opening the page"] },
    });
    expect(args.respond).toHaveBeenCalledWith({ response_type: "ephemeral", text: "PROGRESS" });
  });

  it("reports a starting recording on /progress before its run is tracked", async () => {
    const front = stub<ActiveChangeState>({ status: "pr_created" });
    vi.mocked(isRecording).mockReturnValue(true);
    vi.mocked(recordingSessionId).mockReturnValue("sess-front:record");
    vi.mocked(getActiveChange).mockImplementation((id) =>
      id === "sess-front:record" ? undefined : front,
    );

    await invoke("/progress");

    expect(progressText).toHaveBeenCalledWith({
      entry: ENTRY,
      active: front,
      milestones: ["Tests pass"],
      recording: "starting",
    });
    expect(recentCodeChannelSteps).not.toHaveBeenCalled();
  });

  it.each(["rebase", "reviews"])("forwards /%s like the context-bar action", async (name) => {
    await invoke(`/${name}`);
    expect(getRole).toHaveBeenCalledWith("U_DEV");
    expect(forwardContextAction).toHaveBeenCalledWith(client, ENTRY, name, "U_DEV");
    expect(stageAndPostPrConfirm).not.toHaveBeenCalled();
  });

  it.each(["start", "rebase", "reviews", "merge", "close-pr", "done", "release"])(
    "refuses /%s while a recording runs",
    async (name) => {
      vi.mocked(isRecording).mockReturnValue(true);
      const args = await invoke(`/${name}`);
      expect(isRecording).toHaveBeenCalledWith("C_CODE");
      expect(args.respond).toHaveBeenCalledWith({
        response_type: "ephemeral",
        text: t("codeChannels.recording_running"),
      });
      expect(forwardContextAction).not.toHaveBeenCalled();
      expect(stageAndPostPrConfirm).not.toHaveBeenCalled();
      expect(postDoneConfirm).not.toHaveBeenCalled();
      expect(forwardToCodeChannelWorker).not.toHaveBeenCalled();
      expect(releaseWorkSession).not.toHaveBeenCalled();
    },
  );

  it("posts the done confirm button on /done", async () => {
    await invoke("/done");
    expect(postDoneConfirm).toHaveBeenCalledWith(client, ENTRY);
    expect(stageAndPostPrConfirm).not.toHaveBeenCalled();
  });

  it("passes /helpers to its handler without checking access itself", async () => {
    vi.mocked(handleHelpersCommand).mockResolvedValue();
    const args = await invoke("/helpers", "U_DEV", "C_CODE", "add <@U2|maya>");
    expect(handleHelpersCommand).toHaveBeenCalledWith({
      client,
      entry: ENTRY,
      userId: "U_DEV",
      text: "add <@U2|maya>",
      respond: args.respond,
    });
    expect(resolveCodeChannelAccess).not.toHaveBeenCalled();
  });

  it("requests a recording with the command's trimmed text", async () => {
    requestRecording.mockResolvedValue("started");
    const args = await invoke("/test", "U_DEV", "C_CODE", "  the login page  ");
    expect(requestRecording).toHaveBeenCalledWith(client, ENTRY, "U_DEV", "the login page");
    expect(args.respond).not.toHaveBeenCalled();
  });

  it("requests a recording with no text when the command has none", async () => {
    requestRecording.mockResolvedValue("queued");
    const args = await invoke("/test", "U_DEV", "C_CODE", "   ");
    expect(requestRecording).toHaveBeenCalledWith(client, ENTRY, "U_DEV", undefined);
    expect(args.respond).not.toHaveBeenCalled();
  });

  it("requests a recording on /record too", async () => {
    requestRecording.mockResolvedValue("started");
    const args = await invoke("/record", "U_DEV", "C_CODE", "the login page");
    expect(requestRecording).toHaveBeenCalledWith(client, ENTRY, "U_DEV", "the login page");
    expect(args.respond).not.toHaveBeenCalled();
  });

  it.each([
    ["recording", "codeChannels.recording_running"],
    ["tester_disabled", "codeChannels.record_disabled"],
    ["no_pr", "codeChannels.record_no_pr"],
    ["refused_role", "codeChannels.dev_only"],
  ] as const satisfies ReadonlyArray<readonly [RecordRequestOutcome, string]>)(
    "answers a %s recording outcome ephemerally",
    async (outcome, key) => {
      requestRecording.mockResolvedValue(outcome);
      const args = await invoke("/test");
      expect(args.respond).toHaveBeenCalledWith({ response_type: "ephemeral", text: t(key) });
    },
  );

  it("answers an already_set /test without text with the plain notice", async () => {
    requestRecording.mockResolvedValue("already_set");
    const args = await invoke("/test");
    expect(args.respond).toHaveBeenCalledWith({
      response_type: "ephemeral",
      text: t("codeChannels.record_already_set"),
    });
  });

  it("answers an already_set /test with text with the new focus", async () => {
    requestRecording.mockResolvedValue("already_set");
    const args = await invoke("/test", "U_DEV", "C_CODE", " the signup ");
    expect(requestRecording).toHaveBeenCalledWith(client, ENTRY, "U_DEV", "the signup");
    expect(args.respond).toHaveBeenCalledWith({
      response_type: "ephemeral",
      text: t("codeChannels.record_already_set_focus", { focus: "the signup" }),
    });
  });

  it("cancels the test setting on /untest without answering", async () => {
    cancelAutoTest.mockResolvedValue("cancelled");
    const args = await invoke("/untest");
    expect(cancelAutoTest).toHaveBeenCalledWith(client, ENTRY, "U_DEV");
    expect(args.respond).not.toHaveBeenCalled();
  });

  it("cancels on /untest even while a recording runs", async () => {
    vi.mocked(isRecording).mockReturnValue(true);
    cancelAutoTest.mockResolvedValue("cancelled");
    const args = await invoke("/untest");
    expect(cancelAutoTest).toHaveBeenCalledWith(client, ENTRY, "U_DEV");
    expect(args.respond).not.toHaveBeenCalled();
  });

  it.each([
    ["not_set", "codeChannels.auto_test_not_set"],
    ["refused_role", "codeChannels.dev_only"],
  ] as const)("answers a %s /untest outcome ephemerally", async (outcome, key) => {
    cancelAutoTest.mockResolvedValue(outcome);
    const args = await invoke("/untest");
    expect(args.respond).toHaveBeenCalledWith({ response_type: "ephemeral", text: t(key) });
  });

  it.each([
    ["/merge", "merge" as const],
    ["/close-pr", "close" as const],
  ])("stages %s and posts its confirm button", async (command, action) => {
    vi.mocked(findCodeChannelByChannel).mockResolvedValue(PR_ENTRY);
    await invoke(command);
    expect(stageAndPostPrConfirm).toHaveBeenCalledWith(client, { entry: PR_ENTRY, action });
    expect(forwardContextAction).not.toHaveBeenCalled();
  });

  it.each([
    ["/merge", "merge" as const],
    ["/close-pr", "close" as const],
  ])("stages %s when only the active change has a PR", async (command, action) => {
    vi.mocked(getActiveChange).mockReturnValue(stub<ActiveChangeState>({ prUrl: PR_URL }));
    await invoke(command);
    expect(getActiveChange).toHaveBeenCalledWith("sess-front");
    expect(stageAndPostPrConfirm).toHaveBeenCalledWith(client, { entry: ENTRY, action });
  });

  it.each([
    ["/merge", "codeChannels.merge_no_pr"],
    ["/close-pr", "codeChannels.close_no_pr"],
  ] as const)("refuses %s when the channel has no PR", async (command, key) => {
    vi.mocked(getActiveChange).mockReturnValue(stub<ActiveChangeState>({ status: "failed" }));
    const args = await invoke(command);
    expect(getActiveChange).toHaveBeenCalledWith("sess-front");
    expect(args.respond).toHaveBeenCalledWith({ response_type: "ephemeral", text: t(key) });
    expect(stageAndPostPrConfirm).not.toHaveBeenCalled();
  });

  it.each(["/start", "/rebase", "/reviews", "/test", "/merge", "/close-pr", "/done", "/release"])(
    "refuses %s to a user with no access to the channel",
    async (command) => {
      vi.mocked(getRole).mockResolvedValue("member");
      vi.mocked(resolveCodeChannelAccess).mockResolvedValue("none");
      const args = await invoke(command, "U_MEMBER");
      expect(resolveCodeChannelAccess).toHaveBeenCalledWith(
        { userId: "U_MEMBER", role: "member" },
        ENTRY,
      );
      expect(args.respond).toHaveBeenCalledWith({
        response_type: "ephemeral",
        text: t("codeChannels.dev_only"),
      });
      expect(forwardContextAction).not.toHaveBeenCalled();
      expect(stageAndPostPrConfirm).not.toHaveBeenCalled();
      expect(requestRecording).not.toHaveBeenCalled();
      expect(forwardToCodeChannelWorker).not.toHaveBeenCalled();
      expect(releaseWorkSession).not.toHaveBeenCalled();
    },
  );

  it("forwards /rebase for a helper", async () => {
    vi.mocked(getRole).mockResolvedValue("member");
    vi.mocked(resolveCodeChannelAccess).mockResolvedValue("helper");
    await invoke("/rebase", "U_HELPER");
    expect(resolveCodeChannelAccess).toHaveBeenCalledWith(
      { userId: "U_HELPER", role: "member" },
      ENTRY,
    );
    expect(forwardContextAction).toHaveBeenCalledWith(client, ENTRY, "rebase", "U_HELPER");
  });

  it("stages /merge for a helper", async () => {
    vi.mocked(findCodeChannelByChannel).mockResolvedValue(PR_ENTRY);
    vi.mocked(getRole).mockResolvedValue("member");
    vi.mocked(resolveCodeChannelAccess).mockResolvedValue("helper");
    await invoke("/merge", "U_HELPER");
    expect(resolveCodeChannelAccess).toHaveBeenCalledWith(
      { userId: "U_HELPER", role: "member" },
      PR_ENTRY,
    );
    expect(stageAndPostPrConfirm).toHaveBeenCalledWith(client, {
      entry: PR_ENTRY,
      action: "merge",
    });
  });

  it("refuses /done to a helper", async () => {
    vi.mocked(getRole).mockResolvedValue("member");
    vi.mocked(resolveCodeChannelAccess).mockResolvedValue("helper");
    const args = await invoke("/done", "U_HELPER");
    expect(resolveCodeChannelAccess).toHaveBeenCalledWith(
      { userId: "U_HELPER", role: "member" },
      ENTRY,
    );
    expect(args.respond).toHaveBeenCalledWith({
      response_type: "ephemeral",
      text: t("codeChannels.dev_only"),
    });
    expect(postDoneConfirm).not.toHaveBeenCalled();
  });

  it("forwards /start with its trimmed text", async () => {
    forwardToCodeChannelWorker.mockResolvedValue("started_run");
    const args = await invoke("/start", "U_DEV", "C_CODE", "  fix the login  ");
    expect(resolveChannelChange).toHaveBeenCalledWith(ENTRY);
    expect(forwardToCodeChannelWorker).toHaveBeenCalledWith(
      client,
      ENTRY,
      "fix the login",
      "U_DEV",
    );
    expect(args.respond).not.toHaveBeenCalled();
  });

  it("forwards /start without text as the plan request when the channel has a plan", async () => {
    const planned = { ...ENTRY, planCanvasId: "F_PLAN" };
    vi.mocked(findCodeChannelByChannel).mockResolvedValue(planned);
    forwardToCodeChannelWorker.mockResolvedValue("started_run");
    await invoke("/start");
    expect(forwardToCodeChannelWorker).toHaveBeenCalledWith(
      client,
      planned,
      t("codeChannels.start_plan_request"),
      "U_DEV",
    );
  });

  it.each([undefined, ""])("asks for a task on /start with text %j and no plan", async (text) => {
    const args = await invoke("/start", "U_DEV", "C_CODE", text);
    expect(args.respond).toHaveBeenCalledWith({
      response_type: "ephemeral",
      text: t("codeChannels.start_needs_task"),
    });
    expect(forwardToCodeChannelWorker).not.toHaveBeenCalled();
  });

  it("starts on /start when the change completed", async () => {
    vi.mocked(resolveChannelChange).mockResolvedValue({
      change: stub<ActiveChangeState>({ status: "completed" }),
    });
    forwardToCodeChannelWorker.mockResolvedValue("started_run");
    await invoke("/start", "U_DEV", "C_CODE", "fix it");
    expect(forwardToCodeChannelWorker).toHaveBeenCalledWith(client, ENTRY, "fix it", "U_DEV");
  });

  it("refuses /start while a work session is open", async () => {
    vi.mocked(resolveChannelChange).mockResolvedValue({
      change: stub<ActiveChangeState>({ status: "pr_created" }),
    });
    const args = await invoke("/start", "U_DEV", "C_CODE", "fix it");
    expect(args.respond).toHaveBeenCalledWith({
      response_type: "ephemeral",
      text: t("codeChannels.start_has_session"),
    });
    expect(forwardToCodeChannelWorker).not.toHaveBeenCalled();
  });

  it("refuses /start when another session holds the branch", async () => {
    vi.mocked(resolveChannelChange).mockResolvedValue({ heldElsewhere: true });
    const args = await invoke("/start", "U_DEV", "C_CODE", "fix it");
    expect(args.respond).toHaveBeenCalledWith({
      response_type: "ephemeral",
      text: t("codeChannels.start_has_session"),
    });
    expect(forwardToCodeChannelWorker).not.toHaveBeenCalled();
  });

  it("forwards /start for a helper", async () => {
    vi.mocked(getRole).mockResolvedValue("member");
    vi.mocked(resolveCodeChannelAccess).mockResolvedValue("helper");
    forwardToCodeChannelWorker.mockResolvedValue("started_run");
    await invoke("/start", "U_HELPER", "C_CODE", "fix it");
    expect(forwardToCodeChannelWorker).toHaveBeenCalledWith(client, ENTRY, "fix it", "U_HELPER");
  });

  it.each([
    ["busy", "codeChannels.worker_busy"],
    ["recording", "codeChannels.recording_running"],
  ] as const)("answers a %s forward on /start ephemerally", async (outcome, key) => {
    forwardToCodeChannelWorker.mockResolvedValue(outcome);
    const args = await invoke("/start", "U_DEV", "C_CODE", "fix it");
    expect(args.respond).toHaveBeenCalledWith({ response_type: "ephemeral", text: t(key) });
  });

  it("releases the work session on /release with no reply once released", async () => {
    vi.mocked(releaseWorkSession).mockResolvedValue("released");
    const args = await invoke("/release");
    expect(releaseWorkSession).toHaveBeenCalledWith(client, ENTRY, "U_DEV");
    expect(args.respond).not.toHaveBeenCalled();
  });

  it.each<[ReleaseOutcome, string]>([
    ["no_session", t("codeChannels.release_no_session")],
    ["busy", t("codeChannels.worker_busy")],
    ["unpushed", t("codeChannels.release_unpushed")],
    [{ dirty: ["a.ts", "b.ts"] }, t("codeChannels.release_dirty", { files: "a.ts, b.ts" })],
    [{ failed: "locked" }, t("codeChannels.release_failed", { error: "locked" })],
  ])("answers a %j release ephemerally", async (outcome, text) => {
    vi.mocked(releaseWorkSession).mockResolvedValue(outcome);
    const args = await invoke("/release");
    expect(args.respond).toHaveBeenCalledWith({ response_type: "ephemeral", text });
  });

  it("refuses /release to a helper", async () => {
    vi.mocked(getRole).mockResolvedValue("member");
    vi.mocked(resolveCodeChannelAccess).mockResolvedValue("helper");
    const args = await invoke("/release", "U_HELPER");
    expect(args.respond).toHaveBeenCalledWith({
      response_type: "ephemeral",
      text: t("codeChannels.dev_only"),
    });
    expect(releaseWorkSession).not.toHaveBeenCalled();
  });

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
    vi.mocked(findCodeChannelByChannel).mockResolvedValue(PR_ENTRY);
    vi.mocked(stageAndPostPrConfirm).mockRejectedValue(new Error("disk full"));
    const error = vi.spyOn(logger, "error");
    await invoke("/merge");
    expect(error).toHaveBeenCalledWith(expect.stringContaining("disk full"));
  });
});

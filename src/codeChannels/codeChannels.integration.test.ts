import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearActiveChange, getActiveChange, setActiveChange } from "../changes/activeState.js";
import type { ChangeResult } from "../changes/types.js";
import { getConfig, type Config } from "../config.js";
import { t } from "../i18n/t.js";
import { saveRoles } from "../roles.js";
import { getSession } from "../sessions.js";
import { trackedWork } from "../shutdown.js";
import { _resetForTesting as resetAgentSessionStatus } from "../slack/agentSessionStatus.js";
import { _resetForTesting as resetBotIdentity } from "../slack/botIdentity.js";
import type { SlackDeliveryContext } from "../slack/handlers/changeAction.js";
import { encodeIntentRefValue } from "../slack/blocks.js";
import {
  createMessageEventArgs,
  createSlackAppMock,
  createSlashCommandArgs,
  type MessageEventArgs,
  type MockSlackApp,
  type SlashCommandArgs,
} from "../slack/testBoltApp.js";
import { createSlackClientMock, type MockSlackClient } from "../slack/testSlackClient.js";
import { createConfiguredStreamer } from "../streaming/createStreamer.js";
import type { SlackStreamer } from "../streaming/slackStreamer.js";
import type { StreamEvent } from "../streaming/types.js";
import { stub } from "../testStubs.js";
import type { StagedChangeIntent } from "../tools/types.js";
import { archiveCodeChannel } from "./archive.js";
import { CODE_CHANNEL_COMMANDS, registerCodeChannelCommandListener } from "./commands.js";
import { registerCodeChannelRoute } from "./frontRoute.js";
import { codeChannelSessionId } from "./naming.js";
import { setCodeChannelPorts, type CodeChannelPorts } from "./ports.js";
import { cancelAutoTest, requestRecording } from "./record.js";
import {
  _resetCodeChannelIndexForTesting,
  findCodeChannelByChannel,
  isCodeChannel,
  type CodeChannelEntry,
} from "./registry.js";
import { runCodeChannelStart } from "./run.js";
import type { ContextBarItem } from "./slackApi.js";
import { startInCodeChannel } from "./start.js";
import { CONTEXT_BAR_ACTION_KEYS, idleBar, setPrStage } from "./views.js";

vi.mock("../config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../config.js")>();
  return { ...actual, getConfig: vi.fn() };
});
vi.mock("../streaming/createStreamer.js", () => ({ createConfiguredStreamer: vi.fn() }));

const REPO = "web";
const BRANCH = "feat/login";
const CODE_CHANNEL = "C_CODE";
const ORIGIN_CHANNEL = "C_ORIGIN";
const ORIGIN_THREAD = "1700000000.000100";
const ORIGIN_MESSAGE = "1700000000.000200";
const KICKOFF_TS = "1700000100.000100";
const DEV = "U_DEV";
const PLAN = "1. Add the form\n2. Wire the handler";
const PR_URL = "https://github.example/acme/web/pull/7";
const START_TS = "1700000300.000100";
const REBASE_REQUEST =
  "Rebase this branch on the latest base branch, resolve any conflicts, run the checks and push it.";

let tempDir: string;
let app: MockSlackApp;
let client: MockSlackClient;
let streamerEvent: ReturnType<typeof vi.fn<SlackStreamer["handleEvent"]>>;
let ports: {
  [K in keyof CodeChannelPorts]: ReturnType<typeof vi.fn<CodeChannelPorts[K]>>;
};

function intent(): StagedChangeIntent {
  return {
    type: "change",
    repo: REPO,
    branch: BRANCH,
    description: "Add a login form",
    plan: PLAN,
  };
}

function delivery(): SlackDeliveryContext {
  return {
    channelId: ORIGIN_CHANNEL,
    threadTs: ORIGIN_THREAD,
    originMessageTs: ORIGIN_MESSAGE,
    userId: DEV,
    client,
    triggerType: "mentions",
  };
}

async function openChannel(): Promise<CodeChannelEntry> {
  await expect(startInCodeChannel(intent(), delivery())).resolves.toBe(true);
  const entry = await findCodeChannelByChannel(CODE_CHANNEL);
  if (!entry) throw new Error("code channel not recorded");
  return entry;
}

function messageListener(): (args: MessageEventArgs) => Promise<void> {
  const call = app.event.mock.calls[0];
  expect(call?.[0]).toBe("message");
  const fn = call?.[1];
  if (typeof fn !== "function") throw new Error("no message listener registered");
  return async (args) => {
    await fn(args);
  };
}

async function runCommand(command: string, userId: string): Promise<SlashCommandArgs> {
  const listener = app.command.mock.calls[0]?.[1];
  if (typeof listener !== "function") throw new Error("no command listener registered");
  const [name = command, ...words] = command.split(" ");
  const args = createSlashCommandArgs({
    command: name,
    text: words.join(" "),
    userId,
    channelId: CODE_CHANNEL,
    client,
  });
  await listener(args);
  return args;
}

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "code-channels-flow-"));
  await mkdir(join(tempDir, "data", "state"), { recursive: true });
  vi.spyOn(process, "cwd").mockReturnValue(tempDir);
  _resetCodeChannelIndexForTesting();
  resetBotIdentity();

  vi.mocked(getConfig).mockReturnValue(
    stub<Config>({
      codeChannels: { enabled: true, privacy: "origin" },
      repositories: [
        {
          name: REPO,
          url: "https://github.example/acme/web.git",
          description: "",
          access: { read: "member", write: "dev" },
        },
      ],
    }),
  );
  await saveRoles({ owner: null, admins: [], devs: [DEV] });

  client = createSlackClientMock();
  client.agents.conversations.create.mockResolvedValue({ ok: true, channel_id: CODE_CHANNEL });
  client.chat.postMessage.mockResolvedValue({ ok: true, ts: KICKOFF_TS, channel: CODE_CHANNEL });
  client.chat.getPermalink.mockResolvedValue({ ok: true, permalink: "https://slack.test/origin" });
  client.canvases.create.mockResolvedValue({ ok: true, canvas_id: "F_PLAN" });

  streamerEvent = vi.fn<SlackStreamer["handleEvent"]>();
  vi.mocked(createConfiguredStreamer).mockReturnValue(
    stub<SlackStreamer>({
      start: vi.fn<SlackStreamer["start"]>().mockResolvedValue(true),
      stop: vi.fn<SlackStreamer["stop"]>().mockResolvedValue(),
      handleEvent: streamerEvent,
    }),
  );

  ports = {
    startChangeWorkflow: vi.fn<CodeChannelPorts["startChangeWorkflow"]>(),
    handleFollowUp: vi.fn<CodeChannelPorts["handleFollowUp"]>(),
    provisionSpinoffSiblings: vi.fn<CodeChannelPorts["provisionSpinoffSiblings"]>(),
    processMessage: vi
      .fn<CodeChannelPorts["processMessage"]>()
      .mockResolvedValue({ success: true, answer: "ok" }),
    forwardToCodeChannelWorker: vi
      .fn<CodeChannelPorts["forwardToCodeChannelWorker"]>()
      .mockResolvedValue("joined_live_run"),
    runCodeChannelStart: vi
      .fn<CodeChannelPorts["runCodeChannelStart"]>()
      .mockResolvedValue({ success: true }),
    runCodeChannelRecording: vi.fn<CodeChannelPorts["runCodeChannelRecording"]>(),
    requestRecording: vi.fn<CodeChannelPorts["requestRecording"]>(),
    cancelAutoTest: vi.fn<CodeChannelPorts["cancelAutoTest"]>(),
    codeChannelWorkerState: vi.fn<CodeChannelPorts["codeChannelWorkerState"]>(),
  };
  setCodeChannelPorts(ports);

  app = createSlackAppMock();
  registerCodeChannelRoute(app);
  registerCodeChannelCommandListener(app);
});

afterEach(async () => {
  setCodeChannelPorts(undefined);
  _resetCodeChannelIndexForTesting();
  await rm(tempDir, { recursive: true, force: true });
});

describe("code channel flow", () => {
  it("opens a code channel for an accepted change and starts it there", async () => {
    const entry = await openChannel();

    expect(client.agents.conversations.create).toHaveBeenCalledWith({
      name: expect.any(String),
      session_id: codeChannelSessionId(REPO, BRANCH, 0),
      origin_channel_id: ORIGIN_CHANNEL,
      origin_message_ts: ORIGIN_MESSAGE,
    });
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: CODE_CHANNEL,
      text: t("codeChannels.kickoff", {
        branch: BRANCH,
        repo: REPO,
        who: `<@${DEV}>`,
        description: "Add a login form",
        originLink: "https://slack.test/origin",
      }),
    });
    expect(client.agents.conversations.setProperties).toHaveBeenCalledWith({
      channel_id: CODE_CHANNEL,
      code_channel: { context_bar_items: idleBar(REPO, BRANCH) },
    });
    expect(client.canvases.create).toHaveBeenCalledWith({
      title: `Plan: ${BRANCH}`,
      document_content: { type: "markdown", markdown: PLAN },
    });
    expect(client.agents.conversations.setView).toHaveBeenCalledWith({
      type: "canvas",
      view_key: "plan",
      canvas_id: "F_PLAN",
      access_level: "comment",
      name: "Plan",
      channel_id: CODE_CHANNEL,
    });
    expect(client.agents.conversations.setView).not.toHaveBeenCalledWith(
      expect.objectContaining({ view_key: "plan-steps" }),
    );
    expect(client.agents.conversations.setCommands).toHaveBeenCalledWith({
      channel_id: CODE_CHANNEL,
      commands: CODE_CHANNEL_COMMANDS.map((c) => ({
        name: c.name,
        description: c.description(),
        ...(c.argumentHint && { argument_hint: c.argumentHint() }),
        ...(c.shouldEscape && { should_escape: true }),
      })),
    });

    expect(entry).toMatchObject({
      repo: REPO,
      branch: BRANCH,
      channelId: CODE_CHANNEL,
      kickoffTs: KICKOFF_TS,
      originChannelId: ORIGIN_CHANNEL,
      originTs: ORIGIN_MESSAGE,
      originThreadTs: ORIGIN_THREAD,
      planCanvasId: "F_PLAN",
    });
    expect(isCodeChannel(CODE_CHANNEL)).toBe(true);
    const front = await getSession(entry.frontSessionId);
    expect(front?.codeChannel).toEqual({ channelId: CODE_CHANNEL, repo: REPO, branch: BRANCH });

    expect(ports.runCodeChannelStart).toHaveBeenCalledWith(
      client,
      entry,
      {
        userId: DEV,
        message: "Add a login form",
        triggerType: "mentions",
        channel: CODE_CHANNEL,
        messageTs: KICKOFF_TS,
      },
      { branchName: BRANCH, description: "Add a login form", targetRepo: REPO, plan: PLAN },
    );
  });

  it("routes a human message in the channel to the front session, threaded", async () => {
    const entry = await openChannel();

    await messageListener()(
      createMessageEventArgs({
        event: {
          channel: CODE_CHANNEL,
          user: DEV,
          text: "<@U_BOT> what changed?",
          ts: "1700000200.000100",
        },
        client,
      }),
    );

    expect(ports.processMessage).toHaveBeenCalledTimes(1);
    expect(ports.processMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        client,
        userId: DEV,
        channelId: CODE_CHANNEL,
        messageTs: "1700000200.000100",
        messageText: "what changed?",
        threadTs: "1700000200.000100",
        triggerType: "mentions",
        resumeSessionId: entry.frontSessionId,
      }),
    );
  });

  it("forwards a second accepted request on the branch to the channel's worker", async () => {
    const entry = await openChannel();
    client.chat.postMessage.mockClear();

    await expect(
      startInCodeChannel({ ...intent(), description: "Also add a reset link" }, delivery()),
    ).resolves.toBe(true);

    expect(client.agents.conversations.create).toHaveBeenCalledTimes(1);
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: CODE_CHANNEL,
      text: t("codeChannels.forwarded_request", {
        who: `<@${DEV}>`,
        request: "Also add a reset link",
      }),
    });
    expect(ports.forwardToCodeChannelWorker).toHaveBeenCalledWith(
      client,
      entry,
      "Also add a reset link",
      DEV,
    );
  });

  it("sets the PR stage on the channel", async () => {
    const entry = await openChannel();

    await setPrStage(client, entry, PR_URL, "Add a login form");

    expect(client.agents.conversations.setProperties).not.toHaveBeenCalledWith({
      channel_id: CODE_CHANNEL,
      code_channel: { context_bar_items: idleBar(REPO, BRANCH, PR_URL) },
    });
    expect(client.agents.conversations.setView).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "pull_request" }),
    );
    expect(client.agents.conversations.setProperties).toHaveBeenCalledWith({
      channel_id: CODE_CHANNEL,
      agent_resource: {
        url: PR_URL,
        title: "Add a login form",
        resource_type: "pull_request",
        provider: "github",
      },
    });
    await expect(findCodeChannelByChannel(CODE_CHANNEL)).resolves.toMatchObject({
      prUrl: PR_URL,
    });
  });

  it("forwards /rebase from a developer to the worker", async () => {
    const entry = await openChannel();
    await setPrStage(client, entry, PR_URL);
    client.chat.postMessage.mockClear();

    const args = await runCommand("/rebase", DEV);

    expect(args.ack).toHaveBeenCalled();

    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: CODE_CHANNEL,
      text: t("codeChannels.forwarded_request", {
        who: `<@${DEV}>`,
        request: t("codeChannels.bar_rebase"),
      }),
    });
    expect(ports.forwardToCodeChannelWorker).toHaveBeenCalledWith(
      client,
      { ...entry, prUrl: PR_URL },
      REBASE_REQUEST,
      DEV,
      { startTs: expect.any(String) },
    );
  });

  it("stages a merge and posts its confirm button on /merge from a developer", async () => {
    const entry = await openChannel();
    await setPrStage(client, entry, PR_URL);
    client.chat.postMessage.mockClear();

    const args = await runCommand("/merge", DEV);

    expect(args.ack).toHaveBeenCalled();
    const front = await getSession(entry.frontSessionId);
    const staged = Object.entries(front?.stagedIntents ?? {});
    expect(staged).toHaveLength(1);
    const [ref, staging] = staged[0] ?? [];
    expect(staging).toEqual({
      type: "merge",
      sessionId: entry.frontSessionId,
      instructions: `merge the PR for ${BRANCH}`,
    });
    expect(client.chat.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: CODE_CHANNEL,
        text: t("codeChannels.confirm_merge_prompt", { branch: BRANCH }),
        blocks: expect.arrayContaining([
          expect.objectContaining({
            type: "actions",
            elements: [
              expect.objectContaining({
                action_id: "clack_merge_0",
                value: encodeIntentRefValue(entry.frontSessionId, ref ?? ""),
              }),
            ],
          }),
        ]),
      }),
    );
  });

  it("archives the channel on a merge outcome and tells the origin thread", async () => {
    const entry = await openChannel();
    client.chat.postMessage.mockClear();
    client.chat.postMessage.mockResolvedValueOnce({
      ok: true,
      ts: "1700000900.000100",
      channel: CODE_CHANNEL,
    });

    await archiveCodeChannel(client, entry, "merged");

    expect(client.chat.postMessage).toHaveBeenNthCalledWith(1, {
      channel: CODE_CHANNEL,
      text: t("codeChannels.archived_merged"),
    });
    expect(client.agents.conversations.archive).toHaveBeenCalledWith({
      channel_id: CODE_CHANNEL,
      summary_message_ts: "1700000900.000100",
    });
    const archived = await findCodeChannelByChannel(CODE_CHANNEL);
    expect(archived?.archivedAt).toEqual(expect.any(String));
    expect(isCodeChannel(CODE_CHANNEL)).toBe(false);
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: ORIGIN_CHANNEL,
      thread_ts: ORIGIN_THREAD,
      text: t("codeChannels.origin_merged", { branch: BRANCH, channel: CODE_CHANNEL }),
    });
  });

  it("posts a front run's start message top-level and opens its task card on it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    onTestFinished(() => {
      resetAgentSessionStatus();
      vi.useRealTimers();
    });
    const entry = await openChannel();
    client.chat.postMessage.mockClear();
    client.chat.postMessage.mockResolvedValue({ ok: true, ts: START_TS, channel: CODE_CHANNEL });
    const events: StreamEvent[] = [
      { type: "tool_start", taskId: "t1", toolName: "Read", toolArgs: { file_path: "a.ts" } },
      { type: "tool_end", taskId: "t1" },
    ];
    ports.startChangeWorkflow.mockImplementationOnce(
      async (_request, _plan, _sessionId, onEvent) => {
        for (const event of events) await onEvent?.(event);
        return { success: true, summary: "done" };
      },
    );

    await runCodeChannelStart(
      client,
      entry,
      {
        userId: DEV,
        message: "Add a login form",
        triggerType: "mentions",
        channel: CODE_CHANNEL,
        messageTs: KICKOFF_TS,
      },
      { branchName: BRANCH, description: "Add a login form", targetRepo: REPO, plan: PLAN },
    );

    expect(client.chat.postMessage).toHaveBeenNthCalledWith(1, {
      channel: CODE_CHANNEL,
      text: t("codeChannels.forwarded_request", { who: `<@${DEV}>`, request: "Add a login form" }),
    });
    const startPostOrder = client.chat.postMessage.mock.invocationCallOrder[0] ?? Infinity;
    const workflowOrder = ports.startChangeWorkflow.mock.invocationCallOrder[0] ?? -Infinity;
    expect(startPostOrder).toBeLessThan(workflowOrder);
    expect(createConfiguredStreamer).toHaveBeenCalledWith(
      expect.objectContaining({ client, channel: CODE_CHANNEL, threadTs: START_TS, userId: DEV }),
      { taskCardTransport: "streamThenUpdate" },
    );
    expect(streamerEvent.mock.calls.map(([event]) => event)).toEqual(events);
  });
});

describe("recording", () => {
  const RECORD_RESULT: ChangeResult = { success: true, summary: "recorded" };
  let frontSessionId: string | undefined;

  function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
    let resolve: (value: T) => void = () => undefined;
    const promise = new Promise<T>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }

  function lastContextBar(): ContextBarItem[] | undefined {
    const bars = client.agents.conversations.setProperties.mock.calls.flatMap(([args]) =>
      args.code_channel ? [args.code_channel.context_bar_items] : [],
    );
    return bars.at(-1);
  }

  function actionKeys(bar: ContextBarItem[] | undefined): string[] {
    return (bar ?? []).filter((item) => item.item_type === "action").map((item) => item.key);
  }

  /**
   * Opens a channel with a PR and starts a front-session run whose workflow stays open until the
   * returned `finish` is called. Resolves once the workflow is running.
   */
  async function startHeldFrontRun(): Promise<{
    entry: CodeChannelEntry;
    finish: (result: ChangeResult) => Promise<void>;
  }> {
    const opened = await openChannel();
    frontSessionId = opened.frontSessionId;
    await setPrStage(client, opened, PR_URL);
    const entry = await findCodeChannelByChannel(CODE_CHANNEL);
    if (!entry) throw new Error("code channel not recorded");

    const frontResult = deferred<ChangeResult>();
    const frontStarted = deferred<undefined>();
    ports.startChangeWorkflow
      .mockImplementationOnce(async (request, plan, sessionId) => {
        setActiveChange(
          sessionId,
          {
            branch: plan.branchName,
            repo: plan.targetRepo,
            description: plan.description,
            status: "executing",
            startedAt: new Date(),
            lastActivityAt: new Date(),
          },
          { userId: request.userId, channelId: request.channel, threadTs: request.messageTs },
        );
        frontStarted.resolve(undefined);
        return frontResult.promise;
      })
      .mockImplementationOnce(async (_request, _plan, _sessionId, onEvent) => {
        await onEvent?.({ type: "tool_end", taskId: "t1" });
        return RECORD_RESULT;
      });
    ports.requestRecording.mockImplementation(requestRecording);
    ports.cancelAutoTest.mockImplementation(cancelAutoTest);

    const frontRun = runCodeChannelStart(
      client,
      entry,
      {
        userId: DEV,
        message: "Add a login form",
        triggerType: "mentions",
        channel: CODE_CHANNEL,
        messageTs: KICKOFF_TS,
      },
      { branchName: BRANCH, description: "Add a login form", targetRepo: REPO, plan: PLAN },
    );
    await frontStarted.promise;
    client.chat.postMessage.mockClear();

    return {
      entry,
      finish: async (result) => {
        frontResult.resolve(result);
        await frontRun;
        await Promise.all(trackedWork().map((work) => work.work));
      },
    };
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    frontSessionId = undefined;
    vi.mocked(getConfig).mockReturnValue(
      stub<Config>({
        codeChannels: { enabled: true, privacy: "origin" },
        repositories: [
          {
            name: REPO,
            url: "https://github.example/acme/web.git",
            description: "",
            access: { read: "member", write: "dev" },
          },
        ],
        tester: { enabled: true },
      }),
    );
  });

  afterEach(() => {
    if (frontSessionId) clearActiveChange(frontSessionId);
    resetAgentSessionStatus();
    vi.useRealTimers();
  });

  it("turns the setting on with /test during the front run and tests when the run pushes", async () => {
    const { entry, finish } = await startHeldFrontRun();

    const args = await runCommand("/test the signup flow", DEV);

    expect(args.ack).toHaveBeenCalled();
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: CODE_CHANNEL,
      text: t("codeChannels.record_queued", { user: DEV }),
    });
    await expect(findCodeChannelByChannel(CODE_CHANNEL)).resolves.toMatchObject({
      autoTest: true,
    });
    expect(ports.startChangeWorkflow).toHaveBeenCalledTimes(1);
    const frontChange = getActiveChange(entry.frontSessionId);
    const frontSnapshot = { ...frontChange };

    await finish({ success: true, summary: "done", pushed: true });

    expect(ports.startChangeWorkflow).toHaveBeenCalledTimes(2);
    expect(ports.startChangeWorkflow).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ userId: DEV, channel: CODE_CHANNEL }),
      expect.objectContaining({
        kind: "test",
        description: "the signup flow",
        branchName: BRANCH,
        targetRepo: REPO,
      }),
      `${entry.frontSessionId}:record`,
      expect.any(Function),
      undefined,
      expect.any(Function),
      expect.objectContaining({ claimAs: entry.frontSessionId }),
    );
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: CODE_CHANNEL,
      text: t("codeChannels.auto_test_started", { who: `<@${DEV}>`, focus: "the signup flow" }),
    });
    const after = getActiveChange(entry.frontSessionId);
    expect(after).toBe(frontChange);
    expect({ ...after }).toEqual(frontSnapshot);
  });

  it("shows the test toggle during runs and the full bar once the runs end", async () => {
    const { finish } = await startHeldFrontRun();

    expect(actionKeys(lastContextBar())).toEqual([CONTEXT_BAR_ACTION_KEYS.test]);
    await runCommand("/test the signup flow", DEV);
    expect(actionKeys(lastContextBar())).toEqual([CONTEXT_BAR_ACTION_KEYS.untest]);

    await finish({ success: true, summary: "done", pushed: true });

    expect(ports.startChangeWorkflow).toHaveBeenCalledTimes(2);
    expect(lastContextBar()).toEqual(idleBar(REPO, BRANCH, PR_URL));
    expect(actionKeys(lastContextBar())).toEqual([
      CONTEXT_BAR_ACTION_KEYS.rebase,
      CONTEXT_BAR_ACTION_KEYS.reviews,
      CONTEXT_BAR_ACTION_KEYS.test,
    ]);
  });

  it("keeps the setting and starts nothing when the front run fails", async () => {
    const { finish } = await startHeldFrontRun();
    await runCommand("/test the signup flow", DEV);

    await finish({ success: false, error: "boom" });

    expect(ports.startChangeWorkflow).toHaveBeenCalledTimes(1);
    expect(client.chat.postMessage).not.toHaveBeenCalledWith({
      channel: CODE_CHANNEL,
      text: t("codeChannels.auto_test_started", { who: `<@${DEV}>`, focus: "the signup flow" }),
    });
    await expect(findCodeChannelByChannel(CODE_CHANNEL)).resolves.toMatchObject({
      autoTest: true,
    });
  });

  it("starts nothing when the run pushed nothing", async () => {
    const { finish } = await startHeldFrontRun();
    await runCommand("/test the signup flow", DEV);

    await finish({ success: true, summary: "done" });

    expect(ports.startChangeWorkflow).toHaveBeenCalledTimes(1);
  });

  it("turns the setting off with /untest", async () => {
    const { finish } = await startHeldFrontRun();
    await runCommand("/test the signup flow", DEV);

    await runCommand("/untest", DEV);

    await expect(findCodeChannelByChannel(CODE_CHANNEL)).resolves.toMatchObject({
      autoTest: false,
    });
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: CODE_CHANNEL,
      text: t("codeChannels.auto_test_off", { user: DEV }),
    });

    await finish({ success: true, summary: "done", pushed: true });

    expect(ports.startChangeWorkflow).toHaveBeenCalledTimes(1);
  });

  /** Has the recording's start message resolve with `START_TS`; every other post keeps the kickoff's ts. */
  function programRecordStartTs(): void {
    client.chat.postMessage.mockImplementation(async (args) => ({
      ok: true,
      channel: CODE_CHANNEL,
      ts:
        "text" in args &&
        args.text ===
          t("codeChannels.auto_test_started", { who: `<@${DEV}>`, focus: "the signup flow" })
          ? START_TS
          : KICKOFF_TS,
    }));
  }

  function postedThreads(): (string | undefined)[] {
    return client.chat.postMessage.mock.calls.map(([args]) =>
      "thread_ts" in args ? args.thread_ts : undefined,
    );
  }

  it("delivers a recording top-level from its own start message by default", async () => {
    const { finish } = await startHeldFrontRun();
    programRecordStartTs();

    await runCommand("/test the signup flow", DEV);
    await finish({ success: true, summary: "done", pushed: true });

    expect(ports.startChangeWorkflow).toHaveBeenCalledTimes(2);
    const request = ports.startChangeWorkflow.mock.calls[1]?.[0];
    expect(request).toMatchObject({ topLevelDelivery: true, messageTs: START_TS });
    expect(request?.threadTs).toBeUndefined();
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: CODE_CHANNEL,
      text: t("codeChannels.run_succeeded", { summary: "recorded" }),
    });
    expect(postedThreads()).not.toContain(KICKOFF_TS);
  });

  it("delivers a recording in its start message's thread when recordingDelivery is thread", async () => {
    vi.mocked(getConfig).mockReturnValue(
      stub<Config>({
        codeChannels: { enabled: true, privacy: "origin", recordingDelivery: "thread" },
        repositories: [
          {
            name: REPO,
            url: "https://github.example/acme/web.git",
            description: "",
            access: { read: "member", write: "dev" },
          },
        ],
        tester: { enabled: true },
      }),
    );
    const { finish } = await startHeldFrontRun();
    programRecordStartTs();

    await runCommand("/test the signup flow", DEV);
    await finish({ success: true, summary: "done", pushed: true });

    expect(ports.startChangeWorkflow).toHaveBeenCalledTimes(2);
    const request = ports.startChangeWorkflow.mock.calls[1]?.[0];
    expect(request).toMatchObject({ threadTs: START_TS, messageTs: START_TS });
    expect(request?.topLevelDelivery).toBeUndefined();
    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: CODE_CHANNEL,
      text: t("codeChannels.run_succeeded", { summary: "recorded" }),
      thread_ts: START_TS,
    });
    expect(postedThreads()).not.toContain(KICKOFF_TS);
  });
});

describe("helpers", () => {
  const MEMBER = "UMEMBER";

  async function addMemberAsHelper(): Promise<CodeChannelEntry> {
    const entry = await openChannel();
    await setPrStage(client, entry, PR_URL);
    client.chat.postMessage.mockClear();

    await runCommand(`/helpers add <@${MEMBER}|maya>`, DEV);

    expect(client.chat.postMessage).toHaveBeenCalledWith({
      channel: CODE_CHANNEL,
      text: t("codeChannels.helpers_added", { dev: DEV, user: MEMBER }),
    });
    client.chat.postMessage.mockClear();
    const updated = await findCodeChannelByChannel(CODE_CHANNEL);
    if (!updated) throw new Error("code channel not recorded");
    return updated;
  }

  it("a dev adds a member as helper, who can then rebase but not finish", async () => {
    const entry = await addMemberAsHelper();

    await runCommand("/rebase", MEMBER);

    expect(ports.forwardToCodeChannelWorker).toHaveBeenCalledWith(
      client,
      entry,
      REBASE_REQUEST,
      MEMBER,
      { startTs: expect.any(String) },
    );
    ports.forwardToCodeChannelWorker.mockClear();
    client.chat.postMessage.mockClear();

    const done = await runCommand("/done", MEMBER);

    expect(done.respond).toHaveBeenCalledWith({
      response_type: "ephemeral",
      text: t("codeChannels.dev_only"),
    });
    expect(client.chat.postMessage).not.toHaveBeenCalled();
  });

  it("a helper stops counting once whoever added them is demoted", async () => {
    await addMemberAsHelper();
    await saveRoles({ owner: null, admins: [], devs: [] });

    const args = await runCommand("/rebase", MEMBER);

    expect(args.respond).toHaveBeenCalledWith({
      response_type: "ephemeral",
      text: t("codeChannels.dev_only"),
    });
    expect(ports.forwardToCodeChannelWorker).not.toHaveBeenCalled();
  });

  it("a helper stops counting once the write threshold rises above whoever added them", async () => {
    await addMemberAsHelper();
    vi.mocked(getConfig).mockReturnValue(
      stub<Config>({
        codeChannels: { enabled: true, privacy: "origin" },
        repositories: [
          {
            name: REPO,
            url: "https://github.example/acme/web.git",
            description: "",
            access: { read: "member", write: "admin" },
          },
        ],
      }),
    );

    const args = await runCommand("/rebase", MEMBER);

    expect(args.respond).toHaveBeenCalledWith({
      response_type: "ephemeral",
      text: t("codeChannels.dev_only"),
    });
    expect(ports.forwardToCodeChannelWorker).not.toHaveBeenCalled();
  });

  it("a member cannot add a helper", async () => {
    await openChannel();

    const add = await runCommand("/helpers add <@UOTHER>", MEMBER);

    expect(add.respond).toHaveBeenCalledWith({
      response_type: "ephemeral",
      text: t("codeChannels.dev_only"),
    });

    const list = await runCommand("/helpers", MEMBER);

    expect(list.respond).toHaveBeenCalledWith({
      response_type: "ephemeral",
      text: t("codeChannels.helpers_none"),
    });
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSlackClientMock, type MockSlackClient } from "../slack/testSlackClient.js";
import { slackError } from "../slack/testCanvasApi.js";
import {
  archiveCodeChannelConversation,
  createCodeChannel,
  createPlanCanvas,
  getPlanCanvas,
  inviteToCodeChannel,
  setAgentResource,
  setCodeChannelCommands,
  setCodeChannelView,
  setContextBar,
  setPlanCanvasContent,
  setSummaryMessage,
} from "./slackApi.js";
import { canvasSafePlanMarkdown } from "./planMarkdown.js";

vi.mock("./planMarkdown.js", () => ({ canvasSafePlanMarkdown: vi.fn() }));

let client: MockSlackClient;

beforeEach(() => {
  client = createSlackClientMock();
  vi.mocked(canvasSafePlanMarkdown).mockImplementation((m) => m);
});

describe("createCodeChannel", () => {
  it("creates a public channel from an origin message", async () => {
    client.agents.conversations.create.mockResolvedValue({ ok: true, channel_id: "C_CODE" });

    const result = await createCodeChannel(client, {
      name: "fix-login",
      sessionId: "session-1",
      isPrivate: false,
      origin: { channelId: "C_ORIGIN", messageTs: "1.2" },
    });

    expect(result).toEqual({ ok: true, channelId: "C_CODE" });
    expect(client.agents.conversations.create).toHaveBeenCalledWith({
      name: "fix-login",
      session_id: "session-1",
      origin_channel_id: "C_ORIGIN",
      origin_message_ts: "1.2",
    });
  });

  it("creates a private channel without an origin", async () => {
    client.agents.conversations.create.mockResolvedValue({ ok: true, channel_id: "C_CODE" });

    await createCodeChannel(client, { name: "fix-login", sessionId: "session-1", isPrivate: true });

    expect(client.agents.conversations.create).toHaveBeenCalledWith({
      name: "fix-login",
      session_id: "session-1",
      is_private: true,
    });
  });

  it("returns the Slack error code when the call is rejected", async () => {
    client.agents.conversations.create.mockRejectedValue(slackError("restricted_action"));

    const result = await createCodeChannel(client, {
      name: "fix-login",
      sessionId: "session-1",
      isPrivate: false,
    });

    expect(result).toEqual({ ok: false, error: "restricted_action" });
  });

  it("returns the message of a non-Slack error", async () => {
    client.agents.conversations.create.mockRejectedValue(new Error("socket hang up"));

    const result = await createCodeChannel(client, {
      name: "fix-login",
      sessionId: "session-1",
      isPrivate: false,
    });

    expect(result).toEqual({ ok: false, error: "socket hang up" });
  });
});

describe("inviteToCodeChannel", () => {
  it("invites the user to the channel", async () => {
    client.conversations.invite.mockResolvedValue({ ok: true });

    const result = await inviteToCodeChannel(client, "C_CODE", "U1");

    expect(result).toEqual({ ok: true });
    expect(client.conversations.invite).toHaveBeenCalledWith({ channel: "C_CODE", users: "U1" });
  });

  it("treats a user already in the channel as invited", async () => {
    client.conversations.invite.mockRejectedValue(slackError("already_in_channel"));

    expect(await inviteToCodeChannel(client, "C_CODE", "U1")).toEqual({ ok: true });
  });

  it("returns the Slack error code for any other failure", async () => {
    client.conversations.invite.mockRejectedValue(slackError("missing_scope"));

    expect(await inviteToCodeChannel(client, "C_CODE", "U1")).toEqual({
      ok: false,
      error: "missing_scope",
    });
  });
});

describe("setContextBar", () => {
  it("sets the context bar items", async () => {
    client.agents.conversations.setProperties.mockResolvedValue({ ok: true });
    const items = [
      { key: "branch", label: "fix/login", icon: "branch" },
      { key: "pr", label: "PR #1", icon: "link", url: "https://example.test/pr/1" },
    ];

    const result = await setContextBar(client, "C_CODE", items);

    expect(result).toEqual({ ok: true });
    expect(client.agents.conversations.setProperties).toHaveBeenCalledWith({
      channel_id: "C_CODE",
      code_channel: { context_bar_items: items },
    });
  });

  it("returns the Slack error code when the call is rejected", async () => {
    client.agents.conversations.setProperties.mockRejectedValue(slackError("channel_not_found"));

    const result = await setContextBar(client, "C_CODE", []);

    expect(result).toEqual({ ok: false, error: "channel_not_found" });
  });
});

describe("setSummaryMessage", () => {
  it("records the summary message", async () => {
    client.agents.conversations.setProperties.mockResolvedValue({ ok: true });

    const result = await setSummaryMessage(client, "C_CODE", "5.6");

    expect(result).toEqual({ ok: true });
    expect(client.agents.conversations.setProperties).toHaveBeenCalledWith({
      channel_id: "C_CODE",
      code_channel: { summary_message: { message_ts: "5.6" } },
    });
  });

  it("returns the Slack error code when the call is rejected", async () => {
    client.agents.conversations.setProperties.mockRejectedValue(slackError("message_not_found"));

    const result = await setSummaryMessage(client, "C_CODE", "5.6");

    expect(result).toEqual({ ok: false, error: "message_not_found" });
  });
});

describe("setAgentResource", () => {
  it("sets the pull request as the agent resource", async () => {
    client.agents.conversations.setProperties.mockResolvedValue({ ok: true });

    const result = await setAgentResource(client, "C_CODE", {
      url: "https://example.test/pr/1",
      title: "Fix login",
    });

    expect(result).toEqual({ ok: true });
    expect(client.agents.conversations.setProperties).toHaveBeenCalledWith({
      channel_id: "C_CODE",
      agent_resource: {
        url: "https://example.test/pr/1",
        title: "Fix login",
        resource_type: "pull_request",
        provider: "github",
      },
    });
  });

  it("returns the Slack error code when the call is rejected", async () => {
    client.agents.conversations.setProperties.mockRejectedValue(slackError("channel_not_found"));

    const result = await setAgentResource(client, "C_CODE", { url: "https://x.test", title: "x" });

    expect(result).toEqual({ ok: false, error: "channel_not_found" });
  });
});

describe("setCodeChannelCommands", () => {
  it("registers the commands", async () => {
    client.agents.conversations.setCommands.mockResolvedValue({ ok: true });
    const commands = [
      { name: "plan", description: "Show the plan" },
      { name: "merge", description: "Merge the PR", argument_hint: "[method]" },
    ];

    const result = await setCodeChannelCommands(client, "C_CODE", commands);

    expect(result).toEqual({ ok: true });
    expect(client.agents.conversations.setCommands).toHaveBeenCalledWith({
      channel_id: "C_CODE",
      commands,
    });
  });

  it("returns the Slack error code when the call is rejected", async () => {
    client.agents.conversations.setCommands.mockRejectedValue(slackError("too_many_commands"));

    const result = await setCodeChannelCommands(client, "C_CODE", []);

    expect(result).toEqual({ ok: false, error: "too_many_commands" });
  });
});

describe("getPlanCanvas", () => {
  it("returns the content and unresolved comments", async () => {
    const comments = [{ id: "c1", text: "Why?", quoted_text: "step 1", user_id: "U1" }];
    client.agents.conversations.getCanvas.mockResolvedValue({
      ok: true,
      content: "# Plan\n",
      comments,
    });

    const result = await getPlanCanvas(client, "C_CODE", "F_CANVAS");

    expect(result).toEqual({ ok: true, content: "# Plan\n", comments });
    expect(client.agents.conversations.getCanvas).toHaveBeenCalledWith({
      channel: "C_CODE",
      canvas_id: "F_CANVAS",
      include_resolved: false,
    });
  });

  it("defaults missing content and comments to empty", async () => {
    client.agents.conversations.getCanvas.mockResolvedValue({ ok: true });

    const result = await getPlanCanvas(client, "C_CODE", "F_CANVAS");

    expect(result).toEqual({ ok: true, content: "", comments: [] });
  });

  it("returns the Slack error code when the call is rejected", async () => {
    client.agents.conversations.getCanvas.mockRejectedValue(slackError("canvas_not_found"));

    const result = await getPlanCanvas(client, "C_CODE", "F_CANVAS");

    expect(result).toEqual({ ok: false, error: "canvas_not_found" });
  });
});

describe("setPlanCanvasContent", () => {
  it("replaces the canvas content", async () => {
    client.agents.conversations.setCanvasContent.mockResolvedValue({ ok: true });

    const result = await setPlanCanvasContent(client, "C_CODE", "F_CANVAS", "# Plan v2\n");

    expect(result).toEqual({ ok: true });
    expect(client.agents.conversations.setCanvasContent).toHaveBeenCalledWith({
      channel: "C_CODE",
      canvas_id: "F_CANVAS",
      content: "# Plan v2\n",
    });
  });

  it("returns the Slack error code when the call is rejected", async () => {
    client.agents.conversations.setCanvasContent.mockRejectedValue(slackError("canvas_not_found"));

    const result = await setPlanCanvasContent(client, "C_CODE", "F_CANVAS", "x");

    expect(result).toEqual({ ok: false, error: "canvas_not_found" });
  });

  it("sends the canvas-safe form of the markdown", async () => {
    client.agents.conversations.setCanvasContent.mockResolvedValue({ ok: true });
    vi.mocked(canvasSafePlanMarkdown).mockReturnValue("NORMALIZED");

    await setPlanCanvasContent(client, "C_CODE", "F_CANVAS", "RAW");

    expect(canvasSafePlanMarkdown).toHaveBeenCalledWith("RAW");
    expect(client.agents.conversations.setCanvasContent).toHaveBeenCalledWith({
      channel: "C_CODE",
      canvas_id: "F_CANVAS",
      content: "NORMALIZED",
    });
  });
});

describe("createPlanCanvas", () => {
  it("creates a markdown canvas", async () => {
    client.canvases.create.mockResolvedValue({ ok: true, canvas_id: "F_CANVAS" });

    const result = await createPlanCanvas(client, "Plan: fix login", "# Plan\n");

    expect(result).toEqual({ ok: true, canvasId: "F_CANVAS" });
    expect(client.canvases.create).toHaveBeenCalledWith({
      title: "Plan: fix login",
      document_content: { type: "markdown", markdown: "# Plan\n" },
    });
  });

  it("fails when Slack returns no canvas id", async () => {
    client.canvases.create.mockResolvedValue({ ok: true });

    const result = await createPlanCanvas(client, "Plan", "# Plan\n");

    expect(result).toEqual({ ok: false, error: "missing_canvas_id" });
  });

  it("returns the Slack error code when the call is rejected", async () => {
    client.canvases.create.mockRejectedValue(slackError("missing_scope"));

    const result = await createPlanCanvas(client, "Plan", "# Plan\n");

    expect(result).toEqual({ ok: false, error: "missing_scope" });
  });

  it("creates the canvas from the canvas-safe form of the markdown", async () => {
    client.canvases.create.mockResolvedValue({ ok: true, canvas_id: "F_CANVAS" });
    vi.mocked(canvasSafePlanMarkdown).mockReturnValue("NORMALIZED");

    await createPlanCanvas(client, "Plan", "RAW");

    expect(canvasSafePlanMarkdown).toHaveBeenCalledWith("RAW");
    expect(client.canvases.create).toHaveBeenCalledWith({
      title: "Plan",
      document_content: { type: "markdown", markdown: "NORMALIZED" },
    });
  });
});

describe("setCodeChannelView", () => {
  it("sets the view on the channel", async () => {
    client.agents.conversations.setView.mockResolvedValue({ ok: true });

    const result = await setCodeChannelView(client, "C_CODE", {
      type: "diff",
      content: "diff --git a/x b/x\n",
      base_branch: "main",
      head_branch: "fix/login",
    });

    expect(result).toEqual({ ok: true });
    expect(client.agents.conversations.setView).toHaveBeenCalledWith({
      channel_id: "C_CODE",
      type: "diff",
      content: "diff --git a/x b/x\n",
      base_branch: "main",
      head_branch: "fix/login",
    });
  });

  it("returns the Slack error code when the call is rejected", async () => {
    client.agents.conversations.setView.mockRejectedValue(slackError("content_too_large"));

    const result = await setCodeChannelView(client, "C_CODE", { type: "diff", content: "x" });

    expect(result).toEqual({ ok: false, error: "content_too_large" });
  });
});

describe("archiveCodeChannelConversation", () => {
  it("archives with a summary message", async () => {
    client.agents.conversations.archive.mockResolvedValue({ ok: true });

    const result = await archiveCodeChannelConversation(client, "C_CODE", "3.4");

    expect(result).toEqual({ ok: true });
    expect(client.agents.conversations.archive).toHaveBeenCalledWith({
      channel_id: "C_CODE",
      summary_message_ts: "3.4",
    });
  });

  it("archives without a summary message", async () => {
    client.agents.conversations.archive.mockResolvedValue({ ok: true });

    await archiveCodeChannelConversation(client, "C_CODE");

    expect(client.agents.conversations.archive).toHaveBeenCalledWith({ channel_id: "C_CODE" });
  });

  it("treats an already archived channel as archived", async () => {
    client.agents.conversations.archive.mockRejectedValue(slackError("already_archived"));

    const result = await archiveCodeChannelConversation(client, "C_CODE");

    expect(result).toEqual({ ok: true });
  });

  it("returns the Slack error code when the call is rejected", async () => {
    client.agents.conversations.archive.mockRejectedValue(slackError("not_authed"));

    const result = await archiveCodeChannelConversation(client, "C_CODE");

    expect(result).toEqual({ ok: false, error: "not_authed" });
  });
});

describe("invites", () => {
  it("never invites anyone", async () => {
    client.agents.conversations.create.mockResolvedValue({ ok: true, channel_id: "C_CODE" });
    client.agents.conversations.setProperties.mockResolvedValue({ ok: true });
    client.agents.conversations.setView.mockResolvedValue({ ok: true });
    client.agents.conversations.archive.mockResolvedValue({ ok: true });

    await createCodeChannel(client, {
      name: "fix-login",
      sessionId: "session-1",
      isPrivate: true,
      origin: { channelId: "C_ORIGIN", messageTs: "1.2" },
    });
    await setContextBar(client, "C_CODE", [{ key: "branch", label: "fix/login" }]);
    await setCodeChannelView(client, "C_CODE", { type: "diff", content: "x" });
    await archiveCodeChannelConversation(client, "C_CODE", "3.4");

    expect(client.conversations.invite).not.toHaveBeenCalled();
  });
});

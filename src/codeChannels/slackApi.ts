import type {
  AgentsConversationsCreateArguments,
  AgentsConversationsGetCanvasResponse,
  AgentsConversationsSetCommandsArguments,
  AgentsConversationsSetPropertiesArguments,
  AgentsConversationsSetViewArguments,
  WebClient,
} from "@slack/web-api";
import { logger } from "../logger.js";
import { slackErrorCode } from "../slackErrors.js";
import { canvasSafePlanMarkdown } from "./planMarkdown.js";

/** Outcome of a best-effort code-channel call; `error` is the Slack error code when there is one. */
export type CodeChannelApiResult<T = object> = ({ ok: true } & T) | { ok: false; error: string };

/**
 * One item of a code channel's context bar, as `agents.conversations.setProperties` accepts it.
 * `icon` accepts only `branch`, `folder`, `hierarchy`, `life-ring`, `link`, `globe`, `terminal`, `code`, `search`, `lock`.
 */
export type ContextBarItem = NonNullable<
  NonNullable<AgentsConversationsSetPropertiesArguments["code_channel"]>["context_bar_items"]
>[number];

/** A view for `agents.conversations.setView`, without the channel it renders in. */
export type CodeChannelView = Omit<AgentsConversationsSetViewArguments, "channel_id" | "token">;

/** One command of a code channel, as `agents.conversations.setCommands` accepts it. */
export type CodeChannelCommand = AgentsConversationsSetCommandsArguments["commands"][number];

/** A comment thread on a plan canvas, as `agents.conversations.getCanvas` returns it. */
export type PlanCanvasComment = NonNullable<
  AgentsConversationsGetCanvasResponse["comments"]
>[number];

function errorCode(err: unknown): string {
  if (err instanceof Error) return slackErrorCode(err) ?? err.message;
  return String(err);
}

function failure(method: string, channel: string, err: unknown): { ok: false; error: string } {
  const error = errorCode(err);
  logger.warn(`Code channel ${method} failed for ${channel}: ${error}`);
  return { ok: false, error };
}

export async function createCodeChannel(
  client: WebClient,
  options: {
    name: string;
    sessionId: string;
    isPrivate: boolean;
    origin?: { channelId: string; messageTs: string };
  },
): Promise<CodeChannelApiResult<{ channelId: string }>> {
  const args: AgentsConversationsCreateArguments = {
    name: options.name,
    session_id: options.sessionId,
    ...(options.isPrivate ? { is_private: true } : {}),
    ...(options.origin
      ? {
          origin_channel_id: options.origin.channelId,
          origin_message_ts: options.origin.messageTs,
        }
      : {}),
  };
  try {
    const res = await client.agents.conversations.create(args);
    if (!res.channel_id) return failure("create", options.name, new Error("missing_channel_id"));
    return { ok: true, channelId: res.channel_id };
  } catch (err) {
    return failure("create", options.name, err);
  }
}

/** Adds a user to a code channel; a user already in it counts as added. */
export async function inviteToCodeChannel(
  client: WebClient,
  channelId: string,
  userId: string,
): Promise<CodeChannelApiResult> {
  try {
    await client.conversations.invite({ channel: channelId, users: userId });
    return { ok: true };
  } catch (err) {
    if (errorCode(err) === "already_in_channel") return { ok: true };
    return failure("invite", channelId, err);
  }
}

export async function setContextBar(
  client: WebClient,
  channelId: string,
  items: ContextBarItem[],
): Promise<CodeChannelApiResult> {
  try {
    await client.agents.conversations.setProperties({
      channel_id: channelId,
      code_channel: { context_bar_items: items },
    });
    return { ok: true };
  } catch (err) {
    return failure("setProperties", channelId, err);
  }
}

export async function setSummaryMessage(
  client: WebClient,
  channelId: string,
  messageTs: string,
): Promise<CodeChannelApiResult> {
  try {
    await client.agents.conversations.setProperties({
      channel_id: channelId,
      code_channel: { summary_message: { message_ts: messageTs } },
    });
    return { ok: true };
  } catch (err) {
    return failure("setProperties", channelId, err);
  }
}

export async function setAgentResource(
  client: WebClient,
  channelId: string,
  resource: { url: string; title: string },
): Promise<CodeChannelApiResult> {
  try {
    await client.agents.conversations.setProperties({
      channel_id: channelId,
      agent_resource: {
        url: resource.url,
        title: resource.title,
        resource_type: "pull_request",
        provider: "github",
      },
    });
    return { ok: true };
  } catch (err) {
    return failure("setProperties", channelId, err);
  }
}

export async function setCodeChannelCommands(
  client: WebClient,
  channelId: string,
  commands: CodeChannelCommand[],
): Promise<CodeChannelApiResult> {
  try {
    await client.agents.conversations.setCommands({ channel_id: channelId, commands });
    return { ok: true };
  } catch (err) {
    return failure("setCommands", channelId, err);
  }
}

export async function getPlanCanvas(
  client: WebClient,
  channelId: string,
  canvasId: string,
): Promise<CodeChannelApiResult<{ content: string; comments: PlanCanvasComment[] }>> {
  try {
    const res = await client.agents.conversations.getCanvas({
      channel: channelId,
      canvas_id: canvasId,
      include_resolved: false,
    });
    return { ok: true, content: res.content ?? "", comments: res.comments ?? [] };
  } catch (err) {
    return failure("getCanvas", channelId, err);
  }
}

export async function setPlanCanvasContent(
  client: WebClient,
  channelId: string,
  canvasId: string,
  markdown: string,
): Promise<CodeChannelApiResult> {
  try {
    await client.agents.conversations.setCanvasContent({
      channel: channelId,
      canvas_id: canvasId,
      content: canvasSafePlanMarkdown(markdown),
    });
    return { ok: true };
  } catch (err) {
    return failure("setCanvasContent", channelId, err);
  }
}

export async function createPlanCanvas(
  client: WebClient,
  title: string,
  markdown: string,
): Promise<CodeChannelApiResult<{ canvasId: string }>> {
  try {
    const res = await client.canvases.create({
      title,
      document_content: { type: "markdown", markdown: canvasSafePlanMarkdown(markdown) },
    });
    if (!res.canvas_id) return failure("canvases.create", title, new Error("missing_canvas_id"));
    return { ok: true, canvasId: res.canvas_id };
  } catch (err) {
    return failure("canvases.create", title, err);
  }
}

export async function setCodeChannelView(
  client: WebClient,
  channelId: string,
  view: CodeChannelView,
): Promise<CodeChannelApiResult> {
  try {
    await client.agents.conversations.setView({ ...view, channel_id: channelId });
    return { ok: true };
  } catch (err) {
    return failure("setView", channelId, err);
  }
}

export async function archiveCodeChannelConversation(
  client: WebClient,
  channelId: string,
  summaryMessageTs?: string,
): Promise<CodeChannelApiResult> {
  try {
    await client.agents.conversations.archive({
      channel_id: channelId,
      ...(summaryMessageTs ? { summary_message_ts: summaryMessageTs } : {}),
    });
    return { ok: true };
  } catch (err) {
    if (errorCode(err) === "already_archived") return { ok: true };
    return failure("archive", channelId, err);
  }
}

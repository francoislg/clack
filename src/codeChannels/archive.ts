import type { WebClient } from "@slack/web-api";
import { t } from "../i18n/t.js";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";
import { closeChannelStatus } from "../slack/agentSessionStatus.js";
import { claimCodeChannelArchive, findOpenCodeChannel, type CodeChannelEntry } from "./registry.js";
import { clearCodeChannelSteps } from "./stepBuffers.js";
import { archiveCodeChannelConversation, setContextBar } from "./slackApi.js";
import { archivedContextBar } from "./views.js";

export type CodeChannelOutcome = "merged" | "closed" | "discarded" | "done";

const SUMMARY_KEYS = {
  merged: "codeChannels.archived_merged",
  closed: "codeChannels.archived_closed",
  discarded: "codeChannels.archived_discarded",
  done: "codeChannels.archived_done",
} as const;

const ORIGIN_KEYS = {
  merged: "codeChannels.origin_merged",
  closed: "codeChannels.origin_closed",
  discarded: "codeChannels.origin_discarded",
  done: "codeChannels.origin_done",
} as const;

async function step<T>(
  label: string,
  channelId: string,
  run: () => Promise<T>,
): Promise<T | undefined> {
  try {
    return await run();
  } catch (err) {
    logger.warn(
      `Code channel archive step "${label}" failed for ${channelId}: ${errorMessage(err)}`,
    );
    return undefined;
  }
}

/** Claims the archive in the registry, then posts the outcome summary, closes the channel's status,
 *  freezes its context bar, archives it and tells the origin thread. Does nothing when another
 *  caller claimed it first. Never throws: each failed step is logged. */
export async function archiveCodeChannel(
  client: WebClient,
  entry: CodeChannelEntry,
  outcome: CodeChannelOutcome,
): Promise<void> {
  if (entry.archivedAt) return;
  const { channelId } = entry;
  if (!(await step("claim", channelId, () => claimCodeChannelArchive(channelId)))) return;

  const summary = await step("summary", channelId, () =>
    client.chat.postMessage({ channel: channelId, text: t(SUMMARY_KEYS[outcome]) }),
  );
  await step("closeStatus", channelId, async () => closeChannelStatus(client, channelId));
  await step("contextBar", channelId, () =>
    setContextBar(client, channelId, archivedContextBar(entry.repo, entry.branch, entry.prUrl)),
  );
  await step("archive", channelId, () =>
    archiveCodeChannelConversation(client, channelId, summary?.ts),
  );
  await step("clearSteps", channelId, async () => clearCodeChannelSteps(channelId));

  const { originChannelId, originThreadTs } = entry;
  if (originChannelId && originThreadTs) {
    await step("origin", channelId, () =>
      client.chat.postMessage({
        channel: originChannelId,
        thread_ts: originThreadTs,
        text: t(ORIGIN_KEYS[outcome], { branch: entry.branch, channel: channelId }),
      }),
    );
  }
}

/** Archives the open code channel for `repo`/`branch`, when there is one. Never throws. */
export async function archiveCodeChannelForBranch(
  client: WebClient,
  repo: string,
  branch: string,
  outcome: CodeChannelOutcome,
): Promise<void> {
  const entry = await step("find", `${repo}/${branch}`, () => findOpenCodeChannel(repo, branch));
  if (entry) await archiveCodeChannel(client, entry, outcome);
}

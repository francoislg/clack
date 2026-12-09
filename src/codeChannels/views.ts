import { createHash } from "node:crypto";
import type { WebClient } from "@slack/web-api";
import { errorMessage } from "../errors.js";
import { t } from "../i18n/t.js";
import { logger } from "../logger.js";
import { getGitInstance } from "../repositories.js";
import { updateCodeChannel, type CodeChannelEntry } from "./registry.js";
import {
  setAgentResource,
  setCodeChannelView,
  type CodeChannelView,
  type ContextBarItem,
} from "./slackApi.js";

export const CONTEXT_BAR_ACTION_KEYS = {
  rebase: "rebase",
  reviews: "reviews",
  test: "test",
  start: "start",
  untest: "untest",
} as const;

/** Slack caps a context bar item's label at this many characters. */
export const MAX_CONTEXT_BAR_LABEL = 128;
/** Slack caps a diff view's content at this many bytes. */
const MAX_DIFF_BYTES = 1_000_000;
/** Slack's limit on a section block's text. */
const MAX_SECTION_CHARS = 3000;

function changeItem(repo: string, branch: string): ContextBarItem {
  const label = `${repo} · ${branch}`;
  return {
    key: "change",
    label:
      label.length > MAX_CONTEXT_BAR_LABEL
        ? `${label.slice(0, MAX_CONTEXT_BAR_LABEL - 1)}…`
        : label,
    icon: "branch",
  };
}

function prLinkItem(prUrl: string): ContextBarItem {
  return { key: "pr", label: t("codeChannels.bar_pr"), icon: "link", url: prUrl };
}

/**
 * The bar while no worker run is going: the change, and with a PR its link and actions. A
 * channel with no work session and no PR (`startWork`) also gets a Start work action.
 */
export function idleBar(
  repo: string,
  branch: string,
  prUrl?: string,
  options: { startWork?: boolean } = {},
): ContextBarItem[] {
  if (!prUrl && options.startWork) {
    return [
      changeItem(repo, branch),
      {
        key: CONTEXT_BAR_ACTION_KEYS.start,
        label: t("codeChannels.bar_start"),
        icon: "terminal",
        item_type: "action",
      },
    ];
  }
  if (!prUrl) return [changeItem(repo, branch)];
  return [
    changeItem(repo, branch),
    prLinkItem(prUrl),
    {
      key: CONTEXT_BAR_ACTION_KEYS.rebase,
      label: t("codeChannels.bar_rebase"),
      icon: "hierarchy",
      item_type: "action",
    },
    {
      key: CONTEXT_BAR_ACTION_KEYS.reviews,
      label: t("codeChannels.bar_reviews"),
      icon: "search",
      item_type: "action",
    },
    {
      key: CONTEXT_BAR_ACTION_KEYS.test,
      label: t("codeChannels.bar_record"),
      icon: "globe",
      item_type: "action",
    },
  ];
}

/**
 * The bar while a worker run is going: the change and its PR link, plus with `testToggle` an
 * action that queues (`"queue"`) or unqueues (`"unqueue"`) an automatic test run after it.
 */
export function runningBar(
  repo: string,
  branch: string,
  prUrl?: string,
  testToggle?: "queue" | "unqueue",
): ContextBarItem[] {
  const items = [changeItem(repo, branch), ...(prUrl ? [prLinkItem(prUrl)] : [])];
  if (testToggle === "queue") {
    items.push({
      key: CONTEXT_BAR_ACTION_KEYS.test,
      label: t("codeChannels.bar_queue_test"),
      icon: "globe",
      item_type: "action",
    });
  } else if (testToggle === "unqueue") {
    items.push({
      key: CONTEXT_BAR_ACTION_KEYS.untest,
      label: t("codeChannels.bar_unqueue_test"),
      icon: "globe",
      item_type: "action",
    });
  }
  return items;
}

export function archivedContextBar(repo: string, branch: string, prUrl?: string): ContextBarItem[] {
  return runningBar(repo, branch, prUrl);
}

export function planView(plan: string): CodeChannelView {
  return {
    type: "block_kit",
    view_key: "plan",
    name: "Plan",
    blocks: [
      { type: "header", text: { type: "plain_text", text: "Plan" } },
      { type: "section", text: { type: "mrkdwn", text: plan.slice(0, MAX_SECTION_CHARS) } },
    ],
  };
}

function byteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

/** Splits a unified diff into its `diff --git` file sections (any preamble stays with the first). */
function splitFileSections(diff: string): string[] {
  return diff.split(/(?=^diff --git )/m).filter((section) => section.length > 0);
}

/** Keeps whole file sections from the start so the diff plus a truncation note fits Slack's cap. */
function fitDiff(diff: string): string {
  if (byteLength(diff) <= MAX_DIFF_BYTES) return diff;
  const sections = splitFileSections(diff);
  const noteFor = (files: number): string =>
    `\n${t("codeChannels.diff_truncated", { files: String(files) })}\n`;
  const budget = MAX_DIFF_BYTES - byteLength(noteFor(sections.length));
  const kept: string[] = [];
  let total = 0;
  for (const section of sections) {
    const size = byteLength(section);
    if (total + size > budget) break;
    kept.push(section);
    total += size;
  }
  if (kept.length === 0) return `${t("codeChannels.diff_too_large")}\n`;
  return `${kept.join("")}${noteFor(kept.length)}`;
}

function hashContent(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

export async function refreshDiffView(
  client: WebClient,
  entry: CodeChannelEntry,
  opts: { worktreePath: string; baseBranch: string },
): Promise<void> {
  let diff: string;
  try {
    diff = await getGitInstance(opts.worktreePath).raw([
      "diff",
      `origin/${opts.baseBranch}...HEAD`,
    ]);
  } catch (err) {
    logger.warn(`Code channel diff failed for ${entry.channelId}: ${errorMessage(err)}`);
    return;
  }
  if (diff.trim().length === 0) return;
  const content = fitDiff(diff);
  const diffHash = hashContent(content);
  if (diffHash === entry.diffHash) return;
  const result = await setCodeChannelView(client, entry.channelId, {
    type: "diff",
    content,
    base_branch: opts.baseBranch,
    head_branch: entry.branch,
  });
  if (result.ok) await updateCodeChannel(entry.channelId, { diffHash });
}

export async function setPrStage(
  client: WebClient,
  entry: CodeChannelEntry,
  prUrl: string,
  prTitle?: string,
): Promise<void> {
  if (entry.prUrl === prUrl) return;
  await setAgentResource(client, entry.channelId, { url: prUrl, title: prTitle ?? "Pull request" });
  await updateCodeChannel(entry.channelId, { prUrl });
}

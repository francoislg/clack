import type { ContainerBlock, ContextBlock, KnownBlock, SectionBlock } from "@slack/types";
import type { ActiveWorker } from "../changes/activeState.js";
import { t } from "../i18n/t.js";
import { truncate } from "../text.js";
import type { WorkerPoolRepoSnapshot } from "../workers/index.js";
import type { HomeTabDeps } from "./homeTab.js";
import { slackDate, slackTime } from "./slackDate.js";

export type WorkersSectionDeps = Pick<
  HomeTabDeps,
  "getWorkerPoolSnapshot" | "getActiveWorkers" | "getActiveTesterRuns" | "getQueuedTesterRuns"
>;

const WORKER_STATUS_EMOJI: Record<string, string> = {
  // Pool worker states (reusable mode)
  idle: ":large_green_circle:",
  busy: ":hammer_and_wrench:",
  initializing: ":hourglass_flowing_sand:",
  quarantined: ":warning:",
  failed: ":x:",
  // Active change states (disposable mode + busy reusable)
  planning: ":thinking_face:",
  executing: ":hammer_and_wrench:",
  reviewing: ":eyes:",
  merging: ":rocket:",
  pr_created: ":white_check_mark:",
  cancelled: ":no_entry_sign:",
};

function emojiFor(status: string): string {
  return WORKER_STATUS_EMOJI[status] ?? ":hourglass:";
}

type WorkerCountKey =
  | "idle"
  | "busy"
  | "initializing"
  | "quarantined"
  | "failed"
  | "queued"
  | "active";

const COUNT_ORDER: readonly WorkerCountKey[] = [
  "idle",
  "busy",
  "initializing",
  "quarantined",
  "failed",
  "queued",
  "active",
];

// Slack caps a container subtitle at 150 characters.
const SUBTITLE_MAX = 150;
// Slack caps a container at 10 child blocks.
const MAX_CHILD_BLOCKS = 10;

export function formatWorkerCounts(counts: Partial<Record<WorkerCountKey, number>>): string {
  const parts = COUNT_ORDER.flatMap((key) => {
    const count = counts[key] ?? 0;
    return count > 0 ? [t(`home.workers.count_${key}`, { count })] : [];
  });
  return truncate(parts.join(" · "), SUBTITLE_MAX);
}

type ChildBlock = ContainerBlock["child_blocks"][number];

interface RepoLine {
  block: ChildBlock;
  urgent: boolean;
}

// Slack caps a modal at 100 blocks.
export const WORKERS_MODAL_MAX_BLOCKS = 100;

function capLines(repo: string, lines: RepoLine[]): ChildBlock[] {
  if (lines.length <= MAX_CHILD_BLOCKS) return lines.map((l) => l.block);
  const ordered = [...lines.filter((l) => l.urgent), ...lines.filter((l) => !l.urgent)];
  const kept = ordered.slice(0, MAX_CHILD_BLOCKS - 1).map((l) => l.block);
  const hiddenCount = ordered.length - kept.length;
  const more: SectionBlock = {
    type: "section",
    text: { type: "mrkdwn", text: t("home.workers.more_lines", { count: hiddenCount }) },
    accessory: {
      type: "button",
      text: { type: "plain_text", text: t("home.workers.view_all") },
      action_id: "clack_workers_view_all",
      value: repo,
    },
  };
  return [...kept, more];
}

function repoContainer(
  repo: string,
  counts: string,
  needsAttention: boolean,
  lines: RepoLine[],
): ContainerBlock {
  return {
    type: "container",
    rich_text_title: {
      type: "rich_text",
      elements: [
        {
          type: "rich_text_section",
          elements: [{ type: "text", text: repo, style: { bold: true } }],
        },
      ],
    },
    ...(counts ? { subtitle: { type: "mrkdwn" as const, text: counts } } : {}),
    width: "full",
    is_collapsible: true,
    default_collapsed: !needsAttention,
    child_blocks: capLines(repo, lines),
  };
}

function changeLine(w: ActiveWorker): SectionBlock {
  const statusLabel = w.status.charAt(0).toUpperCase() + w.status.slice(1);
  const threadLink = `https://slack.com/archives/${w.channel}/p${w.threadTs.replace(".", "")}`;
  let text = `${emojiFor(w.status)} *${w.description}*\n`;
  text += `${t("home.workers.status_line", { label: statusLabel })}\n`;
  text += `${t("home.workers.branch_line", { branch: w.branch })}\n`;
  text += `${t("home.workers.repo_line", { repo: w.repo })}\n`;
  const byLabel =
    w.userId === "auto-respond" ? t("home.workers.auto_respond_label") : `<@${w.userId}>`;
  text += `${t("home.workers.by_line", { by: byLabel })}\n`;
  text += t("home.workers.thread_line", { url: threadLink });
  if (w.prUrl) text += t("home.workers.pr_line", { url: w.prUrl });
  return { type: "section", text: { type: "mrkdwn", text } };
}

function disposableContainers(changes: ActiveWorker[]): ContainerBlock[] {
  const byRepo = new Map<string, ActiveWorker[]>();
  for (const w of changes) {
    const list = byRepo.get(w.repo);
    if (list) list.push(w);
    else byRepo.set(w.repo, [w]);
  }
  return Array.from(byRepo, ([repo, repoChanges]) => {
    const failed = repoChanges.filter((w) => w.status === "failed").length;
    const counts = formatWorkerCounts({ active: repoChanges.length - failed, failed });
    const lines = repoChanges.map((w) => ({ block: changeLine(w), urgent: w.status === "failed" }));
    return repoContainer(repo, counts, failed > 0, lines);
  });
}

function reusableLines(repo: WorkerPoolRepoSnapshot): RepoLine[] {
  const lines: RepoLine[] = [];

  if (repo.workers.length === 0) {
    lines.push({
      block: {
        type: "context",
        elements: [{ type: "mrkdwn", text: t("home.workers.no_workers_for_repo") }],
      },
      urgent: false,
    });
  }

  for (const w of repo.workers) {
    const branchLabel = w.currentBranch ?? t("home.workers.detached");
    const claimedLine = w.claimedBy ? t("home.workers.session_suffix", { id: w.claimedBy }) : "";
    const setupLine = w.setupComplete ? "" : t("home.workers.setup_incomplete_suffix");
    const text = t("home.workers.worker_line", {
      emoji: emojiFor(w.status),
      id: w.id,
      status: w.status,
      branch: branchLabel,
      claimed: claimedLine,
      setup: setupLine,
      when: slackDate(w.lastUsedAt),
    });
    const urgent = w.status === "quarantined" || w.status === "failed";

    if (w.status === "quarantined") {
      lines.push({
        block: {
          type: "section",
          text: { type: "mrkdwn", text },
          accessory: {
            type: "button",
            style: "danger",
            text: { type: "plain_text", text: t("home.workers.discard_restore"), emoji: true },
            action_id: "clack_clear_quarantine",
            value: `${repo.repo}/${w.id}`,
            confirm: {
              title: { type: "plain_text", text: t("home.workers.discard_title") },
              text: {
                type: "mrkdwn",
                text: t("home.workers.discard_text", { id: w.id }),
              },
              confirm: { type: "plain_text", text: t("home.workers.discard_confirm") },
              deny: { type: "plain_text", text: t("common.cancel") },
            },
          },
        },
        urgent,
      });
    } else {
      lines.push({ block: { type: "context", elements: [{ type: "mrkdwn", text }] }, urgent });
    }
  }

  for (const q of repo.queued) {
    lines.push({
      block: {
        type: "context",
        elements: [
          {
            type: "mrkdwn",
            text: t("home.workers.queued_entry", {
              branch: q.branch,
              session: q.sessionId,
              when: slackTime(q.enqueuedAt),
            }),
          },
        ],
      },
      urgent: false,
    });
  }

  return lines;
}

function reusableContainer(repo: WorkerPoolRepoSnapshot): ContainerBlock {
  const counts = formatWorkerCounts({
    idle: repo.idle,
    busy: repo.busy,
    initializing: repo.initializing,
    quarantined: repo.quarantined,
    failed: repo.failed,
    queued: repo.queueDepth,
  });
  const needsAttention = repo.quarantined > 0 || repo.failed > 0;
  return repoContainer(repo.repo, counts, needsAttention, reusableLines(repo));
}

function allRepoLines(deps: WorkersSectionDeps, repo: string): KnownBlock[] {
  const snapshot = deps.getWorkerPoolSnapshot();
  if (!snapshot.reusable) {
    return deps
      .getActiveWorkers()
      .filter((w) => w.repo === repo)
      .map(changeLine);
  }
  const entry = snapshot.byRepo.find((r) => r.repo === repo);
  return entry ? reusableLines(entry).map((l) => l.block) : [];
}

/**
 * Every line block for one repo, uncapped by the container limit, for the
 * "View all" modal. Past the modal's block limit, the last slot becomes a
 * "not shown" line. Returns `[]` for an unknown repo.
 */
export function buildRepoLines(deps: WorkersSectionDeps, repo: string): KnownBlock[] {
  const blocks = allRepoLines(deps, repo);
  if (blocks.length <= WORKERS_MODAL_MAX_BLOCKS) return blocks;
  const kept = blocks.slice(0, WORKERS_MODAL_MAX_BLOCKS - 1);
  const notShown: ContextBlock = {
    type: "context",
    elements: [
      { type: "mrkdwn", text: t("home.workers.not_shown", { count: blocks.length - kept.length }) },
    ],
  };
  return [...kept, notShown];
}

/**
 * Unified "Workers" section — shows physical pool state AND active change
 * sessions in one place, as one collapsible container per repo. A container
 * starts expanded when the repo needs attention (quarantined or failed).
 *
 * Disposable mode: one row per active change request (description, status,
 * branch, repo, requester, thread link, PR if any), grouped by repo.
 *
 * Reusable mode: per repo, one row per worker with id, status, branch,
 * last-used time, claimant session (if busy), and a "Discard & restore" button
 * when quarantined, then one row per queued request. Visible to all devs, but
 * quarantine buttons are admin-gated server-side.
 */
export function buildWorkersSection(deps: WorkersSectionDeps): KnownBlock[] {
  const snapshot = deps.getWorkerPoolSnapshot();
  const blocks: KnownBlock[] = [];

  blocks.push({
    type: "header",
    text: { type: "plain_text", text: t("home.workers.header"), emoji: true },
  });

  // Active and queued tester runs get a context line (e.g. "1 testing — my-repo `feature/x`,
  // 1 waiting — my-repo `feature/y` (#1)") in both pool modes, so an in-flight or waiting
  // QA session is visible at a glance.
  const testerRuns = deps.getActiveTesterRuns();
  const queuedTesterRuns = deps.getQueuedTesterRuns();
  if (testerRuns.length > 0 || queuedTesterRuns.length > 0) {
    const parts: string[] = [];
    if (testerRuns.length > 0) {
      const details = testerRuns
        .map(
          (run) =>
            `${run.repo} \`${run.branch}\` · ${t("homeTab.workers.tester_slot", { slot: run.slot })}`,
        )
        .join(", ");
      parts.push(
        `${t("homeTab.workers.testing_count", { count: testerRuns.length })} — ${details}`,
      );
    }
    if (queuedTesterRuns.length > 0) {
      const details = queuedTesterRuns
        .map(({ repo, branch, position }) =>
          t("homeTab.workers.tester_queued_entry", { repo, branch, position }),
        )
        .join(", ");
      parts.push(t("homeTab.workers.tester_queued", { count: queuedTesterRuns.length, details }));
    }
    blocks.push({
      type: "context",
      elements: [{ type: "mrkdwn", text: `🎬 ${parts.join("; ")}` }],
    });
  }

  if (!snapshot.reusable) {
    const activeChanges = deps.getActiveWorkers();
    if (activeChanges.length === 0) {
      blocks.push({
        type: "section",
        text: { type: "mrkdwn", text: t("home.workers.no_active_changes") },
      });
    } else {
      blocks.push(...disposableContainers(activeChanges));
    }
    blocks.push({ type: "divider" });
    return blocks;
  }

  if (snapshot.byRepo.length === 0) {
    blocks.push({
      type: "section",
      text: { type: "mrkdwn", text: t("home.workers.no_workers_yet") },
    });
  } else {
    blocks.push(...snapshot.byRepo.map(reusableContainer));
  }

  blocks.push({ type: "divider" });
  return blocks;
}

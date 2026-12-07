import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { QueryToolContext } from "../types.js";
import { textResult, errorResult } from "../helpers.js";
import { slackRequesterClient } from "../slackRequester.js";
import { dateKeysInTimezone } from "../../dateKeys.js";
import { DEFAULT_BACKUP_TIMEZONE } from "../../config.js";
import {
  CODE_CHANNEL_OUTCOMES,
  type CodeChannelEntry,
  type CodeChannelOutcome,
} from "../../codeChannels/registry.js";
import type { listArchivedCodeChannels } from "../../codeChannels/registry.js";
import type { filterVisibleCodeChannels } from "../../codeChannels/visible.js";
import type { ClosedPrLookup, readClosedChannelPr } from "../../codeChannels/closedPr.js";

export interface FindClosedCodeChannelsDeps {
  listArchivedCodeChannels: typeof listArchivedCodeChannels;
  filterVisibleCodeChannels: typeof filterVisibleCodeChannels;
  readClosedChannelPr: typeof readClosedChannelPr;
}

const MAX_RESULTS = 50;
const MAX_RANGE_DAYS = 31;
const DAY_MS = 86_400_000;

const DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

function isRealDate(day: string): boolean {
  const date = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day;
}

/** The inclusive local-day range the arguments ask for, or why they don't name one. */
export function resolveDayRange(
  args: { on?: string; from?: string; to?: string },
  today: string,
): { from: string; to: string } | { error: string } {
  if (args.on !== undefined && (args.from !== undefined || args.to !== undefined)) {
    return { error: "Give either on, or from (with an optional to), not both." };
  }
  let from: string;
  let to: string;
  if (args.on !== undefined) {
    from = args.on;
    to = args.on;
  } else if (args.from !== undefined) {
    from = args.from;
    to = args.to ?? today;
  } else {
    return { error: "Give a day (on) or a range (from, optional to)." };
  }
  for (const day of [from, to]) {
    if (!isRealDate(day)) return { error: `${day} is not a valid date.` };
  }
  if (from > to) return { error: "from must not be after to." };
  if ((Date.parse(to) - Date.parse(from)) / DAY_MS + 1 > MAX_RANGE_DAYS) {
    return { error: "A range spans at most 31 days." };
  }
  return { from, to };
}

function isOutcome(value: string | undefined): value is CodeChannelOutcome {
  return CODE_CHANNEL_OUTCOMES.some((outcome) => outcome === value);
}

function closedChannelView(entry: CodeChannelEntry, pr: ClosedPrLookup) {
  return {
    repo: entry.repo,
    branch: entry.branch,
    channelId: entry.channelId,
    owner: entry.requesterId ?? "unknown",
    sessionId: entry.frontSessionId,
    openedAt: entry.createdAt,
    closedAt: entry.archivedAt,
    outcome: isOutcome(entry.archivedOutcome) ? entry.archivedOutcome : "unknown",
    pr,
  };
}

export function createFindClosedCodeChannelsTool(
  ctx: QueryToolContext,
  deps: FindClosedCodeChannelsDeps,
) {
  return tool(
    "find_closed_code_channels",
    'Find the archived (closed) code channels the requester can see that closed on a local day (`on`) or within an inclusive range of up to 31 days (`from`, optional `to`, default today), in the configured local timezone. Each result has the repository, branch, channel id, owner (Slack user id or "unknown"), sessionId (the channel\'s front session; pass it to find_session_transcript), openedAt, closedAt, outcome (merged, closed, discarded, done, or unknown) and pr (url, number, title, state, mergedAt, closedAt; null when the channel never had a PR, "unknown" when GitHub can\'t tell). Newest first, at most 50; truncated is true when more matched. A PR merged outside Clack is archived when the completion monitor next polls, so a merge just before midnight can land on the next day: when tracing merges near a day boundary, widen the range by a day and check pr.mergedAt.',
    {
      on: DAY.optional().describe("One local day, YYYY-MM-DD"),
      from: DAY.optional().describe("First local day of a range, YYYY-MM-DD"),
      to: DAY.optional().describe("Last local day of the range, YYYY-MM-DD (default: today)"),
      repo: z.string().optional().describe("Only channels on this repository"),
      branch: z.string().optional().describe("Only channels on this branch"),
    },
    async (args) => {
      const requester = slackRequesterClient(
        ctx,
        "Closed code channels can only be searched for a Slack user.",
      );
      if ("refused" in requester) return requester.refused;
      const client = requester.client;
      const tz = ctx.config.backup?.timezone ?? DEFAULT_BACKUP_TIMEZONE;
      const range = resolveDayRange(args, dateKeysInTimezone(new Date(), tz).ymd);
      if ("error" in range) return errorResult(range.error);
      const { from, to } = range;

      const matches = (await deps.listArchivedCodeChannels())
        .filter((entry) => {
          if (entry.archivedAt === undefined) return false;
          const day = dateKeysInTimezone(new Date(entry.archivedAt), tz).ymd;
          if (day < from || day > to) return false;
          if (args.repo !== undefined && entry.repo !== args.repo) return false;
          if (args.branch !== undefined && entry.branch !== args.branch) return false;
          return true;
        })
        .sort((a, b) => Date.parse(b.archivedAt ?? "") - Date.parse(a.archivedAt ?? ""));

      const visible = await deps.filterVisibleCodeChannels(ctx, client, matches);
      const truncated = visible.length > MAX_RESULTS;
      const shown = visible.slice(0, MAX_RESULTS);
      const channels = await Promise.all(
        shown.map(async (entry) =>
          closedChannelView(entry, await deps.readClosedChannelPr(entry, ctx.config)),
        ),
      );
      return textResult({ from, to, timezone: tz, channels, truncated });
    },
  );
}

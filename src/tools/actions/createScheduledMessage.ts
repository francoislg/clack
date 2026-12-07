import { z } from "zod";
import { SETTABLE_ATTENTION_LEVELS } from "../../sessions.js";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { CronExpressionParser } from "cron-parser";
import type { QueryToolContext } from "../types.js";
import { textResult, errorResult } from "../helpers.js";
import { resolveChannelId } from "../../slack/channelResolver.js";
import {
  ACCESS_DENIED_MESSAGE,
  accessRequestFrom,
  checkConversationAccess,
} from "../../slack/requesterAccess.js";
import {
  createJob,
  MAX_JITTER_MINUTES,
  MAX_REPLAY_WINDOW_MINUTES,
  type CronJob,
} from "../../cronJobs.js";
import { defaultReplayWindowMinutes } from "../../replayWindowDefault.js";
import { slackGrant } from "../../accessGrants.js";
import { isValidTimezone } from "../../timezone.js";
import { logger } from "../../logger.js";
import { errorMessage } from "../../errors.js";
import { humanReadableSchedule } from "../../cronFormatter.js";
import { validateRequiredToolNames, formatRequiredToolNameError } from "../toolNameValidator.js";
import { collectKnownTopics, validateTopicNames } from "./topicValidation.js";
import { RESPONSE_RENDERING_TOPIC } from "../../claude/builtinTopics.js";

export interface CreateScheduledMessageDeps {
  createJob: (params: Parameters<typeof createJob>[0]) => Promise<CronJob>;
  collectKnownTopics: typeof collectKnownTopics;
  validateTopicNames: typeof validateTopicNames;
}

export const defaultCreateScheduledMessageDeps: CreateScheduledMessageDeps = {
  createJob,
  collectKnownTopics,
  validateTopicNames,
};

export function createCreateScheduledMessageTool(
  ctx: QueryToolContext,
  deps: CreateScheduledMessageDeps = defaultCreateScheduledMessageDeps,
) {
  return tool(
    "create_scheduled_message",
    "Create a scheduled message that runs on a recurring schedule. " +
      "Use this when the user asks to schedule recurring messages or one-time future messages. " +
      "If the user's request is ambiguous (e.g., 'send this regularly' without specifying when), " +
      "ask clarifying questions first before calling this tool. " +
      "All five schedule fields (`minute`, `hour`, `dayOfMonth`, `month`, `dayOfWeek`) accept " +
      "full cron syntax as strings: specific values ('9'), lists ('9,13'), ranges ('9-17'), " +
      "steps ('*/15'), or '*' for every. `minute`/`hour` are interpreted in the user's LOCAL " +
      "`timezone` — do NOT convert to UTC. For a one-off time like '11:30 AM', pass hour: '11', " +
      "minute: '30'. For 'every hour on the half-hour', pass hour: '*', minute: '30'. " +
      "Provide a prompt describing what Claude should do each time the schedule fires. " +
      "IMPORTANT: The prompt should only describe WHAT to do, not HOW to deliver the result. " +
      "The scheduler automatically handles delivery via submit_response — do NOT include " +
      "instructions about submit_response, post_to, or how to post the message in the prompt. " +
      "ALWAYS provide a short, descriptive `name` (3-6 words) summarizing what the schedule " +
      "does — this name is surfaced in the Home Tab and in task cards so users can tell " +
      "schedules apart at a glance. If the user didn't suggest one, invent something concise " +
      "from the prompt (e.g. 'Morning PR roundup', 'Weekly metrics digest'). " +
      "When reporting back to the user, quote the `schedule` field from the tool result verbatim " +
      "(e.g. 'Every day at 11:30 AM EDT') — do not recompute or rephrase it.",
    {
      name: z
        .string()
        .min(1)
        .max(80)
        .describe(
          "Short, descriptive label for the schedule (1-80 characters). Surfaced in the " +
            "Home Tab schedule rows and in tool-call task cards so users can tell schedules " +
            "apart at a glance. Aim for 3-6 words summarizing what the schedule does — e.g. " +
            "'Morning PR roundup', 'Weekly metrics digest', 'Daily standup reminder'. " +
            "Required: invent one from the prompt when the user has not suggested one.",
        ),
      channel: z
        .string()
        .describe(
          "Channel name (e.g. '#ops' or 'ops'), channel ID (e.g. 'C0123ABCDEF'), " +
            "DM channel ID (e.g. 'D0123ABCDEF'), or your own user ID to DM yourself " +
            "(e.g. 'U0123ABCDEF'). Third-party user IDs are not allowed.",
        ),
      minute: z
        .string()
        .describe(
          "Cron minute field in the user's local timezone (NOT UTC). Accepts any cron syntax: " +
            "a specific minute ('0', '30'), a list ('0,30'), a range ('0-15'), a step ('*/15' = " +
            "every 15 minutes), or '*' for every minute. For a specific time like '11:30 AM', " +
            "pass '30'.",
        ),
      hour: z
        .string()
        .describe(
          "Cron hour field in the user's local timezone (NOT UTC). Accepts any cron syntax: a " +
            "specific hour ('9', '15'), a list ('9,13,17'), a range ('9-17'), a step ('*/2' = " +
            "every 2 hours), or '*' for every hour. For a specific time like '11:30 AM', pass " +
            "'11'. For '3pm', pass '15'. For hourly, pass '*'.",
        ),
      dayOfMonth: z
        .string()
        .describe(
          "Cron day-of-month field: '*' for every day, '1' for the 1st, '1,15' for 1st and 15th, etc.",
        ),
      month: z
        .string()
        .describe(
          "Cron month field: '*' for every month, '1' for January, '1-6' for Jan-Jun, etc.",
        ),
      dayOfWeek: z
        .string()
        .describe(
          "Cron day-of-week field: '*' for every day, '1-5' for Mon-Fri (weekdays), " +
            "'1' for Mondays, '0,6' for weekends (Sun, Sat).",
        ),
      timezone: z
        .string()
        .describe(
          "IANA timezone name the hour/minute are expressed in (e.g. 'America/New_York', " +
            "'Europe/London', 'UTC'). Pass the user's local timezone — shown in the system " +
            "prompt as USER TIMEZONE — unless they explicitly asked for a different zone.",
        ),
      prompt: z
        .string()
        .describe("What Claude should do each time (e.g. 'Summarize today's merged PRs')"),
      oneShot: z
        .boolean()
        .optional()
        .describe("If true, the scheduled message fires once and is automatically deleted."),
      jitterMinutes: z
        .number()
        .int()
        .min(0)
        .max(MAX_JITTER_MINUTES)
        .optional()
        .describe(
          "Optional forward jitter. Spreads each fire by a deterministic random offset of up to " +
            "this many minutes past the scheduled time, so a recurring post doesn't always land " +
            "exactly on the clock tick. The cron expression itself is never changed. Omit or 0 = " +
            `fire precisely on schedule (today's behavior). Max ${MAX_JITTER_MINUTES}; keep it below ` +
            "the cron's inter-fire gap.",
        ),
      replayWindowMinutes: z
        .number()
        .int()
        .min(0)
        .max(MAX_REPLAY_WINDOW_MINUTES)
        .optional()
        .describe(
          "Optional replay window in minutes. When a run is missed (e.g. while the bot was " +
            "offline), it still runs on restart if the restart comes within this many minutes " +
            "of the missed time. 0 = never replay a missed run. Omit to use a default derived " +
            "from the schedule's cadence (half the gap between runs, at most 360). " +
            `Max ${MAX_REPLAY_WINDOW_MINUTES}.`,
        ),
      requiredTools: z
        .array(z.string())
        .optional()
        .describe(
          "Fully-qualified MCP tool names (e.g. 'mcp__trivia__submit_answers') that MUST be " +
            "called during this run before the final response is delivered. If any listed tool " +
            "is not called, submit_response returns an error and Claude retries. Use when a " +
            "scheduled job has a required side-effect (like submitting answers). " +
            "Omit for normal jobs.",
        ),
      plugin: z
        .string()
        .optional()
        .describe(
          "Name of a loaded Clack plugin this scheduled job is associated with (e.g. 'trivia'). " +
            "When set, the plugin's declared scheduled-run default required tools are " +
            "automatically unioned with `requiredTools` at trigger time. Use this for " +
            "plugin-driven jobs (e.g. trivia) instead of listing the plugin's tools manually.",
        ),
      skipConditions: z
        .string()
        .optional()
        .describe(
          "Free-form operator-supplied conditions under which this run should skip posting. " +
            "When set, Claude evaluates these before doing anything else at each run and may " +
            "call `submit_response` with `skip_response: true` to decline delivery. Useful when " +
            "the scheduled task's relevance depends on external state (e.g., 'Skip if no PRs " +
            "were merged in the last 24 hours.'). Written in plain language; evaluated by Claude.",
        ),
      submitResponseMode: z
        .enum(["always", "optional", "skipped"])
        .optional()
        .describe(
          "Declarative override of how `submit_response` behaves for this run. " +
            '`"always"` (default-equivalent): the run must deliver a response — no skip. ' +
            '`"optional"`: the run may decline via `submit_response({ skip_response: true })`. ' +
            '`"skipped"`: the run MUST decline — `submit_response` accepts ONLY `{ skip_response: true }` ' +
            'and rejects every other field. Use `"skipped"` when the run\'s actual deliverable is produced ' +
            "by another required tool (e.g. a plugin's posting tool) and `submit_response` is purely " +
            "a run terminator. Omit to let today's auto-derivation rules apply.",
        ),
      attentionLevel: z
        .enum(SETTABLE_ATTENTION_LEVELS)
        .optional()
        .describe(
          "How eagerly Clack auto-follows the thread created when this scheduled message posts " +
            'and someone replies. "always" replies to every reply (no relevance check), "high"/' +
            '"medium"/"low" lean progressively less toward replying. Omit for the "medium" default.',
        ),
      attached_topics: z
        .array(z.string())
        .optional()
        .describe(
          "Topic names to pre-attach when this job fires (loads each topic's instruction files " +
            "into the run's system prompt — e.g. 'response-rendering' for Slack rendering " +
            "guidance). A topic that names an integration from the AVAILABLE INTEGRATIONS " +
            "catalog also loads that integration's MCP server with the run, so its tools are " +
            "ready without attach_integration — list every integration the job uses on each " +
            "fire. Omit to default to ['response-rendering'] so the scheduled post keeps " +
            "rich-output quality. Pass [] for a lean run that needs no rendering guidance " +
            "(e.g. one whose deliverable is produced by other tools).",
        ),
      editable_by_anyone: z
        .boolean()
        .optional()
        .describe(
          "Mark the schedule as Shared: anyone can edit, disable/re-enable, and run it (deleting it " +
            "and changing this flag stay with you and admins). Default false.",
        ),
      creator_only_run: z
        .boolean()
        .optional()
        .describe(
          "Only you can run this schedule now: nobody else, admins included, can trigger it on " +
            "demand; scheduled fires and edits are unaffected. Default false.",
        ),
    },
    async (args) => {
      if (!ctx.slackClient) {
        return errorResult("Scheduling requires a Slack connection");
      }

      const cronExpression = `${args.minute} ${args.hour} ${args.dayOfMonth} ${args.month} ${args.dayOfWeek}`;

      try {
        CronExpressionParser.parse(cronExpression);
      } catch (error) {
        return errorResult(
          `Invalid schedule fields (built cron "${cronExpression}"): ${errorMessage(error)}. ` +
            "All five fields accept standard cron syntax (use '*' for every, '*/N' for steps, " +
            "'A,B' for lists, 'A-B' for ranges).",
        );
      }

      if (!isValidTimezone(args.timezone)) {
        return errorResult(
          `Invalid timezone "${args.timezone}". Pass an IANA name like "America/New_York" or "UTC".`,
        );
      }

      // Validate requiredTools names against known clack core tools and loaded plugins.
      if (args.requiredTools && args.requiredTools.length > 0) {
        const err = formatRequiredToolNameError(validateRequiredToolNames(args.requiredTools));
        if (err) return errorResult(err);
      }

      const attachedTopics = args.attached_topics ?? [RESPONSE_RENDERING_TOPIC];
      if (attachedTopics.length > 0) {
        const topicErr = deps.validateTopicNames(
          attachedTopics,
          deps.collectKnownTopics(ctx.mcpManager?.knownNames()),
        );
        if (topicErr) return errorResult(topicErr);
      }

      // Resolve channel
      const resolved = await resolveChannelId(
        { client: ctx.slackClient, userId: ctx.userId },
        args.channel,
      );
      if (!resolved.ok) return errorResult(resolved.error);
      const channelId = resolved.channelId;

      if (args.editable_by_anyone && channelId.startsWith("D")) {
        return errorResult("DM-targeted schedules cannot be shared.");
      }

      const access = await checkConversationAccess(
        accessRequestFrom({ ...ctx, slackClient: ctx.slackClient }),
        channelId,
      );
      if (!access.allowed) return errorResult(ACCESS_DENIED_MESSAGE);

      try {
        const job = await deps.createJob({
          name: args.name,
          cronExpression,
          channel: channelId,
          prompt: args.prompt,
          createdBy: ctx.userId,
          timezone: args.timezone,
          oneShot: args.oneShot,
          jitterMinutes: args.jitterMinutes,
          replayWindowMinutes:
            args.replayWindowMinutes ??
            defaultReplayWindowMinutes(cronExpression, args.timezone, args.oneShot ?? false),
          requiredTools: args.requiredTools,
          plugin: args.plugin,
          skipConditions: args.skipConditions,
          submitResponseMode: args.submitResponseMode,
          attentionLevel: args.attentionLevel,
          attachedTopics,
          accessGrants: [slackGrant("slackConversation", channelId, ctx.userId)],
          editableByAnyone: args.editable_by_anyone,
          creatorOnlyRun: args.creator_only_run,
        });

        const schedule = humanReadableSchedule(cronExpression, args.timezone);
        const nextRun = getNextRun(cronExpression, args.timezone);

        return textResult({
          ok: true,
          id: job.id,
          name: args.name,
          channel: channelId,
          schedule,
          nextRun,
          type: "dynamic",
          oneShot: args.oneShot ?? false,
          ...(args.submitResponseMode ? { submitResponseMode: args.submitResponseMode } : {}),
          ...(attachedTopics.length > 0 ? { attachedTopics } : {}),
          ...(args.editable_by_anyone ? { editableByAnyone: args.editable_by_anyone } : {}),
          ...(args.creator_only_run ? { creatorOnlyRun: true } : {}),
        });
      } catch (error) {
        logger.error("Failed to create scheduled message:", error);
        return errorResult(`Failed to create scheduled message: ${errorMessage(error)}`);
      }
    },
  );
}

function getNextRun(cronExpression: string, timezone: string): string {
  try {
    const interval = CronExpressionParser.parse(cronExpression, {
      tz: timezone,
    });
    return interval.next().toDate().toISOString();
  } catch {
    return "unknown";
  }
}

import { z } from "zod";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import type { ClackSdk } from "../../../plugins-sdk/sdk.js";
import { errorResult, textResult } from "../../../plugins-sdk/sdk.js";
import { idlerConfigSchema, loadConfig, saveConfig, WORK_EVERY_MINUTES_VALUES } from "../config.js";
import { idlerSlotSchema, UNIT_STAGES } from "../slice.js";
import { loadLedger } from "../ledger.js";
import type { TtlDays } from "../lifecycle.js";
import type { IdlerConfig, IdlerModels } from "../types.js";

const SLACK_CHANNEL_ID = /^[CGD][A-Z0-9]+$/;

export function createSetConfigTool(sdk: ClackSdk) {
  return tool(
    "set_idler_config",
    "Patch idler runtime settings. Only the fields you pass change; others are kept. Validated before saving; hot-reloads on the next fire.",
    {
      enabled: z.boolean().optional(),
      reportingChannel: z.string().optional().describe("Channel ID for any idler Slack output"),
      tickUpdates: z
        .enum(["none", "optional"])
        .optional()
        .describe(
          "Per-tick work-fire output. 'none' (default): silent per fire — still implements, just posts nothing. 'optional': posts progress when it acts.",
        ),
      summary: z.boolean().optional().describe("Whether the morning digest fires. Default true."),
      summaryHour: z
        .number()
        .int()
        .min(0)
        .max(23)
        .optional()
        .describe("Hour [0..23] the morning digest fires; defaults to 9 (AM)"),
      maxActionsPerFire: z.number().int().min(1).max(20).optional(),
      maxActionsPerNight: z.number().int().min(1).max(100).optional(),
      syncEveryHours: z
        .number()
        .int()
        .min(1)
        .max(12)
        .optional()
        .describe(
          "Sync cadence in hours (1 = hourly, default 2). The fire just before the work window opens is always kept.",
        ),
      workEveryMinutes: z
        .number()
        .int()
        .min(5)
        .max(60)
        .optional()
        .describe(
          `Minutes between work fires inside the work window. Must be a divisor of 60 in [5, 60] (${WORK_EVERY_MINUTES_VALUES.join(", ")}); default 30. Lower = more fires = higher token cost.`,
        ),
      stopAfterEmptyRounds: z
        .number()
        .int()
        .min(0)
        .max(10)
        .optional()
        .describe("Consecutive empty work fires before the night breaker trips; 0 disables it."),
      trackerSource: z.boolean().optional().describe("Enable/disable the external-tracker source"),
      ownPrsSource: z.boolean().optional().describe("Enable/disable the own-PRs source"),
      codeChannelsSource: z
        .boolean()
        .optional()
        .describe("Enable/disable following code channels (Night Shift)"),
      ttlDays: z
        .object({
          candidate: z.number().int().min(1).max(90).optional(),
          idler: z.number().int().min(1).max(90).optional(),
          human: z.number().int().min(1).max(90).optional(),
        })
        .optional()
        .describe(
          "Days a unit may sit in each stage (candidate / idler / human) without progress before it closes automatically (1–90; defaults 7 / 7 / 14). Only the stages you pass change.",
        ),
      models: z
        .object({
          lightSync: z.string().optional(),
          deepSync: z.string().optional(),
          discovery: z.string().optional(),
          work: z.string().optional(),
          summary: z.string().optional(),
        })
        .optional()
        .describe(
          'Claude model id per fire type (e.g. a cheaper model for lightSync). Only the fire types you pass change; pass "" to go back to the deployment default.',
        ),
    },
    async (args) => {
      const config = await loadConfig(sdk);
      const ttlPatch: Partial<TtlDays> = {};
      for (const stage of UNIT_STAGES) {
        const days = args.ttlDays?.[stage];
        if (days !== undefined) ttlPatch[stage] = days;
      }
      const next = {
        ...config,
        enabled: args.enabled ?? config.enabled,
        reporting: {
          ...config.reporting,
          channel: args.reportingChannel ?? config.reporting.channel,
          tickUpdates: args.tickUpdates ?? config.reporting.tickUpdates,
          summary: args.summary ?? config.reporting.summary,
          summaryHour: args.summaryHour ?? config.reporting.summaryHour,
        },
        maxActionsPerFire: args.maxActionsPerFire ?? config.maxActionsPerFire,
        maxActionsPerNight: args.maxActionsPerNight ?? config.maxActionsPerNight,
        stopAfterEmptyRounds: args.stopAfterEmptyRounds ?? config.stopAfterEmptyRounds,
        syncEveryHours: args.syncEveryHours ?? config.syncEveryHours,
        workEveryMinutes: args.workEveryMinutes ?? config.workEveryMinutes,
        ttlDays: { ...config.ttlDays, ...ttlPatch },
        models: mergeModels(config.models, args.models),
        sources: {
          ...config.sources,
          tracker: args.trackerSource ?? config.sources.tracker,
          ownPrs: args.ownPrsSource ?? config.sources.ownPrs,
          codeChannels: args.codeChannelsSource ?? config.sources.codeChannels,
        },
      };
      const parsed = idlerConfigSchema.safeParse(next);
      if (!parsed.success) {
        return errorResult(sdk.t("validation_failed", { message: String(parsed.error) }));
      }
      await saveConfig(sdk, next);
      const key =
        args.enabled === true
          ? "idler_enabled"
          : args.enabled === false
            ? "idler_disabled"
            : "config_updated";
      return textResult({ ok: true, message: sdk.t(key) });
    },
  );
}

export function createSetWorkHoursTool(sdk: ClackSdk) {
  return tool(
    "set_idler_work_hours",
    "Set the idler's work window — when it makes autonomous progress. It fires INSIDE this window. Use start > end for an overnight window (e.g. start 18, end 9 = 6 PM–9 AM); end is exclusive. Outside this window (unless an explicit sync window is set) sync runs in two tiers: a light triage-only fire every syncEveryHours hours (default 2), plus one deep full-maintenance fire in the hour just before the work window opens.",
    {
      start: z.number().int().min(0).max(23),
      end: z.number().int().min(1).max(24),
      tz: z.string().describe("IANA timezone, e.g. America/New_York"),
      days: z.array(z.number().int().min(0).max(6)).min(1).describe("Work days (0=Sun)"),
    },
    async (args) => {
      const config = await loadConfig(sdk);
      const next = {
        ...config,
        workHours: { start: args.start, end: args.end, tz: args.tz, days: args.days },
      };
      const parsed = idlerConfigSchema.safeParse(next);
      if (!parsed.success) {
        return errorResult(sdk.t("validation_failed", { message: String(parsed.error) }));
      }
      await saveConfig(sdk, next);
      return textResult({ ok: true, message: sdk.t("config_updated") });
    },
  );
}

export function createSetSyncHoursTool(sdk: ClackSdk) {
  return tool(
    "set_idler_sync_hours",
    "Set the idler's sync (ledger-priming) window — read-only fires run INSIDE it: a light triage-only fire every syncEveryHours hours plus one deep full-maintenance fire in the window's last hour. Pass clear: true to remove it, so sync is derived automatically as the complement of the work window. tz/days default to the work window's when omitted.",
    {
      start: z.number().int().min(0).max(23).optional(),
      end: z.number().int().min(1).max(24).optional(),
      tz: z.string().optional().describe("IANA timezone; defaults to the work window's tz"),
      days: z
        .array(z.number().int().min(0).max(6))
        .min(1)
        .optional()
        .describe("Sync days (0=Sun); defaults to the work window's days"),
      clear: z.boolean().optional().describe("Remove syncHours so it's derived from workHours"),
    },
    async (args) => {
      const config = await loadConfig(sdk);
      let next: IdlerConfig;
      if (args.clear) {
        const { syncHours: _omit, ...rest } = config;
        next = rest;
      } else {
        if (args.start === undefined || args.end === undefined) {
          return errorResult("Provide both start and end, or pass clear: true.");
        }
        next = {
          ...config,
          syncHours: {
            start: args.start,
            end: args.end,
            tz: args.tz ?? config.workHours.tz,
            days: args.days ?? config.workHours.days,
          },
        };
      }
      const parsed = idlerConfigSchema.safeParse(next);
      if (!parsed.success) {
        return errorResult(sdk.t("validation_failed", { message: String(parsed.error) }));
      }
      await saveConfig(sdk, next);
      return textResult({ ok: true, message: sdk.t("config_updated") });
    },
  );
}

export function createAddRepoTool(sdk: ClackSdk) {
  return tool(
    "add_idler_repo",
    "Add a repository to the idler allowlist. The idler acts ONLY on allowlisted repos.",
    { repo: z.string().min(1).describe("Repository name as configured in Clack") },
    async (args) => {
      const config = await loadConfig(sdk);
      if (config.repoAllowlist.includes(args.repo)) {
        return textResult({ ok: true, message: sdk.t("repo_added", { repo: args.repo }) });
      }
      await saveConfig(sdk, { ...config, repoAllowlist: [...config.repoAllowlist, args.repo] });
      return textResult({ ok: true, message: sdk.t("repo_added", { repo: args.repo }) });
    },
  );
}

export function createRemoveRepoTool(sdk: ClackSdk) {
  return tool(
    "remove_idler_repo",
    "Remove a repository from the idler allowlist.",
    { repo: z.string().min(1) },
    async (args) => {
      const config = await loadConfig(sdk);
      if (!config.repoAllowlist.includes(args.repo)) {
        return errorResult(sdk.t("repo_not_found", { repo: args.repo }));
      }
      const repoAllowlist = config.repoAllowlist.filter((r) => r !== args.repo);
      await saveConfig(sdk, { ...config, repoAllowlist });
      return textResult({ ok: true, message: sdk.t("repo_removed", { repo: args.repo }) });
    },
  );
}

export function createAddChannelTool(sdk: ClackSdk) {
  return tool(
    "add_idler_channel",
    "Add a Slack channel to the idler's discovery list (incl. bot-alert channels like #sentry-alerts).",
    { id: z.string().regex(SLACK_CHANNEL_ID, "channel ID must be C…/G…/D…") },
    async (args) => {
      const config = await loadConfig(sdk);
      if (config.sources.channels.includes(args.id)) {
        return textResult({ ok: true, message: sdk.t("channel_added", { id: args.id }) });
      }
      const channels = [...config.sources.channels, args.id];
      await saveConfig(sdk, { ...config, sources: { ...config.sources, channels } });
      return textResult({ ok: true, message: sdk.t("channel_added", { id: args.id }) });
    },
  );
}

export function createRemoveChannelTool(sdk: ClackSdk) {
  return tool(
    "remove_idler_channel",
    "Remove a Slack channel from the idler's discovery list.",
    { id: z.string() },
    async (args) => {
      const config = await loadConfig(sdk);
      if (!config.sources.channels.includes(args.id)) {
        return errorResult(sdk.t("channel_not_found", { id: args.id }));
      }
      const channels = config.sources.channels.filter((c) => c !== args.id);
      await saveConfig(sdk, { ...config, sources: { ...config.sources, channels } });
      return textResult({ ok: true, message: sdk.t("channel_removed", { id: args.id }) });
    },
  );
}

export function createViewIdeasTool(sdk: ClackSdk) {
  return tool(
    "view_idler_ideas",
    "View idler work units (memory entries carrying an idler slice), filtered and paged so one call stays small. Returns `total` matching units and one page (default 50, max 200), open units by priority first, then closed ones.",
    {
      stage: z.enum(UNIT_STAGES).optional().describe("Only open units in this stage"),
      open: z.boolean().optional().describe("Only open (true) or closed (false) units"),
      idPrefix: z.string().optional().describe("Only units whose id starts with this prefix"),
      limit: z.number().int().min(1).max(200).optional().describe("Page size (default 50)"),
      offset: z.number().int().min(0).optional().describe("Units to skip (default 0)"),
    },
    async (args) => {
      const limit = args.limit ?? 50;
      const offset = args.offset ?? 0;
      const matching = (await loadLedger(sdk))
        .filter(({ entry, slot, view }) => {
          if (args.stage !== undefined && !(slot.open && view.stage === args.stage)) return false;
          if (args.open !== undefined && slot.open !== args.open) return false;
          if (args.idPrefix !== undefined && !entry.id.startsWith(args.idPrefix)) return false;
          return true;
        })
        .sort((a, b) => {
          if (a.slot.open !== b.slot.open) return a.slot.open ? -1 : 1;
          if (a.slot.open && a.slot.priority !== b.slot.priority) {
            return b.slot.priority - a.slot.priority;
          }
          return a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0;
        });
      const ideas = matching.slice(offset, offset + limit).map(({ entry, slot, view }) => ({
        id: entry.id,
        what: entry.what,
        open: slot.open,
        stage: slot.open ? view.stage : null,
        priority: slot.priority,
        progressAt: view.progressAt,
        whereWeAre: slot.whereWeAre,
        ...(slot.closedReason ? { closedReason: slot.closedReason } : {}),
      }));
      return textResult({ total: matching.length, offset, count: ideas.length, ideas });
    },
  );
}

export function createClearIdeaTool(sdk: ClackSdk) {
  return tool(
    "clear_idler_idea",
    "Mark an idler work unit for cleanup by its memory id: closes it and sets its relevance horizon to now, so the next daily memory review prunes it. Deletion is owned by the review, not done inline — this keeps a brief window to resurrect the unit if work resumes.",
    { key: z.string() },
    async (args) => {
      const existing = await sdk.memory.get(args.key);
      if (!existing) {
        return errorResult(sdk.t("idea_not_found", { key: args.key }));
      }
      await sdk.memory.remember({
        id: args.key,
        staleAfter: { date: new Date().toISOString(), reason: "cleared by admin" },
      });
      await sdk.memory.data(idlerSlotSchema).merge(args.key, { open: false });
      return textResult({ ok: true, message: sdk.t("idea_cleared", { key: args.key }) });
    },
  );
}

const MODEL_FIRES = ["lightSync", "deepSync", "discovery", "work", "summary"] as const;

/** Apply a `set_idler_config` models patch: a passed id replaces, "" clears, an omitted one stays. */
function mergeModels(current: IdlerModels | undefined, patch: IdlerModels | undefined) {
  const merged: IdlerModels = { ...current };
  for (const fire of MODEL_FIRES) {
    const model = patch?.[fire];
    if (model === undefined) continue;
    if (model) merged[fire] = model;
    else delete merged[fire];
  }
  return Object.keys(merged).length > 0 ? merged : undefined;
}

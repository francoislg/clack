import type { ClackSdk, ClackPlugin, CronJobSpec } from "../../plugins-sdk/sdk.js";
import { isOperational, loadConfig } from "./config.js";
import {
  buildDeepSyncCron,
  buildDiscoverySyncCron,
  buildLightSyncCron,
  buildSummaryCron,
  buildWindowCrons,
  syncSchedule,
} from "./heuristic.js";
import { loadFetchInstructions } from "./fetchInstructions.js";
import { BEHAVIOR_INSTRUCTION } from "./instructions.js";
import { recordChangeOutcome, workFireDecision } from "./changeOutcomes.js";
import { lightSyncFireDecision } from "./lightSyncGate.js";
import {
  buildSyncDeepPrompt,
  buildSyncDiscoveryPrompt,
  buildSyncLightPrompt,
  buildSyncMaintenancePrompt,
} from "./prompts/sync.js";
import { buildWorkPrompt } from "./prompts/work.js";
import { buildSummaryPrompt } from "./prompts/summary.js";
import { en as idlerEn, fr as idlerFr } from "./i18n/strings.js";
import { parseSlot } from "./slice.js";
import {
  createListTopIdeasTool,
  createReprioritizeTool,
  createUpsertIdeaTool,
} from "./tools/ideas.js";
import {
  createClearActivityTool,
  createReadActivityTool,
  createRecordActivityTool,
} from "./tools/activity.js";
import { createRecordFireOutcomeTool } from "./tools/fireOutcome.js";
import {
  createFindCodeChannelTool,
  createListFollowedCodeChannelsTool,
} from "./tools/codeChannel.js";
import { createNightShiftTool } from "./tools/nightShift.js";
import {
  createAddChannelTool,
  createAddRepoTool,
  createClearIdeaTool,
  createRemoveChannelTool,
  createRemoveRepoTool,
  createSetWorkHoursTool,
  createSetSyncHoursTool,
  createSetConfigTool,
  createViewIdeasTool,
} from "./tools/management.js";
import {
  createReadFetchInstructionsTool,
  createUpdateFetchInstructionsTool,
} from "./tools/instructionsAdmin.js";

const PLUGIN = "idler";

/** An overnight work window needs a second cron for its after-midnight hours (`buildWindowCrons`). */
const WORK_SPEC_KEYS = ["work", "work-late"] as const;

/** Core group holding `get_archived`, which the sync prompts call. */
const HISTORY_GROUP = "clack:history";

const MANAGEMENT_DESCRIPTION =
  "Manage the idler plugin: enable/disable, work hours, sync hours, reporting channel, repo allowlist, action caps, discovery channels, the work-unit ledger, and the admin-editable sourcing guidance (fetch-instructions.md). Edits hot-reload on the next fire.";

const CODE_CHANNELS_DESCRIPTION =
  "Night Shift for code channels: turn the idler's overnight follow-up (rebases, review handling) on or off for one code channel, or check it, with night_shift. Only the channel's developers and helpers can change it.";

export const idlerPlugin: ClackPlugin = async (sdk: ClackSdk) => {
  if (!sdk.capabilities.crons) {
    sdk.error("Idler requires the cron scheduler. Enable it via `config.cron.enabled: true`.");
    return;
  }

  sdk.registerDictionary({ en: idlerEn, fr: idlerFr });

  // Protect in-flight work: the daily memory review must not prune an entry the idler still
  // considers open (e.g. an open PR). Closed units (open:false) are eligible for expiry.
  sdk.memory.onBeforeExpire((entry) => {
    const slot = parseSlot(entry.plugins?.idler);
    return slot?.open === true ? { vetoed: true } : { vetoed: false };
  });

  // The night breaker skips the work fire before Claude runs.
  for (const specKey of WORK_SPEC_KEYS) {
    sdk.onBeforeCronFire(specKey, () => workFireDecision(sdk));
  }
  // The light sync is skipped before Claude runs when no recent memory entry needs triage.
  sdk.onBeforeCronFire("sync-light", () => lightSyncFireDecision(sdk));
  // Changes the work fire stages run after its turn ends; their outcomes land in the activity log.
  sdk.onChangeOutcome((outcome) => recordChangeOutcome(sdk, outcome));

  // Behavior/contract — a plugin instruction, loaded with every idler fire.
  sdk.addPluginInstruction("dev", "behavior", BEHAVIOR_INSTRUCTION);

  // Ledger + activity tools live on a cron group that every idler spec loads through `toolGroups`.
  // Admin-gated; the system cron actor passes.
  const ledger = sdk.registerCronToolGroup("ledger");
  ledger.registerTool("admin", createListTopIdeasTool(sdk), "Listing idler ideas");
  ledger.registerTool("admin", createUpsertIdeaTool(sdk), "Updating idler idea — {key}");
  ledger.registerTool("admin", createReprioritizeTool(sdk), "Reprioritizing idler idea — {key}");
  ledger.registerTool("admin", createRecordActivityTool(sdk), "Recording idler activity — {kind}");
  ledger.registerTool("admin", createRecordFireOutcomeTool(sdk), "Recording idler fire outcome");
  ledger.registerTool("admin", createReadActivityTool(sdk), "Reading idler activity");
  ledger.registerTool("admin", createClearActivityTool(sdk), "Clearing idler activity");
  ledger.registerTool("admin", createFindCodeChannelTool(sdk), "Finding code channel — {branch}");
  ledger.registerTool(
    "admin",
    createListFollowedCodeChannelsTool(sdk),
    "Listing Night Shift code channels",
  );

  // Admin management surface — on demand via attach_integration("idler:management").
  const management = sdk.registerToolGroup("management", { description: MANAGEMENT_DESCRIPTION });
  management.addInstruction("admin", "manage", MANAGEMENT_DESCRIPTION);
  management.registerTool("admin", createSetConfigTool(sdk), "Updating idler config");
  management.registerTool("admin", createSetWorkHoursTool(sdk), "Setting idler work hours");
  management.registerTool("admin", createSetSyncHoursTool(sdk), "Setting idler sync hours");
  management.registerTool("admin", createAddRepoTool(sdk), "Adding idler repo — {repo}");
  management.registerTool("admin", createRemoveRepoTool(sdk), "Removing idler repo — {repo}");
  management.registerTool("admin", createAddChannelTool(sdk), "Adding idler channel — {id}");
  management.registerTool("admin", createRemoveChannelTool(sdk), "Removing idler channel — {id}");
  management.registerTool("admin", createViewIdeasTool(sdk), "Viewing idler ledger");
  management.registerTool("admin", createClearIdeaTool(sdk), "Clearing idler idea — {key}");
  management.registerTool(
    "admin",
    createReadFetchInstructionsTool(sdk),
    "Reading idler fetch instructions",
  );
  management.registerTool(
    "admin",
    createUpdateFetchInstructionsTool(sdk),
    "Updating idler fetch instructions",
  );

  const codeChannelsGroup = sdk.registerToolGroup("code-channels", {
    description: CODE_CHANNELS_DESCRIPTION,
  });
  codeChannelsGroup.registerTool(
    "member",
    createNightShiftTool(sdk),
    "Night Shift setting — {channelId}",
  );

  const reconcile = async (): Promise<void> => {
    let config;
    try {
      config = await loadConfig(sdk);
    } catch (err) {
      sdk.error(`Failed to load idler config: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }

    const channel = config.reporting.channel;
    if (!isOperational(config) || !channel) {
      await sdk.reconcileCronJobs(PLUGIN, []);
      return;
    }

    const fetchInstructions = await loadFetchInstructions(sdk);
    const tz = config.workHours.tz;
    const specs: CronJobSpec[] = [];

    const schedule = syncSchedule(config.workHours, config.syncHours);
    const syncTz = config.syncHours?.tz ?? tz;

    // Split layout: a separate discovery fire feeds the ledger one slot before the anchor, and
    // the anchor fire runs maintenance only. No eligible discovery hour → combined fallback.
    const discoveryCron = buildDiscoverySyncCron(schedule, "45", config.syncEveryHours);

    const deepSyncCron = buildDeepSyncCron(schedule, "45");
    if (deepSyncCron) {
      specs.push({
        specKey: "sync",
        cronExpression: deepSyncCron,
        prompt: discoveryCron
          ? buildSyncMaintenancePrompt(config)
          : buildSyncDeepPrompt(config, fetchInstructions),
        timezone: syncTz,
        name: "Idler deep sync",
        model: config.models?.deepSync,
        submitResponseMode: "skipped",
        // Memory triage and discovery check prior outcomes with get_archived.
        attachedTopics: [HISTORY_GROUP],
        toolGroups: [ledger],
        // Quick-fetch lists open PRs via find_pull_requests, whose repo visibility is dev-tier.
        role: "dev",
      });
    }

    if (discoveryCron) {
      specs.push({
        specKey: "sync-discovery",
        cronExpression: discoveryCron,
        prompt: buildSyncDiscoveryPrompt(config, fetchInstructions),
        timezone: syncTz,
        name: "Idler discovery sync",
        model: config.models?.discovery,
        submitResponseMode: "skipped",
        attachedTopics: [HISTORY_GROUP],
        toolGroups: [ledger],
        // Discovery inspects the idler's own PRs, whose repo visibility is dev-tier.
        role: "dev",
      });
    }

    const lightSyncCron = buildLightSyncCron(schedule, "45", config.syncEveryHours);
    if (lightSyncCron) {
      specs.push({
        specKey: "sync-light",
        cronExpression: lightSyncCron,
        prompt: buildSyncLightPrompt(config),
        timezone: syncTz,
        name: "Idler light sync",
        model: config.models?.lightSync,
        submitResponseMode: "skipped",
        attachedTopics: [HISTORY_GROUP],
        toolGroups: [ledger],
      });
    }

    const workCrons = buildWindowCrons(config.workHours, `*/${config.workEveryMinutes}`);
    workCrons.forEach((cronExpression, i) => {
      specs.push({
        specKey: WORK_SPEC_KEYS[i],
        cronExpression,
        channel,
        prompt: buildWorkPrompt(config, fetchInstructions),
        timezone: tz,
        name: "Idler work",
        model: config.models?.work,
        submitResponseMode: "optional",
        silent: config.reporting.tickUpdates === "none",
        toolGroups: [ledger],
        // The work fire implements units via propose_change, a dev-tier tool.
        role: "dev",
      });
    });

    if (config.reporting.summary) {
      specs.push({
        specKey: "summary",
        cronExpression: buildSummaryCron(config.workHours, config.reporting.summaryHour ?? 9),
        channel,
        prompt: buildSummaryPrompt(),
        timezone: tz,
        name: "Idler summary",
        model: config.models?.summary,
        // `response-rendering` because the summary posts a rich digest; sync/work
        // fires stay lean (their deliverables are tool calls, not rich messages).
        attachedTopics: ["response-rendering"],
        toolGroups: [ledger],
      });
    }

    await sdk.reconcileCronJobs(PLUGIN, specs);
    sdk.logger.info(`reconciled ${specs.length} idler cron specs`);
  };

  await reconcile();

  const onChange = (): void => {
    reconcile().catch((err: unknown) => {
      sdk.error(
        `Failed to re-reconcile idler: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  };
  sdk.watchFile("config.json", onChange);
  sdk.watchFile("fetch-instructions.md", onChange);
};

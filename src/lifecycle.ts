import { join, resolve } from "path";
import { config as dotenvConfig } from "dotenv";

import { loadConfig, getConfig, getCronCatchUpDelayMinutes, type Config } from "./config.js";
import { loadGitHubCredentials, clearGitHubTokenCache, gitHubCredentialsExist } from "./github.js";
import { logger } from "./logger.js";
import {
  initializeRepositories,
  syncAllRepositories,
  startSyncScheduler,
  stopSyncScheduler,
} from "./repositories.js";
import { startCleanupScheduler, stopCleanupScheduler } from "./sessions.js";
import { getSlackClient } from "./slack/slackClient.js";
import { ensureWorktreeDirectories } from "./worktrees.js";
import { startCompletionMonitor, stopCompletionMonitor } from "./changes/monitor.js";
import { validateInstructionFiles } from "./instructions.js";
import { startConfigWatcher } from "./configWatcher.js";
import { startPluginEntryWatcher } from "./pluginEntryWatcher.js";
import { startCronScheduler, stopCronScheduler } from "./cronScheduler.js";
import { runReplayPass } from "./cronReplay.js";
import { startStateBackupScheduler, stopStateBackupScheduler } from "./stateBackup.js";
import {
  startManagedFilesSweepScheduler,
  stopManagedFilesSweepScheduler,
} from "./managedFiles/sweepScheduler.js";
import {
  armDelayedBootDispatch,
  cancelDelayedBootDispatch,
  clearDelayedBootHandlers,
} from "./cronCatchUp.js";
import { clearCronFireGates } from "./cronFireGates.js";
import { clearChangeOutcomeListeners } from "./changeOutcomeListeners.js";
import { resetMcpCache } from "./mcp.js";
import { installAllPinnedMcpServers } from "./mcpInstaller.js";
import { resetToolMappingCache } from "./streaming/toolMappingLoader.js";
import { clearRolesCache } from "./roles.js";
import { clearPreferencesCache } from "./userPreferences.js";
import { clearAutoRespondCache } from "./autoRespond.js";
import { clearCronJobsCache } from "./cronJobs.js";
import { clearUserSkillBodyCache } from "./userSkillsBodyCache.js";
import { loadAndInstallPlugins, isPathEntry } from "./plugins-core/registry.js";
import { localPluginEntryFile } from "./plugins-core/localPluginModule.js";
import { processMessage, startThreadConversation } from "./slack/handlers/core.js";
import { getLoadedPlugins } from "./plugins-core/state.js";
import { checkServedToolServers } from "./tools/servedToolsCheck.js";
import { checkConnectionToolMappings } from "./streaming/toolMappingCoverage.js";
import { checkTokenScopes } from "./slack/scopeDriftCheck.js";
import { unregisterByPluginName as unregisterPluginInteractivity } from "./slack/pluginActionRegistry.js";
import { clearPluginConnections, hasProviders } from "./connections/registry.js";
import { reportMissingSecretsKey } from "./connections/secretsKey.js";
import { clearPluginRefKinds } from "./slack/pluginRefKinds.js";
import { relocateLegacyCredentials, warnMissingCredentialPaths } from "./credentialRelocation.js";
import { getAuthDirSync } from "./secureDir.js";
import { relocatePluginSecrets } from "./pluginSecretsRelocation.js";
import { registerCredentialSecrets } from "./secretRegistration.js";
import { flushOwnerNotices } from "./slack/ownerDm.js";
import { checkUserSkillSizes } from "./userSkillsSizeCheck.js";
import { warmPool } from "./claude/warmPool.js";
import { startSoftRestartBaselineBuilds } from "./tester/baseline/runtime.js";
import { initCodeChannelIndex } from "./codeChannels/registry.js";
import { reregisterOpenCodeChannelCommands } from "./codeChannels/commands.js";
import { hasCodeChannelPorts, setCodeChannelPorts } from "./codeChannels/ports.js";
import {
  codeChannelWorkerState,
  forwardToCodeChannelWorker,
  runCodeChannelRecording,
  runCodeChannelStart,
} from "./codeChannels/run.js";
import { cancelAutoTest, requestRecording } from "./codeChannels/record.js";
import { registerArgEnricher } from "./streaming/toolMappingLoader.js";
import { coreToolFullName } from "./tools/coreToolGroups.js";
import { forwardTargetCountEnricher } from "./tools/actions/forwardToCodeChannel.js";
import { handleFollowUp, startChangeWorkflow } from "./changes/workflow.js";
import { provisionSpinoffSiblings } from "./slack/handlers/spinoffSiblings.js";

/** Registers the code-channel ports with the real functions, once per process. */
export function installCodeChannelPorts(): void {
  if (hasCodeChannelPorts()) return;
  setCodeChannelPorts({
    startChangeWorkflow,
    handleFollowUp,
    provisionSpinoffSiblings,
    processMessage,
    forwardToCodeChannelWorker,
    runCodeChannelStart,
    runCodeChannelRecording,
    requestRecording,
    cancelAutoTest,
    codeChannelWorkerState,
  });
  registerArgEnricher(coreToolFullName("forward_to_code_channel"), forwardTargetCountEnricher);
}

// ---------------------------------------------------------------------------
// Dependency Injection
// ---------------------------------------------------------------------------

export interface LifecycleDeps {
  dotenvConfig: typeof dotenvConfig;
  relocateLegacyCredentials: typeof relocateLegacyCredentials;
  relocatePluginSecrets: typeof relocatePluginSecrets;
  warnMissingCredentialPaths: typeof warnMissingCredentialPaths;
  getAuthDirSync: typeof getAuthDirSync;
  registerCredentialSecrets: typeof registerCredentialSecrets;
  loadConfig: typeof loadConfig;
  getConfig: typeof getConfig;
  loadGitHubCredentials: typeof loadGitHubCredentials;
  gitHubCredentialsExist: typeof gitHubCredentialsExist;
  clearGitHubTokenCache: typeof clearGitHubTokenCache;
  logger: typeof logger;
  initializeRepositories: typeof initializeRepositories;
  syncAllRepositories: typeof syncAllRepositories;
  startSyncScheduler: typeof startSyncScheduler;
  stopSyncScheduler: typeof stopSyncScheduler;
  startCleanupScheduler: typeof startCleanupScheduler;
  stopCleanupScheduler: typeof stopCleanupScheduler;
  discardWarmSpares: () => void;
  getSlackClient: typeof getSlackClient;
  ensureWorktreeDirectories: typeof ensureWorktreeDirectories;
  startCompletionMonitor: typeof startCompletionMonitor;
  stopCompletionMonitor: typeof stopCompletionMonitor;
  validateInstructionFiles: typeof validateInstructionFiles;
  startConfigWatcher: typeof startConfigWatcher;
  startPluginEntryWatcher: typeof startPluginEntryWatcher;
  startCronScheduler: typeof startCronScheduler;
  stopCronScheduler: typeof stopCronScheduler;
  startStateBackupScheduler: typeof startStateBackupScheduler;
  stopStateBackupScheduler: typeof stopStateBackupScheduler;
  startManagedFilesSweepScheduler: typeof startManagedFilesSweepScheduler;
  stopManagedFilesSweepScheduler: typeof stopManagedFilesSweepScheduler;
  armDelayedBootDispatch: typeof armDelayedBootDispatch;
  runReplayPass: typeof runReplayPass;
  cancelDelayedBootDispatch: typeof cancelDelayedBootDispatch;
  clearDelayedBootHandlers: typeof clearDelayedBootHandlers;
  clearCronFireGates: typeof clearCronFireGates;
  clearChangeOutcomeListeners: typeof clearChangeOutcomeListeners;
  getCronCatchUpDelayMinutes: typeof getCronCatchUpDelayMinutes;
  resetMcpCache: typeof resetMcpCache;
  installAllPinnedMcpServers: typeof installAllPinnedMcpServers;
  resetToolMappingCache: typeof resetToolMappingCache;
  clearRolesCache: typeof clearRolesCache;
  clearPreferencesCache: typeof clearPreferencesCache;
  clearAutoRespondCache: typeof clearAutoRespondCache;
  clearCronJobsCache: typeof clearCronJobsCache;
  clearUserSkillBodyCache: typeof clearUserSkillBodyCache;
  loadAndInstallPlugins: typeof loadAndInstallPlugins;
  clearPluginConnections: typeof clearPluginConnections;
  clearPluginRefKinds: typeof clearPluginRefKinds;
  reportMissingSecretsKey: typeof reportMissingSecretsKey;
  checkServedToolServers: typeof checkServedToolServers;
  checkConnectionToolMappings: typeof checkConnectionToolMappings;
  checkTokenScopes: typeof checkTokenScopes;
  checkUserSkillSizes: typeof checkUserSkillSizes;
  flushOwnerNotices: () => Promise<void>;
  startSoftRestartBaselineBuilds: () => Promise<void>;
  initCodeChannelIndex: typeof initCodeChannelIndex;
  installCodeChannelPorts: typeof installCodeChannelPorts;
  reregisterOpenCodeChannelCommands: typeof reregisterOpenCodeChannelCommands;
}

export const defaultLifecycleDeps: LifecycleDeps = {
  dotenvConfig,
  relocateLegacyCredentials,
  relocatePluginSecrets,
  warnMissingCredentialPaths,
  getAuthDirSync,
  registerCredentialSecrets,
  loadConfig,
  getConfig,
  loadGitHubCredentials,
  gitHubCredentialsExist,
  clearGitHubTokenCache,
  logger,
  initializeRepositories,
  syncAllRepositories,
  startSyncScheduler,
  stopSyncScheduler,
  startCleanupScheduler,
  stopCleanupScheduler,
  discardWarmSpares: () => warmPool.discardAll(),
  getSlackClient,
  ensureWorktreeDirectories,
  startCompletionMonitor,
  stopCompletionMonitor,
  validateInstructionFiles,
  startConfigWatcher,
  startPluginEntryWatcher,
  startCronScheduler,
  stopCronScheduler,
  startStateBackupScheduler,
  stopStateBackupScheduler,
  startManagedFilesSweepScheduler,
  stopManagedFilesSweepScheduler,
  armDelayedBootDispatch,
  runReplayPass,
  cancelDelayedBootDispatch,
  clearDelayedBootHandlers,
  clearCronFireGates,
  clearChangeOutcomeListeners,
  getCronCatchUpDelayMinutes,
  resetMcpCache,
  installAllPinnedMcpServers,
  resetToolMappingCache,
  clearRolesCache,
  clearPreferencesCache,
  clearAutoRespondCache,
  clearCronJobsCache,
  clearUserSkillBodyCache,
  loadAndInstallPlugins,
  clearPluginConnections,
  clearPluginRefKinds,
  reportMissingSecretsKey,
  checkServedToolServers,
  checkConnectionToolMappings,
  checkTokenScopes,
  checkUserSkillSizes,
  flushOwnerNotices: () => flushOwnerNotices(),
  startSoftRestartBaselineBuilds: () => startSoftRestartBaselineBuilds(),
  initCodeChannelIndex,
  installCodeChannelPorts,
  reregisterOpenCodeChannelCommands,
};

/**
 * When code channels are enabled, registers the code-channel ports and loads the open-channel
 * index so messages in code channels route to their front session. An index failure is logged
 * and does not throw.
 */
export async function initCodeChannelsIfEnabled(
  config: Pick<Config, "codeChannels">,
  deps: LifecycleDeps = defaultLifecycleDeps,
): Promise<void> {
  if (!config.codeChannels?.enabled) return;
  deps.installCodeChannelPorts();
  try {
    await deps.initCodeChannelIndex();
  } catch (error) {
    deps.logger.warn("Failed to initialize the code channel index:", error);
  }
}

// ---------------------------------------------------------------------------
// State — stop handles for the current generation of schedulers/watchers
// ---------------------------------------------------------------------------

let stopConfigWatcherFn: (() => void) | undefined;
let stopPluginEntryWatcherFn: (() => void) | undefined;
let restartInProgress = false;

// ---------------------------------------------------------------------------
// Cache Resets
// ---------------------------------------------------------------------------

function resetAllCaches(deps: LifecycleDeps = defaultLifecycleDeps): void {
  deps.resetMcpCache();
  deps.resetToolMappingCache();
  deps.clearRolesCache();
  deps.clearPreferencesCache();
  deps.clearGitHubTokenCache();
  deps.clearAutoRespondCache();
  deps.clearCronJobsCache();
  deps.clearUserSkillBodyCache();
  // Handlers re-register during the plugin reload that follows this reset — clearing
  // here prevents the prior plugin generation's handlers from accumulating.
  deps.clearDelayedBootHandlers();
  deps.clearCronFireGates();
  deps.clearChangeOutcomeListeners();
}

// ---------------------------------------------------------------------------
// Scheduler Start/Stop
// ---------------------------------------------------------------------------

function startSchedulers(deps: LifecycleDeps = defaultLifecycleDeps): void {
  const config = deps.getConfig();

  deps.startSyncScheduler();
  deps.startCleanupScheduler();

  if (config.claudeCode.watchMcpConfig) {
    // Pass a callback so the config-file watcher can trigger restartAll() without importing
    // this module (which would create a circular dependency). Guarded by a "reload in flight"
    // check so back-to-back fs.watch events don't pile up restarts.
    stopConfigWatcherFn = deps.startConfigWatcher({
      onConfigJsonChange: () => {
        requestSoftRestart("data/config.json changed", deps);
      },
    });
  }

  // Runs regardless of `watchMcpConfig`, whenever local plugin entries are configured.
  const pluginEntries = (config.plugins ?? [])
    .filter(isPathEntry)
    .map((entry) => localPluginEntryFile(resolve(process.cwd(), entry)));
  if (pluginEntries.length > 0) {
    stopPluginEntryWatcherFn = deps.startPluginEntryWatcher(pluginEntries, (entry) =>
      requestSoftRestart(`local plugin entry changed: ${entry}`, deps),
    );
  }

  deps.startCompletionMonitor();

  // Cron tick loop runs whenever `cron.enabled` isn't explicitly false (default-true).
  // Plugin-managed jobs always tick under this flag; user-created jobs are additionally
  // filtered at tick time by `cron.userSchedules` (see `cronScheduler.tick`).
  if (config.cron?.enabled !== false) {
    const client = deps.getSlackClient();
    if (client) {
      deps.startCronScheduler(client);
      // The replay pass and delayed-boot hooks need the scheduler's Slack client, so the
      // dispatch timer arms only when the scheduler actually started.
      deps.armDelayedBootDispatch(deps.getCronCatchUpDelayMinutes(), () =>
        deps.runReplayPass(client),
      );
    }
  }

  // Daily state backup runs on its own timer, independent of the cron system it protects.
  deps.startStateBackupScheduler();
  deps.startManagedFilesSweepScheduler();
}

function stopSchedulers(deps: LifecycleDeps = defaultLifecycleDeps): void {
  stopConfigWatcherFn?.();
  stopConfigWatcherFn = undefined;
  stopPluginEntryWatcherFn?.();
  stopPluginEntryWatcherFn = undefined;
  deps.cancelDelayedBootDispatch();
  deps.stopCronScheduler();
  deps.stopStateBackupScheduler();
  deps.stopManagedFilesSweepScheduler();
  deps.stopCompletionMonitor();
  deps.stopSyncScheduler();
  deps.stopCleanupScheduler();
  deps.discardWarmSpares();
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export interface RestartSummary {
  repoCount: number;
  warnings: string[];
}

/**
 * Start all schedulers and watchers after the Bolt app is running.
 * Called once from index.ts during boot.
 */
export function startAll(deps: LifecycleDeps = defaultLifecycleDeps): void {
  startSchedulers(deps);
}

/**
 * Stop all schedulers and watchers during shutdown.
 * Does NOT stop the Bolt app — that is handled separately.
 */
export function stopAll(deps: LifecycleDeps = defaultLifecycleDeps): void {
  stopSchedulers(deps);
}

/**
 * Fire-and-forget soft restart trigger. Guarded against re-entry by the
 * shared `restartInProgress` flag so back-to-back file events don't pile up
 * restarts. Used by the config.json watcher AND by plugin SDKs whose own
 * file watchers want to surface a full reload (e.g. trivia's config bridge).
 */
export function requestSoftRestart(
  reason: string,
  deps: LifecycleDeps = defaultLifecycleDeps,
): void {
  if (restartInProgress) {
    deps.logger.info(`Soft restart requested (${reason}) but one is already in flight — skipping`);
    return;
  }
  deps.logger.info(`Soft restart requested: ${reason}`);
  restartAll(deps).catch((err) => {
    deps.logger.warn(
      `Soft restart (${reason}) failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  });
}

/**
 * Soft restart: reload config, reset caches, restart schedulers.
 * The Bolt App socket stays connected throughout.
 *
 * Sequence:
 * 1. Move any credentials left in the legacy credentials folder under data/, then reload env vars from the credentials
 *    directory's .env (dotenv with override)
 * 2. Reload config — if this fails, abort without side effects
 * 3. Stop all schedulers and watchers, and close the warm spares
 * 4. Reset all module caches
 * 4.5. Re-install pinned MCP servers
 * 4.6. Reload Clack plugins (instructions + tools + tool mappings)
 * 5. Reload GitHub credentials
 * 6. Validate instruction files
 * 7. Initialize + sync repositories
 * 7.5. Rebuild the tester data baselines (background)
 * 8. Ensure worktree directories
 * 9. Restart all schedulers and watchers
 * 10. Retry queued owner notices
 */
export async function restartAll(
  deps: LifecycleDeps = defaultLifecycleDeps,
): Promise<RestartSummary> {
  if (restartInProgress) {
    throw new Error("A restart is already in progress");
  }
  restartInProgress = true;

  try {
    const warnings: string[] = [];

    // Step 1: Move credentials dropped into the legacy credentials folder under data/
    // since boot, then reload env vars
    await deps.relocateLegacyCredentials();
    await deps.relocatePluginSecrets();
    await deps.warnMissingCredentialPaths();
    const envPath = join(deps.getAuthDirSync(), ".env");
    deps.dotenvConfig({ path: envPath, override: true });
    deps.registerCredentialSecrets();

    // Step 2: Reload config — abort on failure (no side effects yet)
    deps.loadConfig(undefined, true);
    const config = deps.getConfig();

    // Step 3: Stop all schedulers and watchers
    stopSchedulers(deps);

    // Step 4: Reset all caches
    resetAllCaches(deps);

    // Step 4.1: Rebuild the open code channel index from the registry, so messages in code
    // channels keep routing to their front session after the restart.
    await initCodeChannelsIfEnabled(config, deps);

    // Step 4.5: Re-install pinned MCP servers — populates the spawn-config
    // cache that resetAllCaches just cleared. Without this, pinned entries
    // (package + version in mcp.json) are unreachable until the next full
    // process boot.
    try {
      const { failed } = await deps.installAllPinnedMcpServers();
      if (failed.length > 0) {
        warnings.push(`Pinned MCP install failed for: ${failed.join(", ")}`);
      }
    } catch (error) {
      warnings.push(
        `Pinned MCP install failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    // Step 4.6: Reload Clack plugins. Plugin state is consumed reactively via
    // getLoadedPlugins() (tool server, instructions resolver, home tab, tool
    // mapping loader), so replacing it here propagates to the next session
    // without touching any other subsystem. Always call setLoadedPlugins —
    // including with an empty result — so removing a plugin from config takes
    // effect on restart.
    //
    // BEFORE reloading, close any FSWatchers the prior generation registered via
    // sdk.watchFile — otherwise both generations would fire on the next change,
    // doubling work and confusing plugin authors.
    const prior = getLoadedPlugins();
    for (const result of prior.results) {
      for (const watcher of result.watchers ?? []) {
        try {
          watcher.close();
        } catch (err) {
          logger.warn(
            `Failed to close plugin watcher for ${result.name}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      // Plugin action/view handlers from the prior generation must be cleared
      // before re-running init — otherwise stale handlers from the old closures
      // would race the freshly-registered ones.
      unregisterPluginInteractivity(result.name);
      // The plugin's connection providers, features and reference kinds re-register on init.
      deps.clearPluginConnections(result.name);
      deps.clearPluginRefKinds(result.name);
    }

    try {
      const pluginNames = config.plugins ?? [];
      await deps.loadAndInstallPlugins(pluginNames, {
        requestSoftRestart: (reason) => requestSoftRestart(reason, deps),
        startThreadConversation,
      });
      // Labels cached while plugins were reloading would miss their mappings.
      deps.resetToolMappingCache();
    } catch (error) {
      warnings.push(
        `Plugin reload failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    deps.reportMissingSecretsKey({ hasProviders });

    // Step 4.7: The reloaded config may open a gate that registers a tool whose schema the
    // SDK can't list — which hides its whole server. Report it like boot does.
    const unlistable = await deps.checkServedToolServers(
      config,
      deps.getSlackClient() ?? undefined,
    );
    for (const { name, error } of unlistable) {
      warnings.push(`Tool server ${name} cannot list its tools: ${error}`);
    }

    // Step 4.75: DM the owner about connection-bound MCP servers with no task-card labels.
    await deps.checkConnectionToolMappings();

    // Step 4.8: The reloaded config may enable a feature whose scope the installed token
    // lacks. Report it like boot does.
    const missingScopes = await deps.checkTokenScopes(config, deps.getSlackClient() ?? undefined);
    for (const scope of missingScopes) {
      warnings.push(`Bot token is missing scope ${scope}`);
    }

    // Step 4.85: Register every open code channel's commands again, so channels opened before a
    // command existed get it.
    const codeChannelClient = deps.getSlackClient();
    if (config.codeChannels?.enabled && codeChannelClient) {
      await deps.reregisterOpenCodeChannelCommands(codeChannelClient);
    }

    // Step 5: Reload GitHub credentials (skipped entirely when GitHub is not
    // configured — a Slack-only deployment has no github.json to reload).
    if (deps.gitHubCredentialsExist()) {
      try {
        deps.loadGitHubCredentials();
      } catch (error) {
        warnings.push(
          `GitHub credentials reload failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    // Step 6: Validate instruction files
    try {
      deps.validateInstructionFiles();
    } catch (error) {
      warnings.push(
        `Instruction file validation failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    // Step 7: Initialize and sync repositories
    try {
      await deps.initializeRepositories();
      await deps.syncAllRepositories();
    } catch (error) {
      warnings.push(
        `Repository sync failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    // Step 7.5: Rebuild the tester data baselines from the reloaded config, in the background.
    deps.startSoftRestartBaselineBuilds().catch((err) => {
      deps.logger.warn(
        `Tester baseline soft-restart builds failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    });

    // Step 8: Ensure worktree directories
    if (config.changesWorkflow?.enabled) {
      try {
        deps.ensureWorktreeDirectories();
      } catch (error) {
        warnings.push(
          `Worktree directory setup failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    // Step 9: Restart all schedulers and watchers
    startSchedulers(deps);

    // Step 9.5: Tell the owner about user skills whose body is over the cap
    deps.checkUserSkillSizes(config);

    // Step 10: Send queued owner notices, retrying any whose send failed
    await deps.flushOwnerNotices();

    for (const w of warnings) {
      deps.logger.warn(`Restart warning: ${w}`);
    }

    deps.logger.info("Soft restart complete");

    return {
      repoCount: config.repositories.length,
      warnings,
    };
  } finally {
    restartInProgress = false;
  }
}

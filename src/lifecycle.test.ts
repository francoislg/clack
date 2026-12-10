import { beforeEach, describe, expect, it, vi } from "vitest";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import {
  initCodeChannelsIfEnabled,
  installCodeChannelPorts,
  restartAll,
  startAll,
  stopAll,
} from "./lifecycle.js";
import { hasCodeChannelPorts, setCodeChannelPorts } from "./codeChannels/ports.js";
import {
  codeChannelWorkerState,
  forwardToCodeChannelWorker,
  runCodeChannelRecording,
  runCodeChannelStart,
} from "./codeChannels/run.js";
import { cancelAutoTest, requestRecording } from "./codeChannels/record.js";
import { handleFollowUp, startChangeWorkflow } from "./changes/workflow.js";
import { processMessage } from "./slack/handlers/core.js";
import { provisionSpinoffSiblings } from "./slack/handlers/spinoffSiblings.js";
import type { LifecycleDeps } from "./lifecycle.js";
import type { Config } from "./config.js";
import type { LoadedPlugins } from "./plugins-core/registry.js";
import { setLoadedPlugins } from "./plugins-core/state.js";
import type { PluginLoadResult } from "./plugins-sdk/sdk.js";
import { createSlackClientMock } from "./slack/testSlackClient.js";
import { stub } from "./testStubs.js";
import { registerArgEnricher } from "./streaming/toolMappingLoader.js";
import { forwardTargetCountEnricher } from "./tools/actions/forwardToCodeChannel.js";

vi.mock("./codeChannels/ports.js", () => ({
  hasCodeChannelPorts: vi.fn(),
  setCodeChannelPorts: vi.fn(),
}));
vi.mock("./streaming/toolMappingLoader.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./streaming/toolMappingLoader.js")>()),
  registerArgEnricher: vi.fn(),
}));

// ============================================================================
// Mocks and Helpers
// ============================================================================

const defaultConfig = (): Config =>
  stub<Config>({
    repositories: [{ name: "test-repo" }],
    changesWorkflow: { enabled: false },
    claudeCode: { watchMcpConfig: false },
    cron: { enabled: false },
  });

function createMockDeps() {
  const mockLoadConfig = vi.fn<LifecycleDeps["loadConfig"]>(defaultConfig);
  const mockGetConfig = vi.fn<LifecycleDeps["getConfig"]>(defaultConfig);
  const mockDotenvConfig = vi.fn<LifecycleDeps["dotenvConfig"]>();
  const mockRelocateLegacyCredentials = vi.fn<LifecycleDeps["relocateLegacyCredentials"]>(
    async () => {},
  );
  const mockRelocatePluginSecrets = vi.fn<LifecycleDeps["relocatePluginSecrets"]>(async () => {});
  const mockWarnMissingCredentialPaths = vi.fn<LifecycleDeps["warnMissingCredentialPaths"]>(
    async () => {},
  );
  const mockGetAuthDirSync = vi.fn<LifecycleDeps["getAuthDirSync"]>(() => "/secure/auth");
  const mockRegisterCredentialSecrets = vi.fn<LifecycleDeps["registerCredentialSecrets"]>();
  const mockLoadGitHubCredentials = vi.fn<LifecycleDeps["loadGitHubCredentials"]>();
  const mockClearGitHubTokenCache = vi.fn<LifecycleDeps["clearGitHubTokenCache"]>();
  const mockStartSyncScheduler = vi.fn<LifecycleDeps["startSyncScheduler"]>();
  const mockStopSyncScheduler = vi.fn<LifecycleDeps["stopSyncScheduler"]>();
  const mockInitializeRepositories = vi.fn<LifecycleDeps["initializeRepositories"]>(async () => {});
  const mockSyncAllRepositories = vi.fn<LifecycleDeps["syncAllRepositories"]>(async () => {});
  const mockStartCleanupScheduler = vi.fn<LifecycleDeps["startCleanupScheduler"]>();
  const mockStopCleanupScheduler = vi.fn<LifecycleDeps["stopCleanupScheduler"]>();
  const mockGetSlackClient = vi.fn<LifecycleDeps["getSlackClient"]>(() => null);
  const mockEnsureWorktreeDirectories = vi.fn<LifecycleDeps["ensureWorktreeDirectories"]>();
  const mockStartCompletionMonitor = vi.fn<LifecycleDeps["startCompletionMonitor"]>();
  const mockStopCompletionMonitor = vi.fn<LifecycleDeps["stopCompletionMonitor"]>();
  const mockValidateInstructionFiles = vi.fn<LifecycleDeps["validateInstructionFiles"]>();
  const mockStartConfigWatcher = vi.fn<LifecycleDeps["startConfigWatcher"]>(() => vi.fn());
  const mockStopPluginEntryWatcher = vi.fn<() => void>();
  const mockStartPluginEntryWatcher = vi.fn<LifecycleDeps["startPluginEntryWatcher"]>(
    () => mockStopPluginEntryWatcher,
  );
  const mockStartCronScheduler = vi.fn<LifecycleDeps["startCronScheduler"]>();
  const mockStopCronScheduler = vi.fn<LifecycleDeps["stopCronScheduler"]>();
  const mockResetMcpCache = vi.fn<LifecycleDeps["resetMcpCache"]>();
  const mockInstallAllPinnedMcpServers = vi.fn<LifecycleDeps["installAllPinnedMcpServers"]>(
    async () => ({ failed: [] }),
  );
  const mockResetToolMappingCache = vi.fn<LifecycleDeps["resetToolMappingCache"]>();
  const mockClearRolesCache = vi.fn<LifecycleDeps["clearRolesCache"]>();
  const mockClearPreferencesCache = vi.fn<LifecycleDeps["clearPreferencesCache"]>();
  const mockClearAutoRespondCache = vi.fn<LifecycleDeps["clearAutoRespondCache"]>();
  const mockClearCronJobsCache = vi.fn<LifecycleDeps["clearCronJobsCache"]>();
  const mockClearUserSkillBodyCache = vi.fn<LifecycleDeps["clearUserSkillBodyCache"]>();
  const mockArmDelayedBootDispatch = vi.fn<LifecycleDeps["armDelayedBootDispatch"]>();
  const mockRunReplayPass = vi.fn<LifecycleDeps["runReplayPass"]>(async () => {});
  const mockCancelDelayedBootDispatch = vi.fn<LifecycleDeps["cancelDelayedBootDispatch"]>();
  const mockClearDelayedBootHandlers = vi.fn<LifecycleDeps["clearDelayedBootHandlers"]>();
  const mockClearCronFireGates = vi.fn<LifecycleDeps["clearCronFireGates"]>();
  const mockClearChangeOutcomeListeners = vi.fn<LifecycleDeps["clearChangeOutcomeListeners"]>();
  const mockGetCronCatchUpDelayMinutes = vi.fn<LifecycleDeps["getCronCatchUpDelayMinutes"]>(
    () => 3,
  );
  const mockLoadAndInstallPlugins = vi.fn<LifecycleDeps["loadAndInstallPlugins"]>(
    async (): Promise<LoadedPlugins> => ({ results: [] }),
  );
  const mockCheckServedToolServers = vi.fn<LifecycleDeps["checkServedToolServers"]>(async () => []);
  const mockCheckConnectionToolMappings = vi.fn<LifecycleDeps["checkConnectionToolMappings"]>(
    async () => {},
  );
  const mockCheckTokenScopes = vi.fn<LifecycleDeps["checkTokenScopes"]>(async () => []);
  const mockFlushOwnerNotices = vi.fn<LifecycleDeps["flushOwnerNotices"]>(async () => undefined);
  const mockCheckUserSkillSizes = vi.fn<LifecycleDeps["checkUserSkillSizes"]>();
  const mockStartSoftRestartBaselineBuilds = vi.fn<LifecycleDeps["startSoftRestartBaselineBuilds"]>(
    async () => undefined,
  );
  const mockStartManagedFilesSweepScheduler =
    vi.fn<LifecycleDeps["startManagedFilesSweepScheduler"]>();
  const mockStopManagedFilesSweepScheduler =
    vi.fn<LifecycleDeps["stopManagedFilesSweepScheduler"]>();
  const mockDiscardWarmSpares = vi.fn<LifecycleDeps["discardWarmSpares"]>();
  const mockInitCodeChannelIndex = vi.fn<LifecycleDeps["initCodeChannelIndex"]>(async () => {});
  const mockInstallCodeChannelPorts = vi.fn<LifecycleDeps["installCodeChannelPorts"]>();
  const mockReregisterOpenCodeChannelCommands = vi.fn<
    LifecycleDeps["reregisterOpenCodeChannelCommands"]
  >(async () => {});

  const mockClearPluginConnections = vi.fn<LifecycleDeps["clearPluginConnections"]>();
  const mockClearPluginRefKinds = vi.fn<LifecycleDeps["clearPluginRefKinds"]>();
  const mockReportMissingSecretsKey = vi.fn<LifecycleDeps["reportMissingSecretsKey"]>(() => false);

  const mocks = {
    mockClearPluginConnections,
    mockClearPluginRefKinds,
    mockReportMissingSecretsKey,
    mockLoadConfig,
    mockGetConfig,
    mockDotenvConfig,
    mockRelocateLegacyCredentials,
    mockRelocatePluginSecrets,
    mockWarnMissingCredentialPaths,
    mockGetAuthDirSync,
    mockRegisterCredentialSecrets,
    mockLoadGitHubCredentials,
    mockClearGitHubTokenCache,
    mockStartSyncScheduler,
    mockStopSyncScheduler,
    mockInitializeRepositories,
    mockSyncAllRepositories,
    mockStartCleanupScheduler,
    mockStopCleanupScheduler,
    mockGetSlackClient,
    mockEnsureWorktreeDirectories,
    mockStartCompletionMonitor,
    mockStopCompletionMonitor,
    mockValidateInstructionFiles,
    mockStartConfigWatcher,
    mockStartPluginEntryWatcher,
    mockStopPluginEntryWatcher,
    mockStartCronScheduler,
    mockStopCronScheduler,
    mockResetMcpCache,
    mockInstallAllPinnedMcpServers,
    mockResetToolMappingCache,
    mockClearRolesCache,
    mockClearPreferencesCache,
    mockClearAutoRespondCache,
    mockClearCronJobsCache,
    mockClearUserSkillBodyCache,
    mockArmDelayedBootDispatch,
    mockRunReplayPass,
    mockCancelDelayedBootDispatch,
    mockClearDelayedBootHandlers,
    mockClearCronFireGates,
    mockClearChangeOutcomeListeners,
    mockGetCronCatchUpDelayMinutes,
    mockLoadAndInstallPlugins,
    mockCheckServedToolServers,
    mockCheckConnectionToolMappings,
    mockCheckTokenScopes,
    mockFlushOwnerNotices,
    mockCheckUserSkillSizes,
    mockStartSoftRestartBaselineBuilds,
    mockStartManagedFilesSweepScheduler,
    mockStopManagedFilesSweepScheduler,
    mockDiscardWarmSpares,
    mockInitCodeChannelIndex,
    mockInstallCodeChannelPorts,
    mockReregisterOpenCodeChannelCommands,
  };

  const deps: LifecycleDeps = {
    dotenvConfig: mockDotenvConfig,
    relocateLegacyCredentials: mockRelocateLegacyCredentials,
    relocatePluginSecrets: mockRelocatePluginSecrets,
    warnMissingCredentialPaths: mockWarnMissingCredentialPaths,
    getAuthDirSync: mockGetAuthDirSync,
    registerCredentialSecrets: mockRegisterCredentialSecrets,
    loadConfig: mockLoadConfig,
    getConfig: mockGetConfig,
    loadGitHubCredentials: mockLoadGitHubCredentials,
    gitHubCredentialsExist: () => true,
    clearGitHubTokenCache: mockClearGitHubTokenCache,
    logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, startup: () => {} },
    initializeRepositories: mockInitializeRepositories,
    syncAllRepositories: mockSyncAllRepositories,
    startSyncScheduler: mockStartSyncScheduler,
    stopSyncScheduler: mockStopSyncScheduler,
    startCleanupScheduler: mockStartCleanupScheduler,
    stopCleanupScheduler: mockStopCleanupScheduler,
    discardWarmSpares: mockDiscardWarmSpares,
    getSlackClient: mockGetSlackClient,
    ensureWorktreeDirectories: mockEnsureWorktreeDirectories,
    startCompletionMonitor: mockStartCompletionMonitor,
    stopCompletionMonitor: mockStopCompletionMonitor,
    validateInstructionFiles: mockValidateInstructionFiles,
    startConfigWatcher: mockStartConfigWatcher,
    startPluginEntryWatcher: mockStartPluginEntryWatcher,
    startCronScheduler: mockStartCronScheduler,
    stopCronScheduler: mockStopCronScheduler,
    startStateBackupScheduler: () => {},
    stopStateBackupScheduler: () => {},
    startManagedFilesSweepScheduler: mockStartManagedFilesSweepScheduler,
    stopManagedFilesSweepScheduler: mockStopManagedFilesSweepScheduler,
    armDelayedBootDispatch: mockArmDelayedBootDispatch,
    runReplayPass: mockRunReplayPass,
    cancelDelayedBootDispatch: mockCancelDelayedBootDispatch,
    clearDelayedBootHandlers: mockClearDelayedBootHandlers,
    clearCronFireGates: mockClearCronFireGates,
    clearChangeOutcomeListeners: mockClearChangeOutcomeListeners,
    getCronCatchUpDelayMinutes: mockGetCronCatchUpDelayMinutes,
    resetMcpCache: mockResetMcpCache,
    installAllPinnedMcpServers: mockInstallAllPinnedMcpServers,
    resetToolMappingCache: mockResetToolMappingCache,
    clearRolesCache: mockClearRolesCache,
    clearPreferencesCache: mockClearPreferencesCache,
    clearAutoRespondCache: mockClearAutoRespondCache,
    clearCronJobsCache: mockClearCronJobsCache,
    clearUserSkillBodyCache: mockClearUserSkillBodyCache,
    loadAndInstallPlugins: mockLoadAndInstallPlugins,
    clearPluginConnections: mockClearPluginConnections,
    clearPluginRefKinds: mockClearPluginRefKinds,
    reportMissingSecretsKey: mockReportMissingSecretsKey,
    checkServedToolServers: mockCheckServedToolServers,
    checkConnectionToolMappings: mockCheckConnectionToolMappings,
    checkTokenScopes: mockCheckTokenScopes,
    checkUserSkillSizes: mockCheckUserSkillSizes,
    flushOwnerNotices: mockFlushOwnerNotices,
    startSoftRestartBaselineBuilds: mockStartSoftRestartBaselineBuilds,
    initCodeChannelIndex: mockInitCodeChannelIndex,
    installCodeChannelPorts: mockInstallCodeChannelPorts,
    reregisterOpenCodeChannelCommands: mockReregisterOpenCodeChannelCommands,
  };

  return { deps, mocks };
}

// ============================================================================
// Tests
// ============================================================================

describe("installCodeChannelPorts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("registers the real functions when no ports are set", () => {
    vi.mocked(hasCodeChannelPorts).mockReturnValue(false);

    installCodeChannelPorts();

    expect(setCodeChannelPorts).toHaveBeenCalledWith({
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
    expect(registerArgEnricher).toHaveBeenCalledWith(
      "mcp__clack_history__forward_to_code_channel",
      forwardTargetCountEnricher,
    );
  });

  it("keeps the registered ports when they are already set", () => {
    vi.mocked(hasCodeChannelPorts).mockReturnValue(true);

    installCodeChannelPorts();

    expect(setCodeChannelPorts).not.toHaveBeenCalled();
  });
});

describe("initCodeChannelsIfEnabled", () => {
  it("does nothing when code channels are off", async () => {
    const { deps, mocks } = createMockDeps();

    await initCodeChannelsIfEnabled({ codeChannels: { enabled: false } }, deps);

    expect(mocks.mockInstallCodeChannelPorts).not.toHaveBeenCalled();
    expect(mocks.mockInitCodeChannelIndex).not.toHaveBeenCalled();
  });

  it("installs the ports, then initializes the index when code channels are enabled", async () => {
    const { deps, mocks } = createMockDeps();

    await initCodeChannelsIfEnabled({ codeChannels: { enabled: true } }, deps);

    expect(mocks.mockInstallCodeChannelPorts).toHaveBeenCalledTimes(1);
    expect(mocks.mockInitCodeChannelIndex).toHaveBeenCalledTimes(1);
    expect(mocks.mockInstallCodeChannelPorts.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.mockInitCodeChannelIndex.mock.invocationCallOrder[0],
    );
  });

  it("warns and resolves when initializing the index fails", async () => {
    const { deps, mocks } = createMockDeps();
    const error = new Error("boom");
    mocks.mockInitCodeChannelIndex.mockRejectedValue(error);
    const warn = vi.spyOn(deps.logger, "warn");

    await expect(
      initCodeChannelsIfEnabled({ codeChannels: { enabled: true } }, deps),
    ).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalledWith("Failed to initialize the code channel index:", error);
  });
});

describe("restartAll", () => {
  it("relocates legacy credentials, then reloads the credentials directory's .env", async () => {
    const { deps, mocks } = createMockDeps();

    await restartAll(deps);

    assert.equal(mocks.mockRelocateLegacyCredentials.mock.calls.length, 1);
    assert.deepEqual(mocks.mockDotenvConfig.mock.calls, [
      [{ path: join("/secure/auth", ".env"), override: true }],
    ]);
    assert.ok(
      mocks.mockRelocateLegacyCredentials.mock.invocationCallOrder[0] <
        mocks.mockDotenvConfig.mock.invocationCallOrder[0],
    );
  });

  it("warns about missing credential paths after the relocation, before reloading the .env", async () => {
    const { deps, mocks } = createMockDeps();

    await restartAll(deps);

    assert.equal(mocks.mockWarnMissingCredentialPaths.mock.calls.length, 1);
    const warnOrder = mocks.mockWarnMissingCredentialPaths.mock.invocationCallOrder[0];
    assert.ok(mocks.mockRelocateLegacyCredentials.mock.invocationCallOrder[0] < warnOrder);
    assert.ok(warnOrder < mocks.mockDotenvConfig.mock.invocationCallOrder[0]);
  });

  it("relocates plugin secrets after the legacy relocation, before warning about missing paths", async () => {
    const { deps, mocks } = createMockDeps();

    await restartAll(deps);

    assert.equal(mocks.mockRelocatePluginSecrets.mock.calls.length, 1);
    const pluginOrder = mocks.mockRelocatePluginSecrets.mock.invocationCallOrder[0];
    assert.ok(mocks.mockRelocateLegacyCredentials.mock.invocationCallOrder[0] < pluginOrder);
    assert.ok(pluginOrder < mocks.mockWarnMissingCredentialPaths.mock.invocationCallOrder[0]);
  });

  it("registers the credential secrets after reloading the .env", async () => {
    const { deps, mocks } = createMockDeps();

    await restartAll(deps);

    assert.equal(mocks.mockRegisterCredentialSecrets.mock.calls.length, 1);
    assert.ok(
      mocks.mockDotenvConfig.mock.invocationCallOrder[0] <
        mocks.mockRegisterCredentialSecrets.mock.invocationCallOrder[0],
    );
  });

  it("resets all caches on successful restart", async () => {
    const { deps, mocks } = createMockDeps();

    await restartAll(deps);

    assert.equal(mocks.mockResetMcpCache.mock.calls.length, 1);
    assert.equal(mocks.mockResetToolMappingCache.mock.calls.length, 2);
    assert.equal(mocks.mockClearRolesCache.mock.calls.length, 1);
    assert.equal(mocks.mockClearPreferencesCache.mock.calls.length, 1);
    assert.equal(mocks.mockClearGitHubTokenCache.mock.calls.length, 1);
    assert.equal(mocks.mockClearAutoRespondCache.mock.calls.length, 1);
    assert.equal(mocks.mockClearCronJobsCache.mock.calls.length, 1);
    assert.equal(mocks.mockClearDelayedBootHandlers.mock.calls.length, 1);
    assert.equal(mocks.mockClearCronFireGates.mock.calls.length, 1);
    assert.equal(mocks.mockClearChangeOutcomeListeners.mock.calls.length, 1);
  });

  it("rebuilds the code channel index when code channels are enabled", async () => {
    const { deps, mocks } = createMockDeps();
    mocks.mockGetConfig.mockReturnValue(
      stub<Config>({ ...defaultConfig(), codeChannels: { enabled: true } }),
    );

    await restartAll(deps);

    assert.equal(mocks.mockInitCodeChannelIndex.mock.calls.length, 1);
    assert.equal(mocks.mockInstallCodeChannelPorts.mock.calls.length, 1);
  });

  it("does not rebuild the code channel index when code channels are off", async () => {
    const { deps, mocks } = createMockDeps();

    await restartAll(deps);

    assert.equal(mocks.mockInitCodeChannelIndex.mock.calls.length, 0);
    assert.equal(mocks.mockInstallCodeChannelPorts.mock.calls.length, 0);
  });

  it("registers the open code channels' commands again after checking the token scopes", async () => {
    const { deps, mocks } = createMockDeps();
    const client = createSlackClientMock();
    mocks.mockGetSlackClient.mockImplementation(() => client);
    mocks.mockGetConfig.mockReturnValue(
      stub<Config>({ ...defaultConfig(), codeChannels: { enabled: true } }),
    );

    await restartAll(deps);

    assert.deepEqual(mocks.mockReregisterOpenCodeChannelCommands.mock.calls, [[client]]);
    assert.ok(
      mocks.mockCheckTokenScopes.mock.invocationCallOrder[0] <
        mocks.mockReregisterOpenCodeChannelCommands.mock.invocationCallOrder[0],
    );
  });

  it("does not register code channel commands when code channels are off", async () => {
    const { deps, mocks } = createMockDeps();
    mocks.mockGetSlackClient.mockImplementation(() => createSlackClientMock());

    await restartAll(deps);

    assert.equal(mocks.mockReregisterOpenCodeChannelCommands.mock.calls.length, 0);
  });

  it("does not register code channel commands without a Slack client", async () => {
    const { deps, mocks } = createMockDeps();
    mocks.mockGetConfig.mockReturnValue(
      stub<Config>({ ...defaultConfig(), codeChannels: { enabled: true } }),
    );

    await restartAll(deps);

    assert.equal(mocks.mockReregisterOpenCodeChannelCommands.mock.calls.length, 0);
  });

  it("completes the restart when rebuilding the code channel index fails", async () => {
    const { deps, mocks } = createMockDeps();
    mocks.mockGetConfig.mockReturnValue(
      stub<Config>({ ...defaultConfig(), codeChannels: { enabled: true } }),
    );
    mocks.mockInitCodeChannelIndex.mockRejectedValue(new Error("boom"));

    await assert.doesNotReject(restartAll(deps));
    assert.equal(mocks.mockFlushOwnerNotices.mock.calls.length, 1);
  });

  it("starts the tester baseline rebuilds after syncing repositories", async () => {
    const { deps, mocks } = createMockDeps();

    await restartAll(deps);

    assert.equal(mocks.mockStartSoftRestartBaselineBuilds.mock.calls.length, 1);
    assert.ok(
      mocks.mockSyncAllRepositories.mock.invocationCallOrder[0] <
        mocks.mockStartSoftRestartBaselineBuilds.mock.invocationCallOrder[0],
    );
  });

  it("completes the restart when the tester baseline rebuilds reject", async () => {
    const { deps, mocks } = createMockDeps();
    mocks.mockStartSoftRestartBaselineBuilds.mockRejectedValue(new Error("boom"));

    await assert.doesNotReject(restartAll(deps));
    assert.equal(mocks.mockFlushOwnerNotices.mock.calls.length, 1);
  });

  it("cancels the delayed-boot dispatch when stopping schedulers", async () => {
    const { deps, mocks } = createMockDeps();

    await restartAll(deps);

    assert.equal(mocks.mockCancelDelayedBootDispatch.mock.calls.length, 1);
  });

  it("does not arm the delayed-boot dispatch when the cron scheduler doesn't start", async () => {
    const { deps, mocks } = createMockDeps();

    await restartAll(deps);

    assert.equal(mocks.mockArmDelayedBootDispatch.mock.calls.length, 0);
  });

  it("arms the delayed-boot dispatch with the config delay and the replay pass after starting the cron scheduler", async () => {
    const { deps, mocks } = createMockDeps();
    const cronEnabledConfig = () =>
      stub<Config>({
        repositories: [{ name: "test-repo" }],
        changesWorkflow: { enabled: false },
        claudeCode: { watchMcpConfig: false },
        cron: { enabled: true },
      });
    mocks.mockLoadConfig.mockImplementation(cronEnabledConfig);
    mocks.mockGetConfig.mockImplementation(cronEnabledConfig);
    const client = createSlackClientMock();
    mocks.mockGetSlackClient.mockImplementation(() => client);
    mocks.mockGetCronCatchUpDelayMinutes.mockReturnValue(7);

    await restartAll(deps);

    assert.equal(mocks.mockStartCronScheduler.mock.calls.length, 1);
    const armCall = mocks.mockArmDelayedBootDispatch.mock.calls[0]!;
    assert.equal(armCall[0], 7);
    assert.equal(mocks.mockRunReplayPass.mock.calls.length, 0);
    await armCall[1]!();
    assert.deepEqual(mocks.mockRunReplayPass.mock.calls, [[client]]);
    assert.ok(
      mocks.mockArmDelayedBootDispatch.mock.invocationCallOrder[0]! >
        mocks.mockStartCronScheduler.mock.invocationCallOrder[0]!,
      "arm must happen after the scheduler starts",
    );
  });

  it("stops and restarts the managed-files sweep scheduler", async () => {
    const { deps, mocks } = createMockDeps();

    await restartAll(deps);

    assert.equal(mocks.mockStopManagedFilesSweepScheduler.mock.calls.length, 1);
    assert.equal(mocks.mockStartManagedFilesSweepScheduler.mock.calls.length, 1);
    assert.ok(
      mocks.mockStopManagedFilesSweepScheduler.mock.invocationCallOrder[0]! <
        mocks.mockStartManagedFilesSweepScheduler.mock.invocationCallOrder[0]!,
      "the old scheduler stops before the new one starts",
    );
  });

  it("discards the warm spares once", async () => {
    const { deps, mocks } = createMockDeps();

    await restartAll(deps);

    assert.equal(mocks.mockDiscardWarmSpares.mock.calls.length, 1);
  });

  it("re-installs pinned MCP servers after resetting caches", async () => {
    const { deps, mocks } = createMockDeps();
    const callOrder: string[] = [];

    mocks.mockResetMcpCache.mockImplementation(() => {
      callOrder.push("resetMcp");
    });
    mocks.mockInstallAllPinnedMcpServers.mockImplementation(async () => {
      callOrder.push("installPinned");
      return { failed: [] };
    });

    await restartAll(deps);

    assert.equal(mocks.mockInstallAllPinnedMcpServers.mock.calls.length, 1);
    const resetIdx = callOrder.indexOf("resetMcp");
    const installIdx = callOrder.indexOf("installPinned");
    assert.ok(
      resetIdx < installIdx,
      "pinned install must run after the cache reset (otherwise the install populates a cache that's about to be cleared)",
    );
  });

  it("surfaces pinned MCP install failures as warnings without aborting", async () => {
    const { deps, mocks } = createMockDeps();
    mocks.mockInstallAllPinnedMcpServers.mockImplementation(async () => ({
      failed: ["mongodb-prod"],
    }));

    const result = await restartAll(deps);

    assert.ok(
      result.warnings.some((w) => w.includes("mongodb-prod")),
      `expected a warning mentioning 'mongodb-prod', got: ${JSON.stringify(result.warnings)}`,
    );
    // Restart still completed — schedulers were started.
    assert.equal(mocks.mockStartSyncScheduler.mock.calls.length, 1);
  });

  it("reloads plugins from the freshly-loaded config", async () => {
    const { deps, mocks } = createMockDeps();
    const configWithPlugins = stub<Config>({
      repositories: [],
      changesWorkflow: { enabled: false },
      claudeCode: { watchMcpConfig: false },
      cron: { enabled: false },
      plugins: ["trivia", "giphy"],
    });
    mocks.mockLoadConfig.mockImplementation(() => configWithPlugins);
    mocks.mockGetConfig.mockImplementation(() => configWithPlugins);
    const harvested: LoadedPlugins = { results: [] };
    mocks.mockLoadAndInstallPlugins.mockImplementation(async () => harvested);

    await restartAll(deps);

    assert.equal(mocks.mockLoadAndInstallPlugins.mock.calls.length, 1);
    assert.deepEqual(mocks.mockLoadAndInstallPlugins.mock.calls[0][0], ["trivia", "giphy"]);
  });

  it("clears plugin state when config has no plugins", async () => {
    const { deps, mocks } = createMockDeps();
    // Default config has no `plugins` field — loader should be called with []
    // so a previously-loaded plugin set is cleared.
    await restartAll(deps);

    assert.equal(mocks.mockLoadAndInstallPlugins.mock.calls.length, 1);
    assert.deepEqual(mocks.mockLoadAndInstallPlugins.mock.calls[0][0], []);
  });

  it("clears each prior plugin's connections, permissions and reference kinds before reloading", async () => {
    const { deps, mocks } = createMockDeps();
    setLoadedPlugins({
      results: [stub<PluginLoadResult>({ name: "google", watchers: [] })],
    });
    mocks.mockLoadAndInstallPlugins.mockImplementation(async () => {
      expect(mocks.mockClearPluginConnections).toHaveBeenCalledWith("google");
      expect(mocks.mockClearPluginRefKinds).toHaveBeenCalledWith("google");
      return { results: [] };
    });

    try {
      await restartAll(deps);
    } finally {
      setLoadedPlugins({ results: [] });
    }

    expect(mocks.mockLoadAndInstallPlugins).toHaveBeenCalledTimes(1);
  });

  it("reports a missing secrets key after reloading plugins", async () => {
    const { deps, mocks } = createMockDeps();

    await restartAll(deps);

    expect(mocks.mockReportMissingSecretsKey).toHaveBeenCalledWith({
      hasProviders: expect.any(Function),
    });
    expect(mocks.mockReportMissingSecretsKey.mock.invocationCallOrder[0]).toBeGreaterThan(
      mocks.mockLoadAndInstallPlugins.mock.invocationCallOrder[0]!,
    );
  });

  it("resets the tool-mapping cache after reloading plugins", async () => {
    const { deps, mocks } = createMockDeps();

    await restartAll(deps);

    const loadOrder = mocks.mockLoadAndInstallPlugins.mock.invocationCallOrder[0]!;
    assert.ok(
      mocks.mockResetToolMappingCache.mock.invocationCallOrder.some((order) => order > loadOrder),
      "expected a tool-mapping cache reset after the plugin reload",
    );
  });

  it("surfaces plugin reload failures as warnings without aborting", async () => {
    const { deps, mocks } = createMockDeps();
    mocks.mockLoadAndInstallPlugins.mockImplementation(async () => {
      throw new Error("plugin import failed");
    });

    const result = await restartAll(deps);

    assert.ok(
      result.warnings.some((w) => w.includes("plugin import failed")),
      `expected a warning mentioning 'plugin import failed', got: ${JSON.stringify(result.warnings)}`,
    );
    // Restart still completed.
    assert.equal(mocks.mockStartSyncScheduler.mock.calls.length, 1);
  });

  it("still checks connection-bound MCP servers when plugin reload fails", async () => {
    const { deps, mocks } = createMockDeps();
    mocks.mockLoadAndInstallPlugins.mockImplementation(async () => {
      throw new Error("plugin import failed");
    });

    await restartAll(deps);

    assert.equal(mocks.mockCheckConnectionToolMappings.mock.calls.length, 1);
  });

  it("checks the served tool servers against the reloaded plugins and config", async () => {
    const { deps, mocks } = createMockDeps();
    const client = createSlackClientMock();
    mocks.mockGetSlackClient.mockImplementation(() => client);

    await restartAll(deps);

    assert.equal(mocks.mockCheckServedToolServers.mock.calls.length, 1);
    assert.deepEqual(mocks.mockCheckServedToolServers.mock.calls[0], [
      mocks.mockGetConfig.mock.results[0].value,
      client,
    ]);
    assert.ok(
      mocks.mockCheckServedToolServers.mock.invocationCallOrder[0]! >
        mocks.mockLoadAndInstallPlugins.mock.invocationCallOrder[0]!,
      "the check must see the freshly reloaded plugins",
    );
  });

  it("checks connection-bound MCP servers for task-card labels once", async () => {
    const { deps, mocks } = createMockDeps();

    await restartAll(deps);

    assert.equal(mocks.mockCheckConnectionToolMappings.mock.calls.length, 1);
  });

  it("surfaces unlistable tool servers as warnings without aborting", async () => {
    const { deps, mocks } = createMockDeps();
    mocks.mockCheckServedToolServers.mockResolvedValue([
      { name: "trivia:management", error: "Cannot read properties of undefined" },
    ]);

    const result = await restartAll(deps);

    assert.ok(
      result.warnings.includes(
        "Tool server trivia:management cannot list its tools: Cannot read properties of undefined",
      ),
      `got: ${JSON.stringify(result.warnings)}`,
    );
    assert.equal(mocks.mockStartSyncScheduler.mock.calls.length, 1);
  });

  it("checks the token scopes against the reloaded config and surfaces a missing scope as a warning", async () => {
    const { deps, mocks } = createMockDeps();
    const client = createSlackClientMock();
    mocks.mockGetSlackClient.mockImplementation(() => client);
    mocks.mockCheckTokenScopes.mockResolvedValue(["im:write"]);

    const result = await restartAll(deps);

    assert.equal(mocks.mockCheckTokenScopes.mock.calls.length, 1);
    assert.deepEqual(mocks.mockCheckTokenScopes.mock.calls[0], [
      mocks.mockGetConfig.mock.results[0].value,
      client,
    ]);
    assert.ok(
      result.warnings.includes("Bot token is missing scope im:write"),
      `got: ${JSON.stringify(result.warnings)}`,
    );
    assert.equal(mocks.mockStartSyncScheduler.mock.calls.length, 1);
  });

  it("reloads config before stopping schedulers", async () => {
    const { deps, mocks } = createMockDeps();
    const callOrder: string[] = [];

    mocks.mockLoadConfig.mockImplementation(() => {
      callOrder.push("loadConfig");
      return defaultConfig();
    });
    mocks.mockStopSyncScheduler.mockImplementation(() => {
      callOrder.push("stopSync");
    });

    await restartAll(deps);

    const configIdx = callOrder.indexOf("loadConfig");
    const stopIdx = callOrder.indexOf("stopSync");
    assert.ok(configIdx < stopIdx, "loadConfig should be called before stopping schedulers");
  });

  it("aborts without side effects on config validation failure", async () => {
    const { deps, mocks } = createMockDeps();

    mocks.mockLoadConfig.mockImplementation(() => {
      throw new Error("Invalid config");
    });

    await assert.rejects(() => restartAll(deps), { message: "Invalid config" });

    // No schedulers should have been stopped or caches reset
    assert.equal(mocks.mockStopSyncScheduler.mock.calls.length, 0);
    assert.equal(mocks.mockResetMcpCache.mock.calls.length, 0);
    assert.equal(mocks.mockClearRolesCache.mock.calls.length, 0);
  });

  it("restarts schedulers after reset", async () => {
    const { deps, mocks } = createMockDeps();

    await restartAll(deps);

    assert.equal(mocks.mockStopSyncScheduler.mock.calls.length, 1);
    assert.equal(mocks.mockStartSyncScheduler.mock.calls.length, 1);
    assert.equal(mocks.mockStopCleanupScheduler.mock.calls.length, 1);
    assert.equal(mocks.mockStartCleanupScheduler.mock.calls.length, 1);
    assert.equal(mocks.mockStopCompletionMonitor.mock.calls.length, 1);
    assert.equal(mocks.mockStartCompletionMonitor.mock.calls.length, 1);
  });

  it("flushes queued owner notices once, after the schedulers restart", async () => {
    const { deps, mocks } = createMockDeps();

    await restartAll(deps);

    assert.equal(mocks.mockFlushOwnerNotices.mock.calls.length, 1);
    assert.ok(
      mocks.mockStartManagedFilesSweepScheduler.mock.invocationCallOrder[0] <
        mocks.mockFlushOwnerNotices.mock.invocationCallOrder[0],
    );
    assert.ok(
      mocks.mockCheckTokenScopes.mock.invocationCallOrder[0] <
        mocks.mockFlushOwnerNotices.mock.invocationCallOrder[0],
    );
  });

  it("checks user skill sizes against the reloaded config before flushing owner notices", async () => {
    const { deps, mocks } = createMockDeps();

    await restartAll(deps);

    assert.deepEqual(mocks.mockCheckUserSkillSizes.mock.calls, [
      [mocks.mockGetConfig.mock.results[0].value],
    ]);
    assert.ok(
      mocks.mockCheckUserSkillSizes.mock.invocationCallOrder[0] <
        mocks.mockFlushOwnerNotices.mock.invocationCallOrder[0],
    );
  });

  it("returns repo count and warnings", async () => {
    const { deps } = createMockDeps();

    const result = await restartAll(deps);

    assert.equal(result.repoCount, 1);
    assert.ok(Array.isArray(result.warnings));
  });

  it("tolerates non-critical failures and includes them in warnings", async () => {
    const { deps, mocks } = createMockDeps();

    mocks.mockInitializeRepositories.mockImplementation(async () => {
      throw new Error("clone failed");
    });

    const result = await restartAll(deps);

    assert.ok(result.warnings.some((w) => w.includes("clone failed")));
    // Schedulers should still have been restarted
    assert.equal(mocks.mockStartSyncScheduler.mock.calls.length, 1);
  });
});

describe("stopAll", () => {
  it("discards the warm spares once", () => {
    const { deps, mocks } = createMockDeps();

    stopAll(deps);

    assert.equal(mocks.mockDiscardWarmSpares.mock.calls.length, 1);
  });
});

describe("plugin entry watcher", () => {
  const configWithPlugins = (plugins?: string[]) => () =>
    stub<Config>({
      repositories: [{ name: "test-repo" }],
      changesWorkflow: { enabled: false },
      claudeCode: { watchMcpConfig: false },
      cron: { enabled: false },
      plugins,
    });

  function depsWithPlugins(plugins?: string[]) {
    const { deps, mocks } = createMockDeps();
    mocks.mockLoadConfig.mockImplementation(configWithPlugins(plugins));
    mocks.mockGetConfig.mockImplementation(configWithPlugins(plugins));
    return { deps, mocks };
  }

  it("watches the local plugin entry files even when watchMcpConfig is off", () => {
    const { deps, mocks } = depsWithPlugins(["trivia", "data/plugins/acme-notes/index.js"]);

    startAll(deps);
    stopAll(deps);

    expect(mocks.mockStartPluginEntryWatcher).toHaveBeenCalledTimes(1);
    expect(mocks.mockStartPluginEntryWatcher.mock.calls[0]?.[0]).toEqual([
      resolve(process.cwd(), "data/plugins/acme-notes/index.js"),
    ]);
  });

  it("watches a directory entry's index.js", () => {
    const { deps, mocks } = depsWithPlugins(["data/plugins/acme-notes"]);

    startAll(deps);
    stopAll(deps);

    expect(mocks.mockStartPluginEntryWatcher.mock.calls[0]?.[0]).toEqual([
      resolve(process.cwd(), "data/plugins/acme-notes", "index.js"),
    ]);
  });

  it("does not start when only built-in plugins are configured", () => {
    const { deps, mocks } = depsWithPlugins(["trivia", "giphy"]);

    startAll(deps);
    stopAll(deps);

    expect(mocks.mockStartPluginEntryWatcher).not.toHaveBeenCalled();
  });

  it("does not start when no plugins are configured", () => {
    const { deps, mocks } = depsWithPlugins(undefined);

    startAll(deps);
    stopAll(deps);

    expect(mocks.mockStartPluginEntryWatcher).not.toHaveBeenCalled();
  });

  it("requests a soft restart when an entry changes", async () => {
    const { deps, mocks } = depsWithPlugins(["data/plugins/acme-notes/index.js"]);
    const restartDone = new Promise<void>((markRestartDone) => {
      mocks.mockFlushOwnerNotices.mockImplementation(async () => markRestartDone());
    });

    startAll(deps);
    const onChange = mocks.mockStartPluginEntryWatcher.mock.calls[0]?.[1];
    assert.ok(onChange);
    onChange("/abs/data/plugins/acme-notes/index.js");
    await restartDone;
    stopAll(deps);

    expect(mocks.mockLoadConfig).toHaveBeenCalledTimes(1);
    expect(mocks.mockStopPluginEntryWatcher).toHaveBeenCalled();
  });

  it("stops the watcher on soft restart and on stop", async () => {
    const { deps, mocks } = depsWithPlugins(["data/plugins/acme-notes/index.js"]);

    startAll(deps);
    await restartAll(deps);

    expect(mocks.mockStopPluginEntryWatcher).toHaveBeenCalledTimes(1);
    expect(mocks.mockStartPluginEntryWatcher).toHaveBeenCalledTimes(2);

    stopAll(deps);

    expect(mocks.mockStopPluginEntryWatcher).toHaveBeenCalledTimes(2);
  });
});

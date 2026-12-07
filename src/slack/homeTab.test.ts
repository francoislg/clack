import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import assert from "node:assert/strict";
import { z } from "zod";
import type { UserRole, RolesConfig } from "../roles.js";
import type { RepositoryConfig, Config } from "../config.js";
import type { InstructionFileListing } from "../configurationFiles.js";
import type { ActiveWorker } from "../changes/activeState.js";
import type { SkillPluginInfo } from "../skillPlugins.js";
import type { MigrationError } from "../migrations/types.js";
import type { KnownBlock, View, ActionsBlockElement } from "@slack/types";
import {
  buildHomeView,
  buildRoleManagementSection,
  buildConfigurationSection,
  type ConfigurationSectionOptions,
  buildAutoRespondModalView,
  buildAutoRespondModal,
  buildSchedulesModalView,
  buildMcpModalView,
  buildPluginsModalView,
  buildStatusModalView,
  buildWorkersModalView,
  buildHelpSection,
  buildSettingsModal,
  buildUserSelectModal,
  buildRemoveUserModal,
  buildConfigFilePickerModal,
  buildConfigEditorModal,
  buildConfigCreateFileModal,
  buildCronJobModal,
  buildConnectedAccountsSection,
  ACTION_CONNECTIONS_CONNECT,
  ACTION_CONNECTIONS_EDIT,
  ACTION_CONNECTIONS_PERMISSIONS,
  ACTION_CONNECTIONS_RECONNECT,
  type HomeTabDeps,
  type ClackPluginSummary,
} from "./homeTab.js";
import type { AutoRespondRule } from "../autoRespond.js";
import type { CronJob } from "../cronJobs.js";
import type { UsageLimitsState } from "../usageLimits.js";
import {
  registerQuarantineStore,
  clearQuarantineStores,
} from "../state/stateQuarantineRegistry.js";
import type { QuarantineEntry } from "../state/resilientCollection.js";
import { t } from "../i18n/t.js";
import { slackDate } from "./slackDate.js";
import type { RegisteredFeature, RegisteredProvider } from "../connections/registry.js";
import type { ConnectionGrant } from "../connections/store.js";

const connectionMocks = vi.hoisted(() => ({
  hasProviders: vi.fn<() => boolean>(),
  listProviders: vi.fn<() => RegisteredProvider[]>(),
  listFeatures: vi.fn<(providerKey: string) => RegisteredFeature[]>(),
  connectionsEnabled: vi.fn<() => boolean>(),
  getConnection: vi.fn<(userId: string, provider: string) => Promise<ConnectionGrant | null>>(),
}));

vi.mock("../connections/registry.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../connections/registry.js")>()),
  hasProviders: connectionMocks.hasProviders,
  listProviders: connectionMocks.listProviders,
  listFeatures: connectionMocks.listFeatures,
}));
vi.mock("../connections/secretsKey.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../connections/secretsKey.js")>()),
  connectionsEnabled: connectionMocks.connectionsEnabled,
}));
vi.mock("../connections/store.js", () => ({ getConnection: connectionMocks.getConnection }));

const codeChannelsSectionMock = vi.hoisted(() =>
  vi.fn<typeof import("./codeChannelsHomeTab.js").buildOpenCodeChannelsSection>(),
);
vi.mock("./codeChannelsHomeTab.js", () => ({
  buildOpenCodeChannelsSection: codeChannelsSectionMock,
}));

beforeEach(() => {
  codeChannelsSectionMock.mockReset();
  codeChannelsSectionMock.mockResolvedValue([]);
});

// ============================================================================
// Mocks
// ============================================================================

const mockGetRole = vi.fn<(userId: string) => Promise<UserRole>>();
const mockHasOwner = vi.fn<() => Promise<boolean>>();
const mockLoadRoles = vi.fn<() => Promise<RolesConfig>>();

const mockCanEditConfig = vi.fn<(role: UserRole) => boolean>();
const mockCanManageRoles = vi.fn<(role: UserRole) => boolean>();
const mockCanRequestChanges = vi.fn<(role: UserRole) => boolean>();

const mockGetConfig = vi.fn<() => Config>();
const mockGetConfiguredMcpServerNames = vi.fn<() => string[]>();
const mockGetFailedMcpServers = vi.fn<() => Set<string>>();
const mockGetActiveWorkers = vi.fn<() => ActiveWorker[]>();
const mockListInstructionFiles = vi.fn<() => InstructionFileListing>();
const mockGetReactionDelivery = vi.fn<(userId: string) => Promise<string>>();
const mockGetUserPreference = vi.fn<(userId: string, key: string) => Promise<boolean>>();
const mockGetVisibleRepos =
  vi.fn<(role: UserRole, repos: RepositoryConfig[]) => RepositoryConfig[]>();
const mockCanWriteRepo = vi.fn<(role: UserRole, repo: RepositoryConfig) => boolean>();
const mockGetMigrationErrors = vi.fn<() => MigrationError[]>();
const mockDiscoverSkillPluginInfo = vi.fn<() => SkillPluginInfo[]>();
const mockGetLoadedClackPlugins = vi.fn<() => ClackPluginSummary[]>();
const mockGetRules = vi.fn<() => Promise<AutoRespondRule[]>>();
const mockGetJobs = vi.fn<() => Promise<CronJob[]>>();
const mockGetUserTimezone = vi.fn<(userId: string) => Promise<string | undefined>>();
const mockHumanReadableSchedule =
  vi.fn<(cronExpression: string, timezone: string, viewerTimezone?: string) => string>();
const mockGetUsageLimits = vi.fn<() => Promise<UsageLimitsState>>(async () => ({}));

function makeDeps(): HomeTabDeps {
  return {
    getConfig: mockGetConfig,
    getConfiguredMcpServerNames: mockGetConfiguredMcpServerNames,
    getFailedMcpServers: mockGetFailedMcpServers,
    getRole: mockGetRole,
    hasOwner: mockHasOwner,
    loadRoles: mockLoadRoles,
    canEditConfig: mockCanEditConfig,
    canManageRoles: mockCanManageRoles,
    canRequestChanges: mockCanRequestChanges,
    getActiveWorkers: mockGetActiveWorkers,
    listInstructionFiles: mockListInstructionFiles,
    getReactionDelivery: mockGetReactionDelivery,
    getUserPreference: mockGetUserPreference as object as HomeTabDeps["getUserPreference"],
    getVisibleRepos: mockGetVisibleRepos,
    canWriteRepo: mockCanWriteRepo,
    getMigrationErrors: mockGetMigrationErrors,
    discoverSkillPluginInfo: mockDiscoverSkillPluginInfo,
    getLoadedClackPlugins: mockGetLoadedClackPlugins,
    getRules: mockGetRules,
    getJobs: mockGetJobs,
    getUserTimezone: mockGetUserTimezone,
    humanReadableSchedule: mockHumanReadableSchedule,
    getWorkerPoolSnapshot: () => ({ reusable: false, byRepo: [] }),
    getActiveTesterRuns: () => [],
    getQueuedTesterRuns: () => [],
    getUsageLimits: mockGetUsageLimits,
    getInvestigationsChannel: () => null,
    listOpenInvestigations: () => [],
    getLoadedPluginPreferences: () => [],
    getPluginPreferenceSlice: async () => null,
  };
}

// ============================================================================
// Helpers
// ============================================================================

/** Extract text from section blocks (blocks are typed as KnownBlock which is a union). */
function getSectionTexts(blocks: KnownBlock[]): string[] {
  return blocks
    .filter(
      (b): b is KnownBlock & { type: "section"; text: { text: string } } => b.type === "section",
    )
    .map((b) => (b.text as { text: string })?.text ?? "");
}

/** Extract header texts from blocks. */
function getHeaderTexts(blocks: KnownBlock[]): string[] {
  return blocks
    .filter(
      (b): b is KnownBlock & { type: "header"; text: { text: string } } => b.type === "header",
    )
    .map((b) => (b.text as { text: string })?.text ?? "");
}

/** Type guard for action blocks. */
function isActionBlock(
  block: KnownBlock,
): block is KnownBlock & { type: "actions"; elements: ActionsBlockElement[] } {
  return block.type === "actions" && Array.isArray((block as { elements?: unknown }).elements);
}

/** Collect every element action_id across a view's action blocks. */
function getActionIds(blocks: KnownBlock[]): string[] {
  return blocks
    .filter(isActionBlock)
    .flatMap((b) => b.elements)
    .map((e) => (e as { action_id?: string }).action_id)
    .filter((id): id is string => typeof id === "string");
}

/**
 * Scheduled-messages rows now render inside the Scheduled Messages modal. This mirrors the
 * `buildHomeView({ userId }, deps)` shape (resolving isAdmin the same way) so the row-rendering
 * describes can shadow `buildHomeView` with it and keep their bodies unchanged.
 */
async function renderSchedulesAsView(opts: { userId: string }, deps: HomeTabDeps): Promise<View> {
  const role = await deps.getRole(opts.userId);
  return buildSchedulesModalView(opts.userId, deps.canManageRoles(role), deps);
}

function isInputBlock(block: KnownBlock): block is KnownBlock & {
  block_id?: string;
  element?: { type?: string; options?: Array<{ value: string }> };
} {
  return block.type === "input";
}

function isModalView(
  view: View,
): view is View & { title?: { text: string }; submit?: { text: string } } {
  return view.type === "modal";
}

function defaultConfig(): Config {
  return {
    slack: {
      botToken: "xoxb-test",
      appToken: "xapp-test",
      signingSecret: "secret",
      fetchAndStoreUsername: false,
      sendErrorsAsDM: false,
    },
    reactions: { trigger: "robot_face" },
    directMessages: { enabled: false, dmType: "assistant" },
    mentions: { enabled: false },
    repositories: [
      { name: "my-repo", url: "https://github.com/test/my-repo", description: "Test repo" },
    ],
    git: { pullIntervalMinutes: 60, shallowClone: true, cloneDepth: 1 },
    sessions: { cleanupIntervalMinutes: 60 },
    claudeCode: { model: "opus" },
    // Existing tests assume user-facing scheduled messages render; set the flag here
    // so they keep doing so. Tests for the "hidden when off" path override this.
    cron: { enabled: true, userSchedules: true },
  };
}

function resetAllMocks() {
  mockGetRole.mockClear();
  mockHasOwner.mockClear();
  mockLoadRoles.mockClear();
  mockCanEditConfig.mockClear();
  mockCanManageRoles.mockClear();
  mockCanRequestChanges.mockClear();
  mockGetConfig.mockClear();
  mockGetConfiguredMcpServerNames.mockClear();
  mockGetFailedMcpServers.mockClear();
  mockGetActiveWorkers.mockClear();
  mockListInstructionFiles.mockClear();
  mockGetReactionDelivery.mockClear();
  mockGetUserPreference.mockClear();
  mockGetVisibleRepos.mockClear();
  mockCanWriteRepo.mockClear();
  mockGetMigrationErrors.mockClear();
  mockDiscoverSkillPluginInfo.mockClear();
  mockGetLoadedClackPlugins.mockClear();
  mockGetRules.mockClear();
  mockGetJobs.mockClear();
  mockGetJobs.mockClear();
  mockGetUserTimezone.mockClear();
  mockHumanReadableSchedule.mockClear();
  mockGetUsageLimits.mockClear();
  mockGetUsageLimits.mockImplementation(async () => ({}));
}

function setDefaultMocks(role: UserRole = "member") {
  mockGetRole.mockImplementation(async () => role);
  mockHasOwner.mockImplementation(async () => true);
  mockLoadRoles.mockImplementation(async () => ({
    owner: "U_OWNER",
    admins: [],
    devs: [],
  }));
  mockCanEditConfig.mockImplementation((r = role) => r === "admin" || r === "owner");
  mockCanManageRoles.mockImplementation((r = role) => r === "admin" || r === "owner");
  mockCanRequestChanges.mockImplementation(
    (r = role) => r === "dev" || r === "admin" || r === "owner",
  );
  mockGetConfig.mockImplementation(() => defaultConfig());
  mockGetConfiguredMcpServerNames.mockImplementation(() => []);
  mockGetFailedMcpServers.mockImplementation(() => new Set<string>());
  mockGetActiveWorkers.mockImplementation(() => []);
  mockListInstructionFiles.mockImplementation(() => ({
    roles: [],
    preAnalysis: [],
    repos: [],
  }));
  mockGetVisibleRepos.mockImplementation((_role, repos) => repos);
  mockCanWriteRepo.mockImplementation(() => false);
  mockGetMigrationErrors.mockImplementation(() => []);
  mockDiscoverSkillPluginInfo.mockImplementation(() => []);
  mockGetLoadedClackPlugins.mockImplementation(() => []);
  mockGetRules.mockImplementation(async () => []);
  mockGetJobs.mockImplementation(async () => []);
  mockGetUserTimezone.mockImplementation(async () => undefined);
  mockHumanReadableSchedule.mockImplementation(() => "Every day at 9:00 AM");
}

beforeEach(() => {
  resetAllMocks();
  for (const mock of Object.values(connectionMocks)) mock.mockReset();
});

// ============================================================================
// Auto-respond section — followed conversations (ephemeral rules)
// ============================================================================

describe("buildHomeView — followed conversations", () => {
  function ephemeralRule(overrides: Partial<AutoRespondRule> = {}): AutoRespondRule {
    return {
      id: "eph-1",
      kind: "ephemeral",
      channels: ["C_CONV"],
      attentionLevel: "medium",
      expiresAt: Date.now() + 30 * 60 * 1000,
      sessionIds: ["anchor", "thread-1"],
      anchorText: "Deploy digest",
      enabled: true,
      ...overrides,
    };
  }

  it("renders a conversation row with level, expiry, session count, and Stop following", async () => {
    setDefaultMocks("admin");
    mockGetRules.mockImplementation(async () => [
      ephemeralRule(),
      { id: "std-1", channels: ["C_STD"], enabled: true },
    ]);
    const view = await buildAutoRespondModalView(makeDeps());
    const texts = getSectionTexts(view.blocks as KnownBlock[]);

    const row = texts.find((tx) => tx.includes("<#C_CONV>"));
    assert.ok(row, "conversation row must render");
    assert.ok(row.includes("attention: medium"));
    assert.ok(row.includes("expires in"));
    assert.ok(row.includes("2 linked session(s)"));
    assert.ok(texts.some((tx) => tx.includes("Conversations being followed")));
    assert.ok(
      texts.some((tx) => tx.includes("<#C_STD>")),
      "standing rule still renders",
    );
  });

  it("renders dormant label past expiry and no Edit accessory on ephemeral rows", async () => {
    setDefaultMocks("admin");
    mockGetRules.mockImplementation(async () => [
      ephemeralRule({ expiresAt: Date.now() - 60 * 1000 }),
    ]);
    const view = await buildAutoRespondModalView(makeDeps());
    const blocks = view.blocks as KnownBlock[];
    const texts = getSectionTexts(blocks);

    assert.ok(texts.some((tx) => tx.includes("dormant")));
    const row = blocks.find(
      (b) =>
        b.type === "section" &&
        (b as { text?: { text?: string } }).text?.text?.includes("<#C_CONV>"),
    ) as { accessory?: { action_id?: string; text?: { text?: string } } };
    assert.ok(row.accessory?.action_id?.startsWith("ai_stop_following:"));
    assert.equal(row.accessory?.text?.text, "Stop following");
  });

  it("does not render the conversations sub-group when only standing rules exist", async () => {
    setDefaultMocks("admin");
    mockGetRules.mockImplementation(async () => [{ id: "std-1", channels: ["C1"], enabled: true }]);
    const view = await buildAutoRespondModalView(makeDeps());
    const texts = getSectionTexts(view.blocks as KnownBlock[]);
    assert.ok(!texts.some((tx) => tx.includes("Conversations being followed")));
  });

  it("renders the short attention label on a followed conversation row", async () => {
    setDefaultMocks("admin");
    mockGetRules.mockImplementation(async () => [ephemeralRule({ attentionLevel: "low" })]);
    const view = await buildAutoRespondModalView(makeDeps());
    const texts = getSectionTexts(view.blocks as KnownBlock[]);
    const row = texts.find((tx) => tx.includes("<#C_CONV>"));
    assert.ok(row, "conversation row must render");
    assert.ok(row.includes("attention: low"));
  });
});

describe("buildAutoRespondModal — attention level", () => {
  function findAttentionInput(view: View): KnownBlock | undefined {
    const blocks = view.blocks as KnownBlock[];
    return blocks.find((b) => "block_id" in b && b.block_id === "attention_block");
  }

  it("includes an optional attention static_select listing the settable rungs and no off", () => {
    const input = findAttentionInput(buildAutoRespondModal());
    assert.ok(input, "modal should include the attention input block");
    assert.ok(input.type === "input");
    assert.equal(input.optional, true);
    const element = input.element as {
      type: string;
      options: Array<{ value: string }>;
      initial_option?: { value: string };
    };
    assert.equal(element.type, "static_select");
    assert.deepEqual(
      element.options.map((o) => o.value),
      ["default", "always", "high", "medium", "low"],
    );
    assert.equal(element.initial_option?.value, "default");
  });

  it("pre-selects the rule's attentionLevel when editing", () => {
    const input = findAttentionInput(
      buildAutoRespondModal({ id: "r1", channels: ["C1"], enabled: true, attentionLevel: "high" }),
    );
    assert.ok(input && input.type === "input");
    const element = input.element as { initial_option?: { value: string } };
    assert.equal(element.initial_option?.value, "high");
  });

  it("pre-selects default when editing a rule without an attentionLevel", () => {
    const input = findAttentionInput(
      buildAutoRespondModal({ id: "r1", channels: ["C1"], enabled: true }),
    );
    assert.ok(input && input.type === "input");
    const element = input.element as { initial_option?: { value: string } };
    assert.equal(element.initial_option?.value, "default");
  });
});

describe("buildAutoRespondModalView — rule attention summary", () => {
  it("appends the short attention suffix for a rule with an attentionLevel", async () => {
    setDefaultMocks("admin");
    mockGetRules.mockImplementation(async () => [
      { id: "std-1", channels: ["C_STD"], enabled: true, attentionLevel: "high" },
    ]);
    const view = await buildAutoRespondModalView(makeDeps());
    const texts = getSectionTexts(view.blocks as KnownBlock[]);
    const row = texts.find((tx) => tx.includes("<#C_STD>"));
    assert.ok(row);
    assert.ok(row.includes(" · Attention: high"));
  });

  it("renders the always short label for an always rule", async () => {
    setDefaultMocks("admin");
    mockGetRules.mockImplementation(async () => [
      { id: "std-1", channels: ["C_STD"], enabled: true, attentionLevel: "always" },
    ]);
    const view = await buildAutoRespondModalView(makeDeps());
    const texts = getSectionTexts(view.blocks as KnownBlock[]);
    const row = texts.find((tx) => tx.includes("<#C_STD>"));
    assert.ok(row);
    assert.ok(row.includes("always (unfiltered)"));
  });

  it("omits the attention suffix when the rule has no attentionLevel", async () => {
    setDefaultMocks("admin");
    mockGetRules.mockImplementation(async () => [
      { id: "std-1", channels: ["C_STD"], enabled: true },
    ]);
    const view = await buildAutoRespondModalView(makeDeps());
    const texts = getSectionTexts(view.blocks as KnownBlock[]);
    const row = texts.find((tx) => tx.includes("<#C_STD>"));
    assert.ok(row);
    assert.ok(!row.includes("Attention:"));
  });
});

// ============================================================================
// buildHomeView
// ============================================================================

describe("buildHomeView", () => {
  it("returns a view of type home", async () => {
    setDefaultMocks("member");
    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001" }, deps);
    assert.equal(view.type, "home");
    assert.ok(Array.isArray(view.blocks));
  });

  it("does not include role badge for members", async () => {
    setDefaultMocks("member");
    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001" }, deps);
    const texts = getSectionTexts(view.blocks as KnownBlock[]);
    const roleBadge = texts.find((t) => t.includes("Your Role:"));
    assert.equal(roleBadge, undefined);
  });

  it("includes role badge for non-member roles", async () => {
    setDefaultMocks("admin");
    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001" }, deps);
    const texts = getSectionTexts(view.blocks as KnownBlock[]);
    const roleBadge = texts.find((t) => t.includes("Your Role:"));
    assert.ok(roleBadge);
    assert.ok(roleBadge.includes("Admin"));
  });

  it("shows claim ownership section when no owner exists", async () => {
    setDefaultMocks("member");
    const deps = makeDeps();
    mockHasOwner.mockImplementation(async () => false);
    const view = await buildHomeView({ userId: "U001" }, deps);
    const texts = getSectionTexts(view.blocks as KnownBlock[]);
    const claimSection = texts.find((t) => t.includes("no owner yet"));
    assert.ok(claimSection);
  });

  it("shows claim ownership for admin when owner is disabled", async () => {
    setDefaultMocks("admin");
    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001", ownerDisabled: true }, deps);
    const texts = getSectionTexts(view.blocks as KnownBlock[]);
    const claimSection = texts.find((t) => t.includes("inactive"));
    assert.ok(claimSection);
  });

  it("does not show claim ownership for member when owner is disabled", async () => {
    setDefaultMocks("member");
    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001", ownerDisabled: true }, deps);
    const texts = getSectionTexts(view.blocks as KnownBlock[]);
    const claimSection = texts.find((t) => t.includes("inactive"));
    assert.equal(claimSection, undefined);
  });

  it("exposes the See-roles button for admins (role management moved to a modal)", async () => {
    setDefaultMocks("admin");
    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001" }, deps);
    const actionIds = getActionIds(view.blocks as KnownBlock[]);
    const headers = getHeaderTexts(view.blocks as KnownBlock[]);
    assert.ok(actionIds.includes("home_open_roles"));
    assert.ok(!headers.includes("Role Management"));
  });

  it("hides the See-roles button for members", async () => {
    setDefaultMocks("member");
    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001" }, deps);
    const actionIds = getActionIds(view.blocks as KnownBlock[]);
    assert.ok(!actionIds.includes("home_open_roles"));
  });

  it("includes configuration section for admins", async () => {
    setDefaultMocks("admin");
    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001" }, deps);
    const headers = getHeaderTexts(view.blocks as KnownBlock[]);
    assert.ok(headers.includes("Instructions"));
    assert.ok(headers.includes("Personal"));
  });

  it("shows configuration section for members with only Personal Preferences", async () => {
    setDefaultMocks("member");
    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001" }, deps);
    const headers = getHeaderTexts(view.blocks as KnownBlock[]);
    assert.ok(headers.includes("Personal"));
    // Members should not have any view_config_dir buttons
    const actionsBlocks = (view.blocks as KnownBlock[]).filter(isActionBlock);
    const configButtons = actionsBlocks.flatMap((b) =>
      b.elements.filter((e) =>
        (e as { action_id?: string }).action_id?.startsWith("view_config_dir:"),
      ),
    );
    assert.equal(configButtons.length, 0);
  });

  it("includes active workers section for devs", async () => {
    setDefaultMocks("dev");
    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001" }, deps);
    const headers = getHeaderTexts(view.blocks as KnownBlock[]);
    assert.ok(headers.includes("Workers"));
  });

  it("does not include active workers section for members", async () => {
    setDefaultMocks("member");
    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001" }, deps);
    const headers = getHeaderTexts(view.blocks as KnownBlock[]);
    assert.ok(!headers.includes("Workers"));
  });

  it("always includes the help section", async () => {
    setDefaultMocks("member");
    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001" }, deps);
    const headers = getHeaderTexts(view.blocks as KnownBlock[]);
    assert.ok(headers.includes("Help"));
  });

  it("always includes personal preferences button", async () => {
    setDefaultMocks("member");
    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001" }, deps);
    const actionsBlocks = (view.blocks as KnownBlock[]).filter(isActionBlock);
    const hasPrefsButton = actionsBlocks.some((b) =>
      b.elements.some((e) => (e as { action_id?: string }).action_id === "open_settings"),
    );
    assert.ok(hasPrefsButton);
  });

  it("includes migration error banner when errors exist", async () => {
    setDefaultMocks("member");
    const deps = makeDeps();
    mockGetMigrationErrors.mockImplementation(() => [
      {
        migrationName: "test-migration",
        version: 1,
        error: "something failed",
        timestamp: Date.now(),
      },
    ]);
    const view = await buildHomeView({ userId: "U001" }, deps);
    const texts = getSectionTexts(view.blocks as KnownBlock[]);
    const banner = texts.find((t) => t.includes("Migration Error"));
    assert.ok(banner);
    assert.ok(banner.includes("test-migration"));
  });

  it("adds admin guidance in migration banner for admin users", async () => {
    setDefaultMocks("admin");
    const deps = makeDeps();
    mockGetMigrationErrors.mockImplementation(() => [
      {
        migrationName: "test-migration",
        version: 1,
        error: "something failed",
        timestamp: Date.now(),
      },
    ]);
    const view = await buildHomeView({ userId: "U001" }, deps);
    const texts = getSectionTexts(view.blocks as KnownBlock[]);
    const banner = texts.find((t) => t.includes("Migration Error"));
    assert.ok(banner);
    assert.ok(banner.includes("Check the logs"));
  });

  it("ends with spacer blocks to work around Slack rendering bug", async () => {
    setDefaultMocks("member");
    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001" }, deps);
    const blocks = view.blocks as KnownBlock[];
    const lastFive = blocks.slice(-5);
    assert.equal(lastFive[0].type, "divider");
    for (let i = 1; i < 5; i++) {
      assert.equal(lastFive[i].type, "context");
    }
  });
});

// ============================================================================
// buildRoleManagementSection
// ============================================================================

describe("buildHomeView — open code channels", () => {
  it("adds the open code channels section for a dev", async () => {
    setDefaultMocks("dev");
    const section: KnownBlock[] = [
      { type: "divider" },
      { type: "section", text: { type: "mrkdwn", text: "*code channels marker*" } },
    ];
    codeChannelsSectionMock.mockResolvedValue(section);

    const view = await buildHomeView({ userId: "U001" }, makeDeps());

    expect(codeChannelsSectionMock).toHaveBeenCalledWith("U001", false);
    assert.ok(getSectionTexts(view.blocks as KnownBlock[]).includes("*code channels marker*"));
  });

  it("tells the section an admin is viewing", async () => {
    setDefaultMocks("admin");
    codeChannelsSectionMock.mockResolvedValue([]);

    await buildHomeView({ userId: "U001" }, makeDeps());

    expect(codeChannelsSectionMock).toHaveBeenCalledWith("U001", true);
  });

  it("does not build the section for a member", async () => {
    setDefaultMocks("member");

    await buildHomeView({ userId: "U001" }, makeDeps());

    expect(codeChannelsSectionMock).not.toHaveBeenCalled();
  });
});

describe("buildRoleManagementSection", () => {
  beforeEach(() => {
    setDefaultMocks("owner");
  });

  it("starts with a Role Management header", async () => {
    const deps = makeDeps();
    const blocks = await buildRoleManagementSection("owner", deps);
    assert.equal(blocks[0].type, "header");
    const headerBlock = blocks[0] as KnownBlock & { text: { text: string } };
    assert.equal(headerBlock.text.text, "Role Management");
  });

  it("shows owner with transfer button when user is owner", async () => {
    const deps = makeDeps();
    const blocks = await buildRoleManagementSection("owner", deps);
    const ownerSection = blocks.find((b) => {
      if (b.type !== "section") return false;
      const section = b as KnownBlock & { text?: { text: string } };
      return section.text?.text?.includes("Owner:");
    });
    assert.ok(ownerSection);
    const sectionWithAccessory = ownerSection as { accessory?: { action_id: string } };
    assert.equal(sectionWithAccessory.accessory?.action_id, "transfer_ownership");
  });

  it("shows owner without transfer button for non-owner admin", async () => {
    const deps = makeDeps();
    const blocks = await buildRoleManagementSection("admin", deps);
    const ownerSection = blocks.find((b) => {
      if (b.type !== "section") return false;
      const section = b as KnownBlock & { text?: { text: string } };
      return section.text?.text?.includes("Owner:");
    });
    assert.ok(ownerSection);
    const sectionWithAccessory = ownerSection as { accessory?: unknown };
    assert.equal(sectionWithAccessory.accessory, undefined);
  });

  it("shows admins list with add button", async () => {
    const deps = makeDeps();
    const blocks = await buildRoleManagementSection("owner", deps);
    const adminSection = blocks.find((b) => {
      if (b.type !== "section") return false;
      const section = b as KnownBlock & { text?: { text: string } };
      return section.text?.text?.includes("Admins:");
    });
    assert.ok(adminSection);
    const adminActions = blocks.find((b) => {
      if (!isActionBlock(b)) return false;
      return b.elements.some((e) => (e as { action_id?: string }).action_id === "add_admin");
    });
    assert.ok(adminActions);
  });

  it("shows remove admin button when admins exist", async () => {
    const deps = makeDeps();
    mockLoadRoles.mockImplementation(async () => ({
      owner: "U_OWNER",
      admins: ["U_ADMIN1"],
      devs: [],
    }));
    const blocks = await buildRoleManagementSection("owner", deps);
    const adminActions = blocks.find((b) => {
      if (!isActionBlock(b)) return false;
      return b.elements.some((e) => (e as { action_id?: string }).action_id === "remove_admin");
    });
    assert.ok(adminActions);
  });

  it("does not show remove admin button when no admins", async () => {
    const deps = makeDeps();
    const blocks = await buildRoleManagementSection("owner", deps);
    const allActionElements = blocks.filter(isActionBlock).flatMap((b) => b.elements);
    const removeAdmin = allActionElements.find(
      (e) => (e as { action_id?: string }).action_id === "remove_admin",
    );
    assert.equal(removeAdmin, undefined);
  });

  it("shows devs list with add button", async () => {
    const deps = makeDeps();
    const blocks = await buildRoleManagementSection("owner", deps);
    const devSection = blocks.find((b) => {
      if (b.type !== "section") return false;
      const section = b as KnownBlock & { text?: { text: string } };
      return section.text?.text?.includes("Devs:");
    });
    assert.ok(devSection);
    const devActions = blocks.find((b) => {
      if (!isActionBlock(b)) return false;
      return b.elements.some((e) => (e as { action_id?: string }).action_id === "add_dev");
    });
    assert.ok(devActions);
  });

  it("shows remove dev button when devs exist", async () => {
    const deps = makeDeps();
    mockLoadRoles.mockImplementation(async () => ({
      owner: "U_OWNER",
      admins: [],
      devs: ["U_DEV1"],
    }));
    const blocks = await buildRoleManagementSection("owner", deps);
    const devActions = blocks.find((b) => {
      if (!isActionBlock(b)) return false;
      return b.elements.some((e) => (e as { action_id?: string }).action_id === "remove_dev");
    });
    assert.ok(devActions);
  });

  it("ends with a divider", async () => {
    const deps = makeDeps();
    const blocks = await buildRoleManagementSection("owner", deps);
    assert.equal(blocks[blocks.length - 1].type, "divider");
  });
});

// ============================================================================
// buildConfigurationSection
// ============================================================================

describe("buildConfigurationSection", () => {
  const cfgOpts = (
    extra: Partial<ConfigurationSectionOptions> = {},
  ): ConfigurationSectionOptions => ({
    showEditButtons: false,
    showRolesButton: false,
    showInvestigationsButton: false,
    showAutoRespondButton: false,
    showSchedulesButton: false,
    showSkillsButton: false,
    showPluginsButton: false,
    showMcpButton: false,
    showStatusButton: false,
    ...extra,
  });

  beforeEach(() => {
    setDefaultMocks("admin");
  });

  it("renders the See-buttons for the enabled sections with their action_ids", () => {
    const deps = makeDeps();
    const blocks = buildConfigurationSection(
      cfgOpts({
        showRolesButton: true,
        showAutoRespondButton: true,
        showSchedulesButton: true,
        showSkillsButton: true,
      }),
      deps,
    );
    const actionIds = blocks
      .filter(isActionBlock)
      .flatMap((b) => b.elements)
      .map((e) => (e as { action_id?: string }).action_id);
    assert.ok(actionIds.includes("home_open_roles"));
    assert.ok(actionIds.includes("home_open_auto_respond"));
    assert.ok(actionIds.includes("home_open_schedules"));
    assert.ok(actionIds.includes("home_open_skills"));
  });

  it("omits a See-button when its section flag is false", () => {
    const deps = makeDeps();
    const blocks = buildConfigurationSection(cfgOpts({ showRolesButton: true }), deps);
    const actionIds = blocks
      .filter(isActionBlock)
      .flatMap((b) => b.elements)
      .map((e) => (e as { action_id?: string }).action_id);
    assert.ok(actionIds.includes("home_open_roles"));
    assert.ok(!actionIds.includes("home_open_skills"));
    assert.ok(!actionIds.includes("home_open_schedules"));
  });

  it("starts with an Instructions group header when edit buttons are shown", () => {
    const deps = makeDeps();
    const blocks = buildConfigurationSection(cfgOpts({ showEditButtons: true }), deps);
    assert.equal(blocks[0].type, "header");
    const headerBlock = blocks[0] as KnownBlock & { text: { text: string } };
    assert.equal(headerBlock.text.text, "Instructions");
  });

  it("renders directory buttons in a single actions row", () => {
    const deps = makeDeps();
    mockListInstructionFiles.mockImplementation(() => ({
      roles: [{ role: "member", files: [], topics: [] }],
      preAnalysis: [],
      repos: [],
    }));
    const blocks = buildConfigurationSection(cfgOpts({ showEditButtons: true }), deps);
    const actionsBlocks = blocks.filter(isActionBlock);
    assert.ok(actionsBlocks.length > 0);
    assert.ok(actionsBlocks[0].elements.length > 0);
  });

  it("includes repo directory buttons alongside role buttons", () => {
    const deps = makeDeps();
    mockListInstructionFiles.mockImplementation(() => ({
      roles: [{ role: "member", files: [], topics: [] }],
      preAnalysis: [],
      repos: [
        {
          repo: "my-repo",
          files: [
            { file: "test.md", status: "default" },
            { file: "other.md", status: "default" },
          ],
        },
      ],
    }));
    const blocks = buildConfigurationSection(cfgOpts({ showEditButtons: true }), deps);
    const actionsBlocks = blocks.filter(isActionBlock);
    const allElements = actionsBlocks.flatMap((b) => b.elements);
    const repoButtons = allElements.filter((e) => (e as { value?: string }).value === "my-repo");
    assert.equal(repoButtons.length, 1);
  });

  it("shows chat hint at the end", () => {
    const deps = makeDeps();
    const blocks = buildConfigurationSection(cfgOpts({ showEditButtons: true }), deps);
    const contextBlocks = blocks.filter((b) => b.type === "context");
    assert.ok(
      contextBlocks.some((b) => {
        const contextBlock = b as KnownBlock & { elements: { text?: string }[] };
        const text = contextBlock.elements[0]?.text ?? "";
        return text.includes("Chat with me");
      }),
    );
  });

  it("ends with a divider", () => {
    const deps = makeDeps();
    const blocks = buildConfigurationSection(cfgOpts({ showEditButtons: true }), deps);
    assert.equal(blocks[blocks.length - 1].type, "divider");
  });

  it("shows only Personal Preferences when showEditButtons is false", () => {
    const deps = makeDeps();
    const blocks = buildConfigurationSection(cfgOpts({ showEditButtons: false }), deps);
    const actionsBlocks = blocks.filter(isActionBlock);
    const allElements = actionsBlocks.flatMap((b) => b.elements);
    const configButtons = allElements.filter((e) =>
      (e as { action_id?: string }).action_id?.startsWith("view_config_dir:"),
    );
    assert.equal(configButtons.length, 0);
    const prefsButton = allElements.find(
      (e) => (e as { action_id?: string }).action_id === "open_settings",
    );
    assert.ok(prefsButton);
  });

  it("hides chat hint when showEditButtons is false", () => {
    const deps = makeDeps();
    const blocks = buildConfigurationSection(cfgOpts({ showEditButtons: false }), deps);
    const contextBlocks = blocks.filter((b) => b.type === "context");
    const chatHint = contextBlocks.find((b) => {
      const contextBlock = b as KnownBlock & { elements: { text?: string }[] };
      const text = contextBlock.elements[0]?.text ?? "";
      return text.includes("Chat with me");
    });
    assert.equal(chatHint, undefined);
  });
});

describe("buildWorkersModalView", () => {
  beforeEach(() => {
    setDefaultMocks("member");
  });

  function depsWithRepo(repo: string): HomeTabDeps {
    return {
      ...makeDeps(),
      getWorkerPoolSnapshot: () => ({
        reusable: true,
        byRepo: [
          {
            repo,
            idle: 1,
            busy: 0,
            initializing: 0,
            quarantined: 0,
            failed: 0,
            queueDepth: 0,
            workers: [
              {
                id: "worker-7",
                status: "idle",
                currentBranch: "feat/x",
                claimedBy: null,
                setupComplete: true,
                setupVersionHash: null,
                lastUsedAt: new Date("2026-04-01"),
                createdAt: new Date("2026-04-01"),
              },
            ],
            queued: [],
          },
        ],
      }),
    };
  }

  it("is a workers_modal_view modal holding the repo's lines", () => {
    const view = buildWorkersModalView("api", depsWithRepo("api"));
    assert.equal(view.type, "modal");
    assert.equal(view.callback_id, "workers_modal_view");
    assert.ok(isModalView(view));
    assert.equal(view.title?.text, "Workers: api");
    assert.ok(JSON.stringify(view.blocks).includes("worker-7"));
  });

  it("keeps the title within 24 characters for a long repo name", () => {
    const repo = "a-very-long-repository-name";
    const view = buildWorkersModalView(repo, depsWithRepo(repo));
    assert.ok(isModalView(view));
    assert.ok((view.title?.text.length ?? 0) <= 24);
  });
});

// ============================================================================
// buildMcpModalView / buildPluginsModalView (relocated from the Status section)
// ============================================================================

describe("buildMcpModalView", () => {
  beforeEach(() => {
    setDefaultMocks("member");
  });

  it("is an mcp_modal_view modal", () => {
    const view = buildMcpModalView("member", makeDeps());
    assert.equal(view.callback_id, "mcp_modal_view");
  });

  describe("with a server restricted to admins", () => {
    function mcpBlockFor(role: UserRole): string | undefined {
      const deps = makeDeps();
      mockGetConfiguredMcpServerNames.mockImplementation(() => ["filesystem", "prod-db"]);
      mockGetConfig.mockImplementation(() => ({
        ...defaultConfig(),
        mcpServers: {
          "prod-db": { alwaysLoad: true, description: "Prod database", minRole: "admin" },
        },
      }));
      const view = buildMcpModalView(role, deps);
      return getSectionTexts(view.blocks as KnownBlock[]).find((t) => t.includes("MCP Servers"));
    }

    it("hides it from a member", () => {
      const block = mcpBlockFor("member");
      assert.ok(block);
      assert.ok(block.includes("filesystem"));
      assert.ok(!block.includes("prod-db"));
    });

    it("shows the empty state when every configured server is hidden", () => {
      const deps = makeDeps();
      mockGetConfiguredMcpServerNames.mockImplementation(() => ["prod-db"]);
      mockGetConfig.mockImplementation(() => ({
        ...defaultConfig(),
        mcpServers: {
          "prod-db": { alwaysLoad: true, description: "Prod database", minRole: "admin" },
        },
      }));
      const view = buildMcpModalView("member", deps);
      const texts = getSectionTexts(view.blocks as KnownBlock[]);
      assert.ok(texts.some((t) => t.includes("No MCP servers")));
      assert.ok(!texts.some((t) => t.includes("MCP Servers")));
    });

    it("shows it to an admin", () => {
      const block = mcpBlockFor("admin");
      assert.ok(block);
      assert.ok(block.includes("filesystem"));
      assert.ok(block.includes("prod-db"));
    });
  });

  it("lists configured MCP servers", () => {
    const deps = makeDeps();
    mockGetConfiguredMcpServerNames.mockImplementation(() => ["filesystem", "github"]);
    const view = buildMcpModalView("member", deps);
    const texts = getSectionTexts(view.blocks as KnownBlock[]);
    const mcpBlock = texts.find((t) => t.includes("MCP Servers"));
    assert.ok(mcpBlock);
    assert.ok(mcpBlock.includes("filesystem"));
    assert.ok(mcpBlock.includes("github"));
  });

  it("marks failed MCP servers with a warning", () => {
    const deps = makeDeps();
    mockGetConfiguredMcpServerNames.mockImplementation(() => ["filesystem", "github"]);
    mockGetFailedMcpServers.mockImplementation(() => new Set(["github"]));
    const view = buildMcpModalView("member", deps);
    const texts = getSectionTexts(view.blocks as KnownBlock[]);
    const mcpBlock = texts.find((t) => t.includes("MCP Servers"));
    assert.ok(mcpBlock);
    assert.ok(mcpBlock.includes("github :warning:"));
    assert.ok(!mcpBlock.includes("filesystem :warning:"));
  });

  it("shows an empty-state when none configured", () => {
    const deps = makeDeps();
    mockGetConfiguredMcpServerNames.mockImplementation(() => []);
    const view = buildMcpModalView("member", deps);
    const texts = getSectionTexts(view.blocks as KnownBlock[]);
    assert.ok(texts.some((t) => t.includes("No MCP servers")));
  });
});

describe("buildPluginsModalView", () => {
  beforeEach(() => {
    setDefaultMocks("member");
  });

  it("is a plugins_modal_view modal", () => {
    const view = buildPluginsModalView("member", makeDeps());
    assert.equal(view.callback_id, "plugins_modal_view");
  });

  it("groups skill plugins into Eager and Lazy sections", () => {
    const deps = makeDeps();
    mockDiscoverSkillPluginInfo.mockImplementation(() => [
      { name: "devtools", path: "/a", skillCount: 2, lazyLoad: false },
      { name: "marketingskills", path: "/b", skillCount: 32, lazyLoad: true },
    ]);
    const view = buildPluginsModalView("member", deps);
    const texts = getSectionTexts(view.blocks as KnownBlock[]);
    const pluginBlock = texts.find((t) => t.includes("Skill Plugins"));
    assert.ok(pluginBlock);
    assert.ok(pluginBlock.includes("Eager"));
    assert.ok(pluginBlock.includes("Lazy"));
    assert.ok(pluginBlock.includes("devtools"));
    assert.ok(pluginBlock.includes("marketingskills"));
  });

  it("shows clack plugin rows", () => {
    const deps = makeDeps();
    mockGetLoadedClackPlugins.mockImplementation(() => [
      { name: "trivia", toolCount: 5, errors: [] },
    ]);
    const view = buildPluginsModalView("member", deps);
    const texts = getSectionTexts(view.blocks as KnownBlock[]);
    assert.ok(texts.some((t) => t.includes("trivia") && t.includes("5 tools")));
  });

  it("renders a per-plugin error banner for admins", () => {
    const deps = makeDeps();
    mockGetLoadedClackPlugins.mockImplementation(() => [
      { name: "trivia", toolCount: 0, errors: ["Trivia requires the cron scheduler."] },
    ]);
    const view = buildPluginsModalView("admin", deps);
    const blocks = view.blocks as KnownBlock[];
    const contextBlock = blocks.find(
      (b): b is KnownBlock & { type: "context"; elements: { type: string; text: string }[] } =>
        b.type === "context" &&
        (b as { elements?: { type: string; text: string }[] }).elements?.some(
          (e) => e.type === "mrkdwn" && e.text.includes("Trivia requires the cron scheduler"),
        ) === true,
    );
    assert.ok(contextBlock, "expected an error banner for admins");
  });

  it("hides the error banner for non-admins", () => {
    const deps = makeDeps();
    mockGetLoadedClackPlugins.mockImplementation(() => [
      { name: "trivia", toolCount: 0, errors: ["Trivia requires the cron scheduler."] },
    ]);
    const view = buildPluginsModalView("member", deps);
    const blocks = view.blocks as KnownBlock[];
    assert.equal(
      blocks.filter((b) => b.type === "context").length,
      0,
      "non-admins should not see the error banner",
    );
  });

  it("shows an empty-state when nothing is loaded", () => {
    const deps = makeDeps();
    mockDiscoverSkillPluginInfo.mockImplementation(() => []);
    mockGetLoadedClackPlugins.mockImplementation(() => []);
    const view = buildPluginsModalView("member", deps);
    const texts = getSectionTexts(view.blocks as KnownBlock[]);
    assert.ok(texts.some((t) => t.includes("No plugins")));
  });
});

describe("buildStatusModalView", () => {
  beforeEach(() => {
    setDefaultMocks("member");
  });

  it("is a status_modal_view modal", () => {
    const view = buildStatusModalView("member", makeDeps());
    assert.equal(view.callback_id, "status_modal_view");
  });

  it("lists repositories", () => {
    const deps = makeDeps();
    mockGetVisibleRepos.mockImplementation(() => [
      { name: "my-repo", url: "u", description: "Test repo" },
    ]);
    const view = buildStatusModalView("member", deps);
    const texts = getSectionTexts(view.blocks as KnownBlock[]);
    assert.ok(texts.some((t) => t.includes("my-repo")));
  });

  it("shows access tags for dev+ but not members", () => {
    const deps = makeDeps();
    mockCanRequestChanges.mockImplementation(() => true);
    mockGetVisibleRepos.mockImplementation(() => [
      { name: "my-repo", url: "u", description: "d", access: { read: "member" as UserRole } },
    ]);
    mockCanWriteRepo.mockImplementation(() => false);
    const devView = buildStatusModalView("dev", deps);
    const devRepo = getSectionTexts(devView.blocks as KnownBlock[]).find((t) =>
      t.includes("my-repo"),
    );
    assert.ok(devRepo?.includes("read: all"));

    mockCanRequestChanges.mockImplementation(() => false);
    const memberView = buildStatusModalView("member", deps);
    const memberRepo = getSectionTexts(memberView.blocks as KnownBlock[]).find((t) =>
      t.includes("my-repo"),
    );
    assert.ok(!memberRepo?.includes("read:"));
  });

  it("always shows the reaction trigger method", () => {
    const deps = makeDeps();
    const view = buildStatusModalView("member", deps);
    const texts = getSectionTexts(view.blocks as KnownBlock[]);
    const triggerBlock = texts.find((t) => t.includes("Trigger Methods"));
    assert.ok(triggerBlock);
    assert.ok(triggerBlock.includes("Reaction"));
  });
});

// ============================================================================
// buildHelpSection
// ============================================================================

describe("buildHelpSection", () => {
  beforeEach(() => {
    setDefaultMocks("member");
  });

  it("starts with a Help header", () => {
    const deps = makeDeps();
    const blocks = buildHelpSection(deps);
    assert.equal(blocks[0].type, "header");
    const headerBlock = blocks[0] as KnownBlock & { text: { text: string } };
    assert.equal(headerBlock.text.text, "Help");
  });

  it("always includes reaction trigger instruction", () => {
    const deps = makeDeps();
    const blocks = buildHelpSection(deps);
    const texts = getSectionTexts(blocks);
    const instructions = texts.find((t) => t.includes("Reaction"));
    assert.ok(instructions);
  });

  it("includes DM instruction when enabled", () => {
    const deps = makeDeps();
    mockGetConfig.mockImplementation(() => ({
      ...defaultConfig(),
      directMessages: { enabled: true, dmType: "assistant" },
    }));
    const blocks = buildHelpSection(deps);
    const texts = getSectionTexts(blocks);
    const instructions = texts.find((t) => t.includes("Direct Message"));
    assert.ok(instructions);
  });

  it("includes mention instruction when enabled", () => {
    const deps = makeDeps();
    mockGetConfig.mockImplementation(() => ({
      ...defaultConfig(),
      mentions: { enabled: true },
    }));
    const blocks = buildHelpSection(deps);
    const texts = getSectionTexts(blocks);
    const instructions = texts.find((t) => t.includes("Mention"));
    assert.ok(instructions);
  });

  it("does not include DM instruction when disabled", () => {
    const deps = makeDeps();
    mockGetConfig.mockImplementation(() => ({
      ...defaultConfig(),
      directMessages: { enabled: false, dmType: "assistant" },
    }));
    const blocks = buildHelpSection(deps);
    const texts = getSectionTexts(blocks);
    const instructions = texts.find((t) => t.includes("Direct Message"));
    assert.equal(instructions, undefined);
  });

  it("does not include mention instruction when disabled", () => {
    const deps = makeDeps();
    mockGetConfig.mockImplementation(() => ({
      ...defaultConfig(),
      mentions: { enabled: false },
    }));
    const blocks = buildHelpSection(deps);
    const texts = getSectionTexts(blocks);
    const instructions = texts.find((t) => t.includes("@mention"));
    assert.equal(instructions, undefined);
  });
});

// ============================================================================
// buildSettingsModal
// ============================================================================

describe("buildSettingsModal", () => {
  beforeEach(() => {
    setDefaultMocks("member");
  });

  it("returns a modal view", async () => {
    const deps = makeDeps();
    mockGetReactionDelivery.mockImplementation(async () => "dm");
    mockGetUserPreference.mockImplementation(async () => true);
    const modal = await buildSettingsModal("U001", deps);
    assert.equal(modal.type, "modal");
  });

  it("sets reaction delivery to dm when stored", async () => {
    const deps = makeDeps();
    mockGetReactionDelivery.mockImplementation(async () => "dm");
    mockGetUserPreference.mockImplementation(async () => false);
    const modal = await buildSettingsModal("U001", deps);
    const blocks = modal.blocks as KnownBlock[];
    const responseDeliveryBlock = blocks.find((b) => {
      const blockWithId = b as { block_id?: string };
      return blockWithId.block_id === "response_delivery_block";
    });
    assert.ok(responseDeliveryBlock);
  });

  it("sets notify on response when preference is true", async () => {
    const deps = makeDeps();
    mockGetReactionDelivery.mockImplementation(async () => "thread");
    mockGetUserPreference.mockImplementation(async () => true);
    const modal = await buildSettingsModal("U001", deps);
    const blocks = modal.blocks as KnownBlock[];
    const notifyBlock = blocks.find((b) => {
      const blockWithId = b as { block_id?: string };
      return blockWithId.block_id === "notify_on_response_block";
    });
    assert.ok(notifyBlock);
  });

  it("includes investigation tag block", async () => {
    const deps = makeDeps();
    mockGetReactionDelivery.mockImplementation(async () => "dm");
    mockGetUserPreference.mockImplementation(async () => false);
    const modal = await buildSettingsModal("U001", deps);
    const blocks = modal.blocks as KnownBlock[];
    const tagBlock = blocks.find((b) => {
      const blockWithId = b as { block_id?: string };
      return blockWithId.block_id === "investigation_tag_block";
    });
    assert.ok(tagBlock);
  });

  it("includes investigation breadcrumb block", async () => {
    const deps = makeDeps();
    mockGetReactionDelivery.mockImplementation(async () => "dm");
    mockGetUserPreference.mockImplementation(async () => false);
    const modal = await buildSettingsModal("U001", deps);
    const blocks = modal.blocks as KnownBlock[];
    const breadcrumbBlock = blocks.find((b) => {
      const blockWithId = b as { block_id?: string };
      return blockWithId.block_id === "investigation_breadcrumb_block";
    });
    assert.ok(breadcrumbBlock);
  });

  it("renders plugin preference section with checkbox when preferences provided", async () => {
    const deps = makeDeps();
    mockGetReactionDelivery.mockImplementation(async () => "dm");
    mockGetUserPreference.mockImplementation(async () => false);

    const sliceValue: { [key: string]: boolean } = { "game:daily": true };
    deps.getLoadedPluginPreferences = () => [
      {
        plugin: "trivia",
        preferences: {
          title: "prefs.title",
          fields: [
            {
              key: "game:daily",
              type: "toggle",
              label: "Daily Trivia",
              default: false,
            },
          ],
          schema: z.record(z.string(), z.boolean()),
          translate: (key: string) => (key === "prefs.title" ? "Localized Reminders" : key),
        },
      },
    ];
    deps.getPluginPreferenceSlice = async () => sliceValue;

    const modal = await buildSettingsModal("U001", deps);
    const blocks = modal.blocks as KnownBlock[];
    const pluginBlock = blocks.find(
      (b): b is KnownBlock & { block_id?: string } =>
        b.block_id === "plugin_pref:trivia:game:daily",
    );
    assert.ok(pluginBlock);
    // The section header uses the localized title, not the raw plugin name.
    assert.match(JSON.stringify(blocks), /Localized Reminders/);
    assert.doesNotMatch(JSON.stringify(blocks), /\*trivia\*/);
  });

  it("falls back to the raw label key when the plugin translate throws", async () => {
    const deps = makeDeps();
    mockGetReactionDelivery.mockImplementation(async () => "dm");
    mockGetUserPreference.mockImplementation(async () => false);

    deps.getLoadedPluginPreferences = () => [
      {
        plugin: "trivia",
        preferences: {
          fields: [
            {
              key: "revealReminders",
              type: "toggle",
              label: "reveal.reminders.label",
              default: false,
            },
          ],
          schema: z.object({ revealReminders: z.boolean() }),
          translate: () => {
            throw new Error("missing dictionary");
          },
        },
      },
    ];
    deps.getPluginPreferenceSlice = async () => null;

    const modal = await buildSettingsModal("U001", deps);
    const blocks = modal.blocks as KnownBlock[];
    const pluginBlock = blocks.find(
      (b): b is KnownBlock & { block_id?: string } =>
        b.block_id === "plugin_pref:trivia:revealReminders",
    );
    // The modal still renders the field, using the raw key as the visible label.
    assert.ok(pluginBlock);
    assert.match(JSON.stringify(pluginBlock), /reveal\.reminders\.label/);
  });

  it("skips plugin section when no preferences registered", async () => {
    const deps = makeDeps();
    mockGetReactionDelivery.mockImplementation(async () => "dm");
    mockGetUserPreference.mockImplementation(async () => false);
    deps.getLoadedPluginPreferences = () => [];

    const modal = await buildSettingsModal("U001", deps);
    const blocks = modal.blocks as KnownBlock[];
    const pluginBlocks = blocks.filter((b): b is KnownBlock & { block_id?: string } =>
      (b.block_id as string)?.startsWith("plugin_pref:"),
    );
    assert.equal(pluginBlocks.length, 0);
  });
});

// ============================================================================
// buildUserSelectModal
// ============================================================================

describe("buildUserSelectModal", () => {
  it("returns a modal view", () => {
    const modal = buildUserSelectModal("Select a User", "my_action", "Choose a user");
    assert.equal(modal.type, "modal");
    assert.equal(modal.callback_id, "my_action");
  });

  it("sets callback_id from action", () => {
    const modal = buildUserSelectModal("Title", "custom_action", "placeholder");
    assert.equal(modal.callback_id, "custom_action");
  });
});

// ============================================================================
// buildRemoveUserModal
// ============================================================================

describe("buildRemoveUserModal", () => {
  it("returns a modal view with the given callback_id", () => {
    const view = buildRemoveUserModal("Remove Admin", "remove_admin_modal", ["U001", "U002"]);
    assert.equal(view.type, "modal");
    if (isModalView(view)) {
      assert.equal(view.callback_id, "remove_admin_modal");
    }
  });

  it("uses the title as modal title", () => {
    const view = buildRemoveUserModal("Remove Admin", "remove_admin_modal", ["U001"]);
    if (isModalView(view)) {
      assert.ok(view.title);
      assert.equal(view.title.text, "Remove Admin");
    }
  });

  it("has Remove as submit button text", () => {
    const view = buildRemoveUserModal("Remove Admin", "remove_admin_modal", ["U001"]);
    if (isModalView(view)) {
      assert.ok(view.submit);
      assert.equal(view.submit.text, "Remove");
    }
  });

  it("creates static_select options from user list", () => {
    const view = buildRemoveUserModal("Remove Admin", "remove_admin_modal", ["U001", "U002"]);
    const blocks = view.blocks as KnownBlock[];
    const inputBlock = blocks.find(isInputBlock);
    assert.ok(inputBlock);
    if (inputBlock && "element" in inputBlock) {
      const element = inputBlock.element as { type?: string; options?: Array<{ value: string }> };
      assert.equal(element.type, "static_select");
      assert.ok(element.options);
      assert.equal(element.options.length, 2);
      assert.equal(element.options[0].value, "U001");
      assert.equal(element.options[1].value, "U002");
    }
  });
});

// ============================================================================
// buildConfigFilePickerModal
// ============================================================================

describe("buildConfigFilePickerModal", () => {
  it("returns a modal view", () => {
    const modal = buildConfigFilePickerModal("member", [], false);
    assert.equal(modal.type, "modal");
  });

  it("shows file list when provided", () => {
    const files = [{ filename: "file1.md", sourceLabel: "", effectiveLength: 100 }];
    const modal = buildConfigFilePickerModal("member", files, false);
    const blocks = modal.blocks as KnownBlock[];
    assert.ok(blocks.length > 0);
  });
});

// ============================================================================
// buildConfigEditorModal
// ============================================================================

describe("buildConfigEditorModal", () => {
  it("returns a modal view", () => {
    const modal = buildConfigEditorModal("member", "identity.md", "content", "default-only");
    assert.equal(modal.type, "modal");
  });

  it("sets content to provided text", () => {
    const content = "test content here";
    const modal = buildConfigEditorModal("member", "identity.md", content, "default-only");
    const blocks = modal.blocks as KnownBlock[];
    const inputBlock = blocks.find((b) => b.type === "input");
    assert.ok(inputBlock);
  });
});

// ============================================================================
// buildConfigCreateFileModal
// ============================================================================

describe("buildConfigCreateFileModal", () => {
  it("returns a modal view", () => {
    const modal = buildConfigCreateFileModal("member");
    assert.equal(modal.type, "modal");
  });

  it("has input for file creation", () => {
    const modal = buildConfigCreateFileModal("admin");
    const blocks = modal.blocks as KnownBlock[];
    const inputs = blocks.filter((b) => b.type === "input");
    assert.ok(inputs.length > 0);
  });
});

// ============================================================================
// Home Tab — skipConditions on scheduled messages
// ============================================================================

describe("buildHomeView — Scheduled Messages skipConditions", () => {
  const buildHomeView = renderSchedulesAsView;

  function baseJob(overrides: Partial<CronJob> = {}): CronJob {
    return {
      id: "job-1",
      cronExpression: "0 9 * * *",
      channel: "C456",
      prompt: "Summarize PRs",
      createdBy: "U001",
      createdAt: new Date().toISOString(),
      enabled: true,
      timezone: "UTC",
      ...overrides,
    };
  }

  function findContextTexts(view: View): string[] {
    const blocks = view.blocks as KnownBlock[];
    const texts: string[] = [];
    for (const block of blocks) {
      if (block.type === "context") {
        for (const el of block.elements) {
          if (el.type === "mrkdwn") {
            texts.push(el.text);
          }
        }
      }
    }
    return texts;
  }

  it("does NOT render a skip-conditions context line on the home page (edit modal only)", async () => {
    setDefaultMocks("member");
    mockGetJobs.mockImplementation(async () => [baseJob({ skipConditions: "Skip on weekends" })]);

    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001" }, deps);
    const texts = findContextTexts(view);
    assert.ok(
      !texts.some((t) => t.includes("Skip conditions:") || t.includes("Skip on weekends")),
      "skipConditions should only be visible inside the edit modal, not as a row label",
    );
  });

  it("passes the viewer's timezone to humanReadableSchedule", async () => {
    setDefaultMocks("member");
    mockGetJobs.mockImplementation(async () => [baseJob()]);
    mockGetUserTimezone.mockImplementation(async () => "America/New_York");

    const deps = makeDeps();
    await buildHomeView({ userId: "U001" }, deps);

    assert.ok(
      mockHumanReadableSchedule.mock.calls.some(
        (call) => call[1] === "UTC" && call[2] === "America/New_York",
      ),
      "humanReadableSchedule should receive the viewer's timezone as the third argument",
    );
  });

  it("passes undefined viewer timezone through when the viewer has none", async () => {
    setDefaultMocks("member");
    mockGetJobs.mockImplementation(async () => [baseJob()]);
    mockGetUserTimezone.mockImplementation(async () => undefined);

    const deps = makeDeps();
    await buildHomeView({ userId: "U001" }, deps);

    assert.ok(
      mockHumanReadableSchedule.mock.calls.every((call) => call[2] === undefined),
      "humanReadableSchedule should receive undefined when the viewer has no timezone",
    );
  });

  it("appends a 'jitter: Nm' suffix to the row when jitterMinutes is set", async () => {
    setDefaultMocks("member");
    mockGetJobs.mockImplementation(async () => [baseJob({ jitterMinutes: 5 })]);

    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001" }, deps);
    const blocks = view.blocks as KnownBlock[];
    const sections = blocks.filter((b) => b.type === "section");
    const jobLine = sections.find(
      (s) => s.text?.type === "mrkdwn" && s.text.text.includes("jitter: 5m"),
    );
    assert.ok(jobLine, "row should carry an inline 'jitter: 5m' suffix");
  });

  it("omits the jitter suffix when the job has no jitter", async () => {
    setDefaultMocks("member");
    mockGetJobs.mockImplementation(async () => [baseJob()]);

    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001" }, deps);
    const blocks = view.blocks as KnownBlock[];
    const sections = blocks.filter((b) => b.type === "section");
    assert.ok(
      !sections.some((s) => s.text?.type === "mrkdwn" && s.text.text.includes("jitter:")),
      "no jitter suffix should render when jitterMinutes is absent",
    );
  });

  it("renders a distinct 'last run skipped' indicator for skipped status", async () => {
    setDefaultMocks("member");
    mockGetJobs.mockImplementation(async () => [baseJob({ lastRunStatus: "skipped" })]);

    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001" }, deps);
    const blocks = view.blocks as KnownBlock[];
    const sections = blocks.filter((b) => b.type === "section");
    const jobLine = sections.find(
      (s) => s.text?.type === "mrkdwn" && s.text.text.includes("last run skipped"),
    );
    assert.ok(jobLine, "should render a 'last run skipped' indicator");
  });

  it("renders 'ran without responses' for skipped status when submitResponseMode is 'skipped'", async () => {
    setDefaultMocks("member");
    mockGetJobs.mockImplementation(async () => [
      baseJob({ lastRunStatus: "skipped", submitResponseMode: "skipped" }),
    ]);

    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001" }, deps);
    const blocks = view.blocks as KnownBlock[];
    const sections = blocks.filter((b) => b.type === "section");
    const jobLine = sections.find(
      (s) => s.text?.type === "mrkdwn" && s.text.text.includes("ran without responses"),
    );
    assert.ok(jobLine, "should render 'ran without responses' indicator");
    const skippedLine = sections.find(
      (s) => s.text?.type === "mrkdwn" && s.text.text.includes("last run skipped"),
    );
    assert.ok(!skippedLine, "should NOT render 'last run skipped' for submitResponseMode=skipped");
  });

  describe("missed badge", () => {
    const missedThrough = "2026-12-07T09:00:00.000Z";
    const missedText = t("home.scheduled.missed_suffix", {
      time: slackDate(new Date(missedThrough)),
    });

    async function rowTexts(jobs: CronJob[]): Promise<string[]> {
      mockGetJobs.mockImplementation(async () => jobs);
      const view = await buildHomeView({ userId: "U001" }, makeDeps());
      const texts = findContextTexts(view);
      for (const b of view.blocks as KnownBlock[]) {
        if (b.type === "section" && b.text?.type === "mrkdwn") texts.push(b.text.text);
      }
      return texts;
    }

    it("shows the badge with the slot's time on a full row when missedThrough is after lastRunAt", async () => {
      setDefaultMocks("member");
      const texts = await rowTexts([
        baseJob({ missedThrough, lastRunAt: "2026-12-06T09:00:00.000Z" }),
      ]);
      expect(texts.some((s) => s.includes("<#C456>") && s.includes(missedText))).toBe(true);
    });

    it("shows the badge for a job that never ran", async () => {
      setDefaultMocks("member");
      const texts = await rowTexts([baseJob({ missedThrough })]);
      expect(texts.some((s) => s.includes(missedText))).toBe(true);
    });

    it("shows the badge on a restricted row", async () => {
      setDefaultMocks("member");
      const texts = await rowTexts([baseJob({ createdBy: "U999", missedThrough })]);
      const row = texts.find((s) => s.includes("<@U999>"));
      expect(row).toContain(missedText);
    });

    it("hides the badge once a later run happened", async () => {
      setDefaultMocks("member");
      const texts = await rowTexts([
        baseJob({ missedThrough, lastRunAt: "2026-12-08T09:00:00.000Z" }),
      ]);
      expect(texts.some((s) => s.includes(missedText))).toBe(false);
    });
  });

  it("hides the user-created scheduled messages subsection when cron.userSchedules is false", async () => {
    setDefaultMocks("admin");
    mockGetConfig.mockImplementation(() => ({
      ...defaultConfig(),
      cron: { enabled: true, userSchedules: false },
    }));
    mockGetJobs.mockImplementation(async () => [baseJob()]);

    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001" }, deps);
    const blocks = view.blocks as KnownBlock[];
    const headers = blocks.filter((b) => b.type === "header");
    const userHeader = headers.find(
      (h) => h.text?.type === "plain_text" && h.text.text === "Scheduled Messages",
    );
    assert.equal(
      userHeader,
      undefined,
      "Scheduled Messages (user) header should be absent when userSchedules is false",
    );
  });

  it("still renders the Plugin Scheduled Messages subsection for admins when userSchedules is false", async () => {
    setDefaultMocks("admin");
    mockGetConfig.mockImplementation(() => ({
      ...defaultConfig(),
      cron: { enabled: true, userSchedules: false },
    }));
    mockGetJobs.mockImplementation(async () => [
      baseJob({
        id: "plugin-1",
        createdBy: null,
        plugin: "trivia",
        pluginManaged: true,
        specKey: "g:question",
      }),
    ]);

    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001" }, deps);
    const blocks = view.blocks as KnownBlock[];
    const headers = blocks.filter((b) => b.type === "header");
    const pluginHeader = headers.find(
      (h) => h.text?.type === "plain_text" && h.text.text === "Plugin Scheduled Messages",
    );
    assert.ok(pluginHeader, "Plugin Scheduled Messages header should still render");
  });

  it("hides core system jobs (createdBy null, not pluginManaged) from both subsections", async () => {
    setDefaultMocks("admin");
    mockGetJobs.mockImplementation(async () => [
      baseJob({
        id: "memory-review",
        name: "Memory review",
        channel: undefined,
        createdBy: null,
        systemActor: "memory",
        specKey: "daily-review",
      }),
    ]);

    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001" }, deps);
    const blocks = view.blocks as KnownBlock[];

    const headers = blocks.filter((b) => b.type === "header");
    assert.ok(
      !headers.some(
        (h) =>
          h.text?.type === "plain_text" &&
          (h.text.text === "Scheduled Messages" || h.text.text === "Plugin Scheduled Messages"),
      ),
      "core system job should surface in neither the user nor plugin subsection",
    );
    const rendered = JSON.stringify(blocks);
    assert.ok(!rendered.includes("Memory review"), "memory review job should not render at all");
  });
});

describe("buildCronJobModal — skipConditions input", () => {
  function jobWith(overrides: Partial<CronJob> = {}): CronJob {
    return {
      id: "job-1",
      cronExpression: "0 9 * * *",
      channel: "C456",
      prompt: "Summarize PRs",
      createdBy: "U001",
      createdAt: new Date().toISOString(),
      enabled: true,
      timezone: "UTC",
      ...overrides,
    };
  }

  function findSkipConditionsInput(view: View): KnownBlock | undefined {
    const blocks = view.blocks as KnownBlock[];
    return blocks.find((b) => "block_id" in b && b.block_id === "cron_skip_conditions_block");
  }

  it("includes a skipConditions input in the modal", () => {
    const modal = buildCronJobModal(jobWith());
    const input = findSkipConditionsInput(modal);
    assert.ok(input, "modal should include the skipConditions input block");
    if (input.type === "input" && "multiline" in input.element) {
      assert.equal(input.element.multiline, true, "should be multi-line");
    }
  });

  it("pre-fills the input with the stored skipConditions value", () => {
    const modal = buildCronJobModal(jobWith({ skipConditions: "Skip if nothing changed" }));
    const input = findSkipConditionsInput(modal);
    assert.ok(input);
    if (input.type === "input" && "initial_value" in input.element) {
      assert.equal(input.element.initial_value, "Skip if nothing changed");
    }
  });

  it("leaves the input empty when the job has no skipConditions", () => {
    const modal = buildCronJobModal(jobWith());
    const input = findSkipConditionsInput(modal);
    assert.ok(input);
    if (input.type === "input" && "initial_value" in input.element) {
      assert.equal(input.element.initial_value, undefined);
    }
  });
});

describe("buildCronJobModal — jitter input", () => {
  function jobWith(overrides: Partial<CronJob> = {}): CronJob {
    return {
      id: "job-1",
      cronExpression: "0 9 * * *",
      channel: "C456",
      prompt: "Summarize PRs",
      createdBy: "U001",
      createdAt: new Date().toISOString(),
      enabled: true,
      timezone: "UTC",
      ...overrides,
    };
  }

  function findJitterInput(view: View): KnownBlock | undefined {
    const blocks = view.blocks as KnownBlock[];
    return blocks.find((b) => "block_id" in b && b.block_id === "cron_jitter_block");
  }

  it("includes an optional jitter input in the modal", () => {
    const input = findJitterInput(buildCronJobModal(jobWith()));
    assert.ok(input, "modal should include the jitter input block");
    if (input.type === "input") {
      assert.equal(input.optional, true);
    }
  });

  it("pre-fills the input with the stored jitterMinutes as a string", () => {
    const input = findJitterInput(buildCronJobModal(jobWith({ jitterMinutes: 5 })));
    assert.ok(input);
    if (input.type === "input" && "initial_value" in input.element) {
      assert.equal(input.element.initial_value, "5");
    }
  });

  it("leaves the input empty when the job has no jitter", () => {
    const input = findJitterInput(buildCronJobModal(jobWith()));
    assert.ok(input);
    if (input.type === "input" && "initial_value" in input.element) {
      assert.equal(input.element.initial_value, undefined);
    }
  });
});

describe("buildCronJobModal — replay window", () => {
  function jobWith(overrides: Partial<CronJob> = {}): CronJob {
    return {
      id: "job-1",
      cronExpression: "0 9 * * *",
      channel: "C456",
      prompt: "Summarize PRs",
      createdBy: "U001",
      createdAt: new Date().toISOString(),
      enabled: true,
      timezone: "UTC",
      ...overrides,
    };
  }

  function findReplayWindowInput(view: View): KnownBlock | undefined {
    const blocks = view.blocks as KnownBlock[];
    return blocks.find((b) => "block_id" in b && b.block_id === "cron_replay_window_block");
  }

  it("includes an optional replay-window input pre-filled from the job", () => {
    const input = findReplayWindowInput(buildCronJobModal(jobWith({ replayWindowMinutes: 90 })));
    assert.ok(input && input.type === "input" && input.element.type === "plain_text_input");
    expect(input.optional).toBe(true);
    expect(input.label.text).toBe(t("home.scheduled.replay_window_label"));
    expect(input.element.initial_value).toBe("90");
  });

  it("leaves the input empty when the job has no replay window", () => {
    const input = findReplayWindowInput(buildCronJobModal(jobWith()));
    assert.ok(input && input.type === "input" && input.element.type === "plain_text_input");
    expect(input.element.initial_value).toBeUndefined();
  });

  it("shows the window in the plugin job detail view", () => {
    const modal = buildCronJobModal(
      jobWith({ pluginManaged: true, plugin: "trivia", replayWindowMinutes: 90 }),
    );
    const texts = (modal.blocks as KnownBlock[]).flatMap((b) =>
      b.type === "section" && b.text ? [b.text.text] : [],
    );
    expect(texts).toContain(`*${t("home.scheduled.replay_window_modal_label")}*: 90m`);
  });
});

describe("buildCronJobModal — name input", () => {
  function jobWith(overrides: Partial<CronJob> = {}): CronJob {
    return {
      id: "job-1",
      cronExpression: "0 9 * * *",
      channel: "C456",
      prompt: "Summarize PRs",
      createdBy: "U001",
      createdAt: new Date().toISOString(),
      enabled: true,
      timezone: "UTC",
      ...overrides,
    };
  }

  function findNameInput(view: View): KnownBlock | undefined {
    const blocks = view.blocks as KnownBlock[];
    return blocks.find((b) => "block_id" in b && b.block_id === "cron_name_block");
  }

  it("includes a name input block as the first input", () => {
    const modal = buildCronJobModal(jobWith());
    const input = findNameInput(modal);
    assert.ok(input, "modal should include the name input block");
    if (input.type === "input" && "max_length" in input.element) {
      assert.equal(input.element.max_length, 80);
    }
  });

  it("pre-fills initial_value with the stored job.name", () => {
    const modal = buildCronJobModal(jobWith({ name: "Morning PR roundup" }));
    const input = findNameInput(modal);
    assert.ok(input);
    if (input.type === "input" && "initial_value" in input.element) {
      assert.equal(input.element.initial_value, "Morning PR roundup");
    }
  });

  it("leaves initial_value undefined when the job has no name", () => {
    const modal = buildCronJobModal(jobWith());
    const input = findNameInput(modal);
    assert.ok(input);
    if (input.type === "input" && "initial_value" in input.element) {
      assert.equal(input.element.initial_value, undefined);
    }
  });
});

describe("buildCronJobModal — creator-only checkbox", () => {
  function jobWith(overrides: Partial<CronJob> = {}): CronJob {
    return {
      id: "job-1",
      cronExpression: "0 9 * * *",
      channel: "C456",
      prompt: "Summarize PRs",
      createdBy: "U001",
      createdAt: new Date().toISOString(),
      enabled: true,
      timezone: "UTC",
      ...overrides,
    };
  }

  function findCreatorOnlyBlock(view: View): KnownBlock | undefined {
    const blocks = view.blocks as KnownBlock[];
    return blocks.find((b) => "block_id" in b && b.block_id === "cron_creator_only_block");
  }

  it("omits the checkbox unless the viewer may set it", () => {
    expect(findCreatorOnlyBlock(buildCronJobModal(jobWith(), undefined, true))).toBeUndefined();
  });

  it("shows the checkbox, labelled through t(), unticked when the switch is off", () => {
    const block = findCreatorOnlyBlock(buildCronJobModal(jobWith(), undefined, false, true));
    assert.ok(block && block.type === "input" && block.element.type === "checkboxes");
    expect(block.label.text).toBe(t("home.scheduled.modal_creator_only_label"));
    expect(block.element.options.map((o) => o.text.text)).toEqual([
      t("home.scheduled.modal_creator_only_option"),
    ]);
    expect(block.element.initial_options).toBeUndefined();
  });

  it("ticks the checkbox when the switch is on", () => {
    const block = findCreatorOnlyBlock(
      buildCronJobModal(jobWith({ creatorOnlyRun: true }), undefined, false, true),
    );
    assert.ok(block && block.type === "input" && block.element.type === "checkboxes");
    expect(block.element.initial_options?.map((o) => o.value)).toEqual(["creator_only"]);
  });
});

describe("buildHomeView — schedule name prefix", () => {
  const buildHomeView = renderSchedulesAsView;

  function baseJob(overrides: Partial<CronJob> = {}): CronJob {
    return {
      id: "job-1",
      cronExpression: "0 9 * * *",
      channel: "C456",
      prompt: "Summarize PRs",
      createdBy: "U001",
      createdAt: new Date().toISOString(),
      enabled: true,
      timezone: "UTC",
      ...overrides,
    };
  }

  function findScheduleRowText(view: View): string | undefined {
    const blocks = view.blocks as KnownBlock[];
    for (const b of blocks) {
      if (b.type === "section" && b.text?.type === "mrkdwn" && b.text.text.includes("<#C456>")) {
        return b.text.text;
      }
    }
    return undefined;
  }

  it("prepends a bold name and em-dash to the row when job.name is set", async () => {
    setDefaultMocks("member");
    mockGetJobs.mockImplementation(async () => [baseJob({ name: "Morning roundup" })]);

    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001" }, deps);
    const text = findScheduleRowText(view);
    assert.ok(text);
    assert.ok(text.startsWith("*Morning roundup* — "), `expected name prefix, got: ${text}`);
  });

  it("renders no prefix when job.name is absent", async () => {
    setDefaultMocks("member");
    mockGetJobs.mockImplementation(async () => [baseJob()]);

    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001" }, deps);
    const text = findScheduleRowText(view);
    assert.ok(text);
    assert.ok(text.startsWith("<#C456>"), `expected channel-led row, got: ${text}`);
  });

  it("strips mrkdwn special chars from the name to keep the row intact", async () => {
    setDefaultMocks("member");
    mockGetJobs.mockImplementation(async () => [
      baseJob({ name: "*Sneaky* <link> & _italic_ ~strike~" }),
    ]);

    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001" }, deps);
    const text = findScheduleRowText(view);
    assert.ok(text);
    // The opening + closing bold markers belong to the wrapping, not the name content.
    // After escape, the body between the markers should contain none of `*`, `_`, `~`, `<`, `>`, `&`.
    const match = text.match(/^\*(.+?)\* — /);
    assert.ok(match, `expected bold-wrapped name prefix, got: ${text}`);
    assert.equal(match[1], "Sneaky link  italic strike");
  });
});

describe("buildHomeView — channelless plugin schedules", () => {
  const buildHomeView = renderSchedulesAsView;

  function channellessPluginJob(overrides: Partial<CronJob> = {}): CronJob {
    return {
      id: "plugin-cl-1",
      cronExpression: "*/15 9-16 * * 1-5",
      // no channel — channelless plugin-managed job
      prompt: "Casual chatter",
      createdBy: null,
      systemActor: "plugin:casual-talk",
      plugin: "casual-talk",
      pluginManaged: true,
      specKey: "chatter",
      createdAt: new Date().toISOString(),
      enabled: true,
      timezone: "UTC",
      ...overrides,
    };
  }

  function findPluginScheduleRow(view: View): string | undefined {
    const blocks = view.blocks as KnownBlock[];
    // Find rows under the "Plugin Scheduled Messages" header — text mentions the plugin
    for (const b of blocks) {
      if (
        b.type === "section" &&
        b.text?.type === "mrkdwn" &&
        b.text.text.includes("casual-talk")
      ) {
        return b.text.text;
      }
    }
    return undefined;
  }

  it("omits any <#…> channel reference for channelless plugin rows", async () => {
    setDefaultMocks("admin");
    mockGetJobs.mockImplementation(async () => [channellessPluginJob()]);

    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001" }, deps);
    const text = findPluginScheduleRow(view);
    assert.ok(text, "expected to find the channelless plugin row");
    assert.ok(!text.includes("<#"), `row must not contain any <#…> channel mention — got: ${text}`);
    assert.ok(
      !text.includes("undefined"),
      `row must not render the literal word 'undefined' — got: ${text}`,
    );
  });

  it("preserves the bold name prefix on channelless rows", async () => {
    setDefaultMocks("admin");
    mockGetJobs.mockImplementation(async () => [channellessPluginJob({ name: "Random Chatter" })]);

    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001" }, deps);
    const text = findPluginScheduleRow(view);
    assert.ok(text);
    assert.ok(text.startsWith("*Random Chatter* — "), `expected name prefix, got: ${text}`);
  });

  it("renders the row cleanly when skipDates / skipConditions are absent (no crash)", async () => {
    setDefaultMocks("admin");
    mockGetJobs.mockImplementation(async () => [
      channellessPluginJob({ skipDates: undefined, skipConditions: undefined }),
    ]);

    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001" }, deps);
    const text = findPluginScheduleRow(view);
    assert.ok(text, "row should render without throwing");
  });

  it("uses the same row accessory as channel-bound plugin rows (no channelless-specific UX divergence)", async () => {
    setDefaultMocks("admin");
    mockGetJobs.mockImplementation(async () => [channellessPluginJob()]);

    const deps = makeDeps();
    const view = await buildHomeView({ userId: "U001" }, deps);
    const blocks = view.blocks as KnownBlock[];
    const row = blocks.find(
      (b) =>
        b.type === "section" && b.text?.type === "mrkdwn" && b.text.text.includes("casual-talk"),
    );
    assert.ok(row, "channelless plugin row must be present");
    // Whatever the accessory is for plugin rows (per existing implementation),
    // a channelless row uses the same one — this change only affects channel rendering.
    if (row.type === "section") {
      assert.ok(row.accessory, "plugin row must have an accessory");
    }
  });
});

// ============================================================================
// Scheduled Messages — viewer-relative groups (Shared, Yours, Other/Non-Accessible)
// ============================================================================

describe("buildSchedulesModalView — scheduled messages groups", () => {
  async function renderSchedules(opts: { userId: string }, deps: HomeTabDeps): Promise<View> {
    const role = await deps.getRole(opts.userId);
    return buildSchedulesModalView(opts.userId, deps.canManageRoles(role), deps);
  }

  function baseUserJob(userId: string, overrides: Partial<CronJob> = {}): CronJob {
    return {
      id: "job-1",
      cronExpression: "0 9 * * *",
      channel: "C456",
      prompt: "Test prompt",
      createdBy: userId,
      createdAt: new Date().toISOString(),
      enabled: true,
      timezone: "UTC",
      ...overrides,
    };
  }

  it("partitions jobs into Shared, Yours, and Other groups for non-admins", async () => {
    setDefaultMocks("member");
    mockGetJobs.mockImplementation(async () => [
      baseUserJob("U001", { id: "shared", editableByAnyone: true, name: "Shared Job" }),
      baseUserJob("U001", { id: "yours", name: "Your Job" }),
      baseUserJob("U002", { id: "other", name: "Other Job" }),
    ]);

    const deps = makeDeps();
    const view = await renderSchedules({ userId: "U001" }, deps);
    const rendered = JSON.stringify(view.blocks);

    assert.ok(rendered.includes("Shared Job"), "shared job should render");
    assert.ok(rendered.includes("Your Job"), "your job should render");
    assert.ok(rendered.includes("Other Job"), "other job should render");
  });

  it("hides empty groups", async () => {
    setDefaultMocks("member");
    mockGetJobs.mockImplementation(async () => [
      baseUserJob("U001", { id: "yours", name: "My Schedule" }),
    ]);

    const deps = makeDeps();
    const view = await renderSchedules({ userId: "U001" }, deps);
    const blocks = view.blocks as KnownBlock[];
    const headers = getHeaderTexts(blocks);

    assert.ok(
      headers.some((h) => h.includes("Yours")),
      "Yours group should render",
    );
    assert.ok(!headers.some((h) => h.includes("Shared")), "empty Shared group should not render");
    assert.ok(
      !headers.some((h) => h.includes("Non-Accessible")),
      "empty Non-Accessible group should not render",
    );
  });

  it("renders Non-Accessible rows for non-admins", async () => {
    setDefaultMocks("member");
    mockGetJobs.mockImplementation(async () => [
      baseUserJob("U002", { id: "other", name: "Other Job" }),
    ]);

    const deps = makeDeps();
    const view = await renderSchedules({ userId: "U001" }, deps);
    const rendered = JSON.stringify(view.blocks);

    assert.ok(rendered.includes("Other Job"), "other user job should render");
    assert.ok(rendered.includes("<@U002>"), "creator mention should be present");
  });

  it("shows the owner on shared rows to a non-admin viewer", async () => {
    setDefaultMocks("member");
    mockGetJobs.mockImplementation(async () => [
      baseUserJob("U002", { id: "shared", editableByAnyone: true, name: "Shared Job" }),
    ]);

    const deps = makeDeps();
    const view = await renderSchedules({ userId: "U001" }, deps);
    const sharedRow = JSON.stringify(view.blocks).match(/Shared Job[^"]*/)?.[0] ?? "";

    assert.ok(sharedRow.includes("<@U002>"), "shared row should name its owner");
  });

  it("does not repeat the viewer's own name on their shared rows", async () => {
    setDefaultMocks("member");
    mockGetJobs.mockImplementation(async () => [
      baseUserJob("U001", { id: "shared", editableByAnyone: true, name: "Shared Job" }),
    ]);

    const deps = makeDeps();
    const view = await renderSchedules({ userId: "U001" }, deps);

    assert.ok(!JSON.stringify(view.blocks).includes("<@U001>"));
  });

  it("drops DM-targeted jobs that the viewer can't access", async () => {
    setDefaultMocks("member");
    mockGetJobs.mockImplementation(async () => [
      baseUserJob("U002", { id: "dm-job", channel: "D123456" }),
    ]);

    const deps = makeDeps();
    const view = await renderSchedules({ userId: "U001" }, deps);
    const rendered = JSON.stringify(view.blocks);

    assert.ok(!rendered.includes("dm-job"), "inaccessible DM job should not render");
  });

  it("redacted rows do not expose prompt or skipConditions from other users' jobs", async () => {
    setDefaultMocks("member");
    mockGetJobs.mockImplementation(async () => [
      baseUserJob("U002", {
        id: "other-secret",
        name: "Other Job",
        prompt: "SECRET PROMPT CONTENT",
        skipConditions: "SECRET SKIP CONDITIONS",
      }),
    ]);

    const deps = makeDeps();
    const view = await renderSchedules({ userId: "U001" }, deps);
    const rendered = JSON.stringify(view.blocks);

    assert.ok(rendered.includes("Other Job"), "job name should render");
    assert.ok(!rendered.includes("SECRET PROMPT CONTENT"), "prompt should not be exposed");
    assert.ok(!rendered.includes("SECRET SKIP CONDITIONS"), "skipConditions should not be exposed");
  });

  it("restricted row renders mrkdwn chars stripped from name", async () => {
    setDefaultMocks("member");
    mockGetJobs.mockImplementation(async () => [
      baseUserJob("U002", { id: "other", name: "*x* <y> & _z_" }),
    ]);

    const deps = makeDeps();
    const view = await renderSchedules({ userId: "U001" }, deps);
    const rendered = JSON.stringify(view.blocks);

    // escapeMrkdwn removes special chars, so these should not appear as raw chars
    assert.ok(!rendered.includes("*x*"), "asterisks should be removed");
    assert.ok(!rendered.includes("<y>"), "angle brackets should be removed");
    assert.ok(!rendered.includes("_z_"), "underscores should be removed");
  });
});

// ============================================================================
// Usage limits section (admin only)
// ============================================================================

describe("buildHomeView — usage limits section", () => {
  async function blocksFor(role: UserRole): Promise<KnownBlock[]> {
    setDefaultMocks(role);
    const view = await buildHomeView({ userId: "U001" }, makeDeps());
    return view.blocks as KnownBlock[];
  }

  it("shows the panel with per-window rows for an admin", async () => {
    mockGetUsageLimits.mockImplementation(async () => ({
      five_hour: { status: "allowed", utilization: 0.42, resetsAt: 1783105200, observedAt: 1 },
      seven_day: { status: "allowed", utilization: 0.1, resetsAt: 1783200000, observedAt: 1 },
    }));
    const blocks = await blocksFor("admin");

    assert.ok(getHeaderTexts(blocks).includes("Claude Usage Limits"));
    const text = getSectionTexts(blocks).join("\n");
    assert.match(text, /Hourly/);
    assert.match(text, /42% used/);
    assert.match(text, /Weekly/);
    assert.match(text, /10% used/);
  });

  it("is absent for a non-admin (member)", async () => {
    mockGetUsageLimits.mockImplementation(async () => ({
      five_hour: { status: "allowed", utilization: 0.42, resetsAt: 1783105200, observedAt: 1 },
    }));
    const blocks = await blocksFor("member");
    assert.ok(!getHeaderTexts(blocks).includes("Claude Usage Limits"));
  });

  it("is absent for a dev", async () => {
    const blocks = await blocksFor("dev");
    assert.ok(!getHeaderTexts(blocks).includes("Claude Usage Limits"));
  });

  it("renders an empty state for an admin when no data has been observed", async () => {
    const blocks = await blocksFor("admin");
    assert.ok(getHeaderTexts(blocks).includes("Claude Usage Limits"));
    assert.match(getSectionTexts(blocks).join("\n"), /No usage data yet/);
  });

  it("clamps utilization into 0–100%", async () => {
    mockGetUsageLimits.mockImplementation(async () => ({
      five_hour: { status: "allowed", utilization: 1.5, observedAt: 1 },
      seven_day: { status: "allowed", utilization: -0.2, observedAt: 1 },
    }));
    const text = getSectionTexts(await blocksFor("admin")).join("\n");
    assert.match(text, /100% used/);
    assert.match(text, /0% used/);
  });

  it("renders an unknown rateLimitType with a fallback label", async () => {
    mockGetUsageLimits.mockImplementation(async () => ({
      five_hour_custom: { status: "allowed", utilization: 0.5, observedAt: 1 },
    }));
    const text = getSectionTexts(await blocksFor("admin")).join("\n");
    assert.match(text, /five_hour_custom/);
    assert.match(text, /50% used/);
  });

  it("omits the staleness note when observedAt is missing", async () => {
    mockGetUsageLimits.mockImplementation(async () => ({
      five_hour: { status: "allowed", utilization: 0.5, resetsAt: 1783105200 },
    }));
    const text = getSectionTexts(await blocksFor("admin")).join("\n");
    assert.match(text, /50% used/);
    assert.match(text, /resets/, "reset time still renders without observedAt");
    assert.ok(!text.includes("as of"), "no observedAt → no 'as of' note");
    assert.ok(!text.includes("may be outdated"));
  });

  it("renders 'usage n/a' for a minimal window with no utilization or resetsAt", async () => {
    mockGetUsageLimits.mockImplementation(async () => ({
      five_hour: { status: "allowed", observedAt: 1 },
    }));
    const text = getSectionTexts(await blocksFor("admin")).join("\n");
    assert.match(text, /Hourly/);
    assert.match(text, /usage n\/a/);
  });

  it("orders known windows in the fixed order regardless of input order", async () => {
    mockGetUsageLimits.mockImplementation(async () => ({
      overage: { status: "allowed", utilization: 0.3, observedAt: 1 },
      seven_day: { status: "allowed", utilization: 0.2, observedAt: 1 },
      five_hour: { status: "allowed", utilization: 0.1, observedAt: 1 },
    }));
    const text = getSectionTexts(await blocksFor("admin")).join("\n");
    assert.ok(
      text.indexOf("Hourly") < text.indexOf("Weekly") &&
        text.indexOf("Weekly") < text.indexOf("Overage"),
      "windows render in five_hour → seven_day → overage order",
    );
  });

  it("flags a reading older than 30 minutes as possibly outdated", async () => {
    vi.useFakeTimers();
    try {
      const now = new Date("2026-07-09T12:00:00.000Z").getTime();
      vi.setSystemTime(new Date(now));
      mockGetUsageLimits.mockImplementation(async () => ({
        five_hour: { status: "allowed", utilization: 0.5, observedAt: now - 31 * 60 * 1000 },
      }));
      const text = getSectionTexts(await blocksFor("admin")).join("\n");
      assert.match(text, /may be outdated/);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not flag a fresh reading as outdated", async () => {
    vi.useFakeTimers();
    try {
      const now = new Date("2026-07-09T12:00:00.000Z").getTime();
      vi.setSystemTime(new Date(now));
      mockGetUsageLimits.mockImplementation(async () => ({
        five_hour: { status: "allowed", utilization: 0.5, observedAt: now - 60 * 1000 },
      }));
      const text = getSectionTexts(await blocksFor("admin")).join("\n");
      assert.match(text, /as of/, "a fresh reading still shows its 'as of' observation time");
      assert.ok(!text.includes("may be outdated"));
    } finally {
      vi.useRealTimers();
    }
  });
});

// ============================================================================
// Unified "Quarantined state" panel + freeze banner (registry-driven)
// ============================================================================

describe("buildHomeView — state quarantine panel", () => {
  const oneEntry: QuarantineEntry[] = [{ key: "bad-job", field: "timezone", error: "Required" }];

  function registerStore(opts: {
    summaries?: QuarantineEntry[];
    frozen?: boolean;
    label?: string;
    storeId?: string;
  }) {
    registerQuarantineStore({
      storeId: opts.storeId ?? "cron",
      label: opts.label ?? "cron schedules",
      getSummaries: async () => opts.summaries ?? [],
      retry: async () => ({ ok: true }),
      remove: async () => true,
      isFrozen: () => opts.frozen ?? false,
    });
  }

  function quarantineActionIds(blocks: KnownBlock[]): string[] {
    return blocks
      .filter(isActionBlock)
      .flatMap((b) => b.elements.map((e) => (e as { action_id?: string }).action_id ?? ""))
      .filter((id) => id.startsWith("state_quarantine_"));
  }

  beforeEach(() => clearQuarantineStores());
  afterEach(() => clearQuarantineStores());

  it("hides the panel when nothing is quarantined", async () => {
    setDefaultMocks("admin");
    registerStore({ summaries: [] });
    const view = await buildHomeView({ userId: "U001" }, makeDeps());
    const headers = getHeaderTexts(view.blocks as KnownBlock[]);
    assert.ok(!headers.some((h) => h.includes("Quarantined state")));
  });

  it("renders each entry with source/key/field/error and Retry + Delete buttons for admins", async () => {
    setDefaultMocks("admin");
    registerStore({ summaries: oneEntry });
    const view = await buildHomeView({ userId: "U001" }, makeDeps());
    const blocks = view.blocks as KnownBlock[];

    assert.ok(getHeaderTexts(blocks).some((h) => h.includes("Quarantined state")));
    const entryText = getSectionTexts(blocks).find((t) => t.includes("bad-job"));
    assert.ok(entryText);
    assert.ok(entryText.includes("timezone"));
    assert.ok(entryText.includes("cron schedules"));
    assert.deepEqual(quarantineActionIds(blocks), [
      "state_quarantine_retry",
      "state_quarantine_delete",
    ]);
  });

  it("encodes storeId::key in the action value", async () => {
    setDefaultMocks("admin");
    registerStore({ summaries: oneEntry, storeId: "memory", label: "memory" });
    const view = await buildHomeView({ userId: "U001" }, makeDeps());
    const values = (view.blocks as KnownBlock[])
      .filter(isActionBlock)
      .flatMap((b) => b.elements.map((e) => (e as { value?: string }).value ?? ""));
    assert.ok(values.includes("memory::bad-job"));
  });

  it("does not render the panel for non-admins even when entries are quarantined", async () => {
    setDefaultMocks("dev");
    registerStore({ summaries: oneEntry });
    const view = await buildHomeView({ userId: "U001" }, makeDeps());
    assert.equal(quarantineActionIds(view.blocks as KnownBlock[]).length, 0);
  });

  it("shows the freeze banner naming a frozen store, with no action rows for it", async () => {
    setDefaultMocks("admin");
    registerStore({ frozen: true, summaries: oneEntry, label: "cron schedules" });
    const view = await buildHomeView({ userId: "U001" }, makeDeps());
    const blocks = view.blocks as KnownBlock[];
    assert.ok(getSectionTexts(blocks).join("\n").includes("cron schedules"));
    assert.equal(quarantineActionIds(blocks).length, 0);
  });

  it("shows no freeze banner when every store is healthy", async () => {
    setDefaultMocks("admin");
    registerStore({ summaries: oneEntry });
    const view = await buildHomeView({ userId: "U001" }, makeDeps());
    const text = getSectionTexts(view.blocks as KnownBlock[]).join("\n");
    assert.ok(!text.includes("persistence paused"));
  });

  it("spans multiple stores in one panel", async () => {
    setDefaultMocks("admin");
    registerStore({ storeId: "cron", label: "cron schedules", summaries: oneEntry });
    registerStore({
      storeId: "prefs",
      label: "user preferences",
      summaries: [{ key: "U9", field: "dmType", error: "bad" }],
    });
    const view = await buildHomeView({ userId: "U001" }, makeDeps());
    const text = getSectionTexts(view.blocks as KnownBlock[]).join("\n");
    assert.ok(text.includes("cron schedules"));
    assert.ok(text.includes("user preferences"));
  });
});

// ============================================================================
// Connected accounts section
// ============================================================================

describe("buildConnectedAccountsSection", () => {
  const provider: RegisteredProvider = {
    ownerPlugin: "google",
    spec: {
      key: "google",
      label: "Google",
      authorizeUrl: "https://accounts.example.com/auth",
      tokenUrl: "https://accounts.example.com/token",
      clientIdKey: "CLIENT_ID",
      clientSecretKey: "CLIENT_SECRET",
      baseScopes: ["openid"],
      account: { issuers: ["https://issuer.example.com"], emailClaim: "email", require: [] },
      apiHosts: ["api.example.com"],
    },
  };
  const features: RegisteredFeature[] = [
    {
      id: "google:drive",
      provider: "google",
      ownerPlugin: "google",
      key: "drive",
      label: "Drive",
      scopes: ["d"],
      defaultWhere: ["dm", "group", "channel"],
      defaultMinRole: "member",
    },
    {
      id: "google:mail",
      provider: "google",
      ownerPlugin: "google",
      key: "mail",
      label: "Mail",
      scopes: ["m"],
      defaultWhere: ["dm", "group", "channel"],
      defaultMinRole: "member",
    },
  ];

  function grant(overrides: Partial<ConnectionGrant> = {}): ConnectionGrant {
    return {
      userId: "U001",
      provider: "google",
      account: "me@example.com",
      scopes: ["openid", "d", "m"],
      features: ["google:drive", "google:mail"],
      contexts: ["dm"],
      status: "active",
      connectedAt: "2026-10-01T00:00:00.000Z",
      secret: { iv: "iv", ciphertext: "c", tag: "t" },
      ...overrides,
    };
  }

  function buttonIds(blocks: KnownBlock[]): Array<[string | undefined, string | undefined]> {
    return blocks
      .filter(isActionBlock)
      .flatMap((b) => b.elements)
      .map((e) => {
        const button = e as { action_id?: string; value?: string };
        return [button.action_id, button.value];
      });
  }

  beforeEach(() => {
    connectionMocks.hasProviders.mockReturnValue(true);
    connectionMocks.connectionsEnabled.mockReturnValue(true);
    connectionMocks.listProviders.mockReturnValue([provider]);
    connectionMocks.listFeatures.mockReturnValue(features);
    connectionMocks.getConnection.mockResolvedValue(null);
  });

  it("shows Connect for a user without a connection", async () => {
    const blocks = await buildConnectedAccountsSection("U001");

    assert.deepEqual(getHeaderTexts(blocks), [t("connections.home.title")]);
    assert.ok(
      getSectionTexts(blocks).includes(t("connections.home.not_connected", { provider: "Google" })),
    );
    assert.deepEqual(buttonIds(blocks), [[ACTION_CONNECTIONS_CONNECT, "google"]]);
    assert.deepEqual(connectionMocks.getConnection.mock.calls, [["U001", "google"]]);
  });

  it("shows the account, granted features and Edit for a full grant", async () => {
    connectionMocks.getConnection.mockResolvedValue(grant());

    const blocks = await buildConnectedAccountsSection("U001");

    const text = getSectionTexts(blocks).join("\n");
    assert.ok(
      text.includes(
        t("connections.home.active", { provider: "Google", account: "me@example.com" }),
      ),
    );
    assert.ok(text.includes(t("connections.home.features", { features: "Drive, Mail" })));
    assert.deepEqual(buttonIds(blocks), [[ACTION_CONNECTIONS_EDIT, "google"]]);
  });

  it("shows only Edit when an enabled feature isn't granted", async () => {
    connectionMocks.getConnection.mockResolvedValue(grant({ features: ["google:drive"] }));

    const blocks = await buildConnectedAccountsSection("U001");

    const text = getSectionTexts(blocks).join("\n");
    assert.ok(text.includes(t("connections.home.features", { features: "Drive" })));
    assert.deepEqual(buttonIds(blocks), [[ACTION_CONNECTIONS_EDIT, "google"]]);
  });

  it("shows Reconnect for an expired connection", async () => {
    connectionMocks.getConnection.mockResolvedValue(grant({ status: "expired" }));

    const blocks = await buildConnectedAccountsSection("U001");

    assert.ok(
      getSectionTexts(blocks).includes(
        t("connections.home.expired", { provider: "Google", account: "me@example.com" }),
      ),
    );
    assert.deepEqual(buttonIds(blocks), [[ACTION_CONNECTIONS_RECONNECT, "google"]]);
  });

  it("shows the active row without an account for a grant that has none", async () => {
    connectionMocks.getConnection.mockResolvedValue(grant({ account: undefined }));

    const blocks = await buildConnectedAccountsSection("U001");

    const text = getSectionTexts(blocks).join("\n");
    assert.ok(text.includes(t("connections.home.active_no_account", { provider: "Google" })));
    assert.ok(text.includes(t("connections.home.features", { features: "Drive, Mail" })));
    assert.deepEqual(buttonIds(blocks), [[ACTION_CONNECTIONS_EDIT, "google"]]);
  });

  it("shows the expired row without an account for a grant that has none", async () => {
    connectionMocks.getConnection.mockResolvedValue(
      grant({ status: "expired", account: undefined }),
    );

    const blocks = await buildConnectedAccountsSection("U001");

    assert.ok(
      getSectionTexts(blocks).includes(
        t("connections.home.expired_no_account", { provider: "Google" }),
      ),
    );
    assert.deepEqual(buttonIds(blocks), [[ACTION_CONNECTIONS_RECONNECT, "google"]]);
  });

  it("is empty when the only provider has no features and no grant", async () => {
    connectionMocks.listFeatures.mockReturnValue([]);

    assert.deepEqual(await buildConnectedAccountsSection("U001"), []);
  });

  it("shows Edit for a featureless provider with an active grant", async () => {
    connectionMocks.listFeatures.mockReturnValue([]);
    connectionMocks.getConnection.mockResolvedValue(grant({ features: [] }));

    const blocks = await buildConnectedAccountsSection("U001");

    assert.ok(
      getSectionTexts(blocks)
        .join("\n")
        .includes(t("connections.home.active", { provider: "Google", account: "me@example.com" })),
    );
    assert.deepEqual(buttonIds(blocks), [[ACTION_CONNECTIONS_EDIT, "google"]]);
  });

  it("shows Edit instead of Reconnect for a featureless provider with an expired grant", async () => {
    connectionMocks.listFeatures.mockReturnValue([]);
    connectionMocks.getConnection.mockResolvedValue(grant({ status: "expired", features: [] }));

    const blocks = await buildConnectedAccountsSection("U001");

    assert.ok(
      getSectionTexts(blocks).includes(
        t("connections.home.expired", { provider: "Google", account: "me@example.com" }),
      ),
    );
    assert.deepEqual(buttonIds(blocks), [[ACTION_CONNECTIONS_EDIT, "google"]]);
  });

  it("skips a featureless unconnected provider and keeps the others", async () => {
    const other: RegisteredProvider = {
      ownerPlugin: "other",
      spec: { ...provider.spec, key: "other", label: "Other" },
    };
    connectionMocks.listProviders.mockReturnValue([other, provider]);
    connectionMocks.listFeatures.mockImplementation((key: string) =>
      key === "google" ? features : [],
    );

    const blocks = await buildConnectedAccountsSection("U001");

    assert.deepEqual(
      blocks.map((b) => b.type),
      ["header", "section", "actions", "divider"],
    );
    assert.deepEqual(getHeaderTexts(blocks), [t("connections.home.title")]);
    assert.deepEqual(getSectionTexts(blocks), [
      t("connections.home.not_connected", { provider: "Google" }),
    ]);
    assert.deepEqual(buttonIds(blocks), [[ACTION_CONNECTIONS_CONNECT, "google"]]);
  });

  it("omits Manage permissions when the viewer can't manage permissions", async () => {
    const blocks = await buildConnectedAccountsSection("U001", { canManagePermissions: false });

    assert.deepEqual(buttonIds(blocks), [[ACTION_CONNECTIONS_CONNECT, "google"]]);
  });

  it("adds Manage permissions with the provider key for an admin", async () => {
    connectionMocks.getConnection.mockResolvedValue(grant());

    const blocks = await buildConnectedAccountsSection("U001", { canManagePermissions: true });

    assert.deepEqual(buttonIds(blocks), [
      [ACTION_CONNECTIONS_EDIT, "google"],
      [ACTION_CONNECTIONS_PERMISSIONS, "google"],
    ]);
  });

  it("omits Manage permissions for a provider without features", async () => {
    connectionMocks.listFeatures.mockReturnValue([]);
    connectionMocks.getConnection.mockResolvedValue(grant({ features: [] }));

    const blocks = await buildConnectedAccountsSection("U001", { canManagePermissions: true });

    assert.deepEqual(buttonIds(blocks), [[ACTION_CONNECTIONS_EDIT, "google"]]);
  });

  it("is empty when no provider is registered", async () => {
    connectionMocks.hasProviders.mockReturnValue(false);

    assert.deepEqual(await buildConnectedAccountsSection("U001"), []);
    assert.equal(connectionMocks.getConnection.mock.calls.length, 0);
  });

  it("is empty when connections are disabled", async () => {
    connectionMocks.connectionsEnabled.mockReturnValue(false);

    assert.deepEqual(await buildConnectedAccountsSection("U001"), []);
    assert.equal(connectionMocks.getConnection.mock.calls.length, 0);
  });

  it("is rendered on the Home view for the viewing user", async () => {
    setDefaultMocks("member");

    const view = await buildHomeView({ userId: "U001" }, makeDeps());

    assert.ok(getHeaderTexts(view.blocks as KnownBlock[]).includes(t("connections.home.title")));
    assert.deepEqual(connectionMocks.getConnection.mock.calls, [["U001", "google"]]);
  });
});

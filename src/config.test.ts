import { describe, it, beforeEach, afterEach, vi } from "vitest";
import assert from "node:assert/strict";
import { writeFileSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import {
  findRepoByName,
  getDataDir,
  getRepositoriesDir,
  getSessionsDir,
  getWorktreesDir,
  getCacheDir,
  getConfigurationDir,
  getDefaultConfigurationDir,
  getWorktreeSessionsDir,
  getClaudeConfigDir,
  loadConfig,
  loadSlackAuth,
  getConfig,
  getTaskCardMaxDetails,
  getCronMaxRunHistory,
  getCronCatchUpDelayMinutes,
  getAdditionalAdminWords,
  getSlackAccessMode,
  DEFAULT_TASK_CARD_MAX_DETAILS,
  DEFAULT_SCHEDULED_MESSAGES_MAX_RUN_HISTORY,
  DEFAULT_MAX_ADDITIONAL_MESSAGES,
  type Config,
  type RepositoryConfig,
} from "./config.js";
import { RESPONSE_RENDERING_TOPIC } from "./claude/builtinTopics.js";
import { logger } from "./logger.js";

// Credentials are read from the credentials directory; point it at the temp auth dir below.
vi.mock("./secureDir.js", () => ({
  getAuthDirSync: () => tmpAuthDir,
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** A minimal valid config object with one repository. */
function minimalConfig(overrides?: Record<string, unknown>) {
  return {
    repositories: [
      {
        name: "my-repo",
        url: "https://github.com/org/my-repo.git",
        description: "A test repository",
      },
    ],
    ...overrides,
  };
}

/** A full Config object for findRepoByName tests (no filesystem needed). */
function makeConfig(repos: RepositoryConfig[]): Config {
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
    repositories: repos,
    git: { pullIntervalMinutes: 60, shallowClone: true, cloneDepth: 1 },
    sessions: { cleanupIntervalMinutes: 60 },
    claudeCode: { model: "sonnet" },
  };
}

// Temp directory used by loadConfig tests
const tmpBase = resolve(tmpdir(), `config-test-${process.pid}`);
const tmpDataDir = join(tmpBase, "data");
const tmpAuthDir = join(tmpDataDir, "auth");
const configPath = join(tmpDataDir, "config.json");
const slackAuthPath = join(tmpAuthDir, "slack.json");

function writeSlackAuth() {
  mkdirSync(tmpAuthDir, { recursive: true });
  writeFileSync(
    slackAuthPath,
    JSON.stringify({
      botToken: "xoxb-111-222-abc",
      appToken: "xapp-1-A111-222-xyz",
      signingSecret: "s3cr3t",
    }),
  );
}

function writeConfig(obj: unknown) {
  mkdirSync(tmpDataDir, { recursive: true });
  writeFileSync(configPath, JSON.stringify(obj));
}

// ---------------------------------------------------------------------------
// findRepoByName
// ---------------------------------------------------------------------------

describe("findRepoByName", () => {
  const repos: RepositoryConfig[] = [
    {
      name: "Frontend",
      url: "https://github.com/org/frontend.git",
      description: "UI app",
    },
    {
      name: "backend-api",
      url: "https://github.com/org/backend-api.git",
      description: "API server",
    },
  ];
  const config = makeConfig(repos);

  it("finds a repo by exact name", () => {
    const result = findRepoByName("Frontend", config);
    assert.equal(result?.name, "Frontend");
  });

  it("finds a repo case-insensitively", () => {
    assert.equal(findRepoByName("frontend", config)?.name, "Frontend");
    assert.equal(findRepoByName("FRONTEND", config)?.name, "Frontend");
    assert.equal(findRepoByName("BACKEND-API", config)?.name, "backend-api");
  });

  it("returns undefined for unknown repo", () => {
    assert.equal(findRepoByName("nonexistent", config), undefined);
  });

  it("returns undefined for empty string", () => {
    assert.equal(findRepoByName("", config), undefined);
  });
});

// ---------------------------------------------------------------------------
// Path helpers
// ---------------------------------------------------------------------------

describe("path helpers", () => {
  const cwd = process.cwd();
  const dataDir = resolve(cwd, "data");

  it("getDataDir returns data/ under cwd", () => {
    assert.equal(getDataDir(), dataDir);
  });

  it("getRepositoriesDir returns data/repositories", () => {
    assert.equal(getRepositoriesDir(), resolve(dataDir, "repositories"));
  });

  it("getSessionsDir returns data/sessions", () => {
    assert.equal(getSessionsDir(), resolve(dataDir, "sessions"));
  });

  it("getWorktreesDir returns data/worktrees", () => {
    assert.equal(getWorktreesDir(), resolve(dataDir, "worktrees"));
  });

  it("getCacheDir returns data/cache/files", () => {
    assert.equal(getCacheDir(), resolve(dataDir, "cache/files"));
  });

  it("getConfigurationDir returns data/configuration", () => {
    assert.equal(getConfigurationDir(), resolve(dataDir, "configuration"));
  });

  it("getDefaultConfigurationDir returns data/default_configuration", () => {
    assert.equal(getDefaultConfigurationDir(), resolve(dataDir, "default_configuration"));
  });

  it("getWorktreeSessionsDir returns data/worktree-sessions", () => {
    assert.equal(getWorktreeSessionsDir(), resolve(dataDir, "worktree-sessions"));
  });

  it("getClaudeConfigDir uses CLAUDE_CONFIG_DIR when set", () => {
    assert.equal(
      getClaudeConfigDir({ CLAUDE_CONFIG_DIR: "/app/data/.claude" }, "/home/u"),
      "/app/data/.claude",
    );
  });

  it("getClaudeConfigDir falls back to ~/.claude when CLAUDE_CONFIG_DIR is unset", () => {
    assert.equal(getClaudeConfigDir({}, "/home/u"), join("/home/u", ".claude"));
  });
});

// ---------------------------------------------------------------------------
// loadSlackAuth
// ---------------------------------------------------------------------------

describe("loadSlackAuth", () => {
  beforeEach(() => {
    if (existsSync(tmpBase)) {
      rmSync(tmpBase, { recursive: true });
    }
    mkdirSync(tmpAuthDir, { recursive: true });
  });

  it("loads a valid slack.json, allowing unknown keys", () => {
    writeFileSync(
      slackAuthPath,
      JSON.stringify({
        botToken: "xoxb-111-222-abc",
        appToken: "xapp-1-A111-222-xyz",
        signingSecret: "s3cr3t",
        extra: "ignored",
      }),
    );

    assert.deepEqual(loadSlackAuth(), {
      botToken: "xoxb-111-222-abc",
      appToken: "xapp-1-A111-222-xyz",
      signingSecret: "s3cr3t",
    });
  });

  it("throws naming botToken when it has the wrong prefix", () => {
    writeFileSync(
      slackAuthPath,
      JSON.stringify({
        botToken: "xapp-wrong",
        appToken: "xapp-1-A111-222-xyz",
        signingSecret: "s3cr3t",
      }),
    );

    assert.throws(
      () => loadSlackAuth(),
      /'slack\.json\.botToken' must be a valid bot token \(starts with xoxb-\)/,
    );
  });

  it("throws when signingSecret is missing", () => {
    writeFileSync(
      slackAuthPath,
      JSON.stringify({ botToken: "xoxb-111-222-abc", appToken: "xapp-1-A111-222-xyz" }),
    );

    assert.throws(() => loadSlackAuth(), /'slack\.json\.signingSecret' is required/);
  });

  it("throws naming appToken when it has the wrong prefix", () => {
    writeFileSync(
      slackAuthPath,
      JSON.stringify({
        botToken: "xoxb-111-222-abc",
        appToken: "xoxb-wrong",
        signingSecret: "s3cr3t",
      }),
    );

    assert.throws(
      () => loadSlackAuth(),
      /'slack\.json\.appToken' must be a valid app token \(starts with xapp-\)/,
    );
  });

  it("throws when slack.json holds a non-object JSON value", () => {
    writeFileSync(slackAuthPath, JSON.stringify([]));

    assert.throws(() => loadSlackAuth(), /Slack auth file is invalid/);
  });
});

// ---------------------------------------------------------------------------
// loadConfig / validateConfig (tested through loadConfig)
// ---------------------------------------------------------------------------

describe("loadConfig", () => {
  const originalCwd = process.cwd();

  beforeEach(() => {
    // Clean up any cached config from previous tests
    if (existsSync(tmpBase)) {
      rmSync(tmpBase, { recursive: true });
    }
    mkdirSync(tmpBase, { recursive: true });
    // Change cwd so loadConfig resolves data/ under the temp base
    process.chdir(tmpBase);
  });

  afterEach(() => {
    process.chdir(originalCwd);
  });

  it("loads a minimal valid config with defaults applied", () => {
    writeSlackAuth();
    writeConfig(minimalConfig());

    const cfg = loadConfig(configPath, true);

    // Slack auth merged in
    assert.equal(cfg.slack.botToken, "xoxb-111-222-abc");
    assert.equal(cfg.slack.appToken, "xapp-1-A111-222-xyz");
    assert.equal(cfg.slack.signingSecret, "s3cr3t");
    assert.equal(cfg.slack.fetchAndStoreUsername, false);
    assert.equal(cfg.slack.sendErrorsAsDM, false);

    // Repository parsed
    assert.equal(cfg.repositories.length, 1);
    assert.equal(cfg.repositories[0].name, "my-repo");
    assert.equal(cfg.repositories[0].branch, "main"); // default branch

    // Defaults
    assert.equal(cfg.reactions.trigger, "robot_face");
    assert.equal(cfg.reactions.thinking?.type, "message");
    assert.equal(cfg.directMessages.enabled, false);
    assert.equal(cfg.mentions.enabled, false);
    assert.equal(cfg.git.pullIntervalMinutes, 60);
    assert.equal(cfg.git.shallowClone, true);
    assert.equal(cfg.git.cloneDepth, 1);
    assert.equal(cfg.sessions.cleanupIntervalMinutes, 60);
    assert.equal(cfg.claudeCode.model, "sonnet");
    assert.equal(cfg.slackApp?.name, "Clack");
    assert.equal(cfg.changesWorkflow, undefined);
  });

  it("applies user-provided values over defaults", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        slack: {
          fetchAndStoreUsername: true,
          sendErrorsAsDM: true,
        },
        reactions: {
          trigger: "thinking_face",
          thinking: { type: "emoji", emoji: "hourglass" },
        },
        directMessages: { enabled: true },
        mentions: { enabled: true, thinking: { type: "emoji", emoji: "eyes" } },
        git: { pullIntervalMinutes: 30, shallowClone: false, cloneDepth: 50 },
        sessions: { cleanupIntervalMinutes: 120 },
        claudeCode: { model: "opus" },
        slackApp: {
          name: "CustomBot",
          description: "Custom desc",
          backgroundColor: "#FF0000",
        },
      }),
    );

    const cfg = loadConfig(configPath, true);

    assert.equal(cfg.slack.fetchAndStoreUsername, true);
    assert.equal(cfg.slack.sendErrorsAsDM, true);
    assert.equal(cfg.reactions.trigger, "thinking_face");
    assert.equal(cfg.reactions.thinking?.type, "emoji");
    assert.equal(cfg.reactions.thinking?.emoji, "hourglass");
    assert.equal(cfg.directMessages.enabled, true);
    assert.equal(cfg.mentions.enabled, true);
    assert.equal(cfg.mentions.thinking?.type, "emoji");
    assert.equal(cfg.mentions.thinking?.emoji, "eyes");
    assert.equal(cfg.git.pullIntervalMinutes, 30);
    assert.equal(cfg.git.shallowClone, false);
    assert.equal(cfg.git.cloneDepth, 50);
    assert.equal(cfg.sessions.cleanupIntervalMinutes, 120);
    assert.equal(cfg.claudeCode.model, "opus");
    assert.equal(cfg.slackApp?.name, "CustomBot");
    assert.equal(cfg.slackApp?.backgroundColor, "#FF0000");
  });

  it("parses changesWorkflow config", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        changesWorkflow: {
          enabled: true,
          timeoutMinutes: 30,
          additionalAllowedTools: ["tool_a", "tool_b"],
          sessionExpiryHours: 48,
          monitoringIntervalMinutes: 10,
          requirePRReviewers: true,
        },
        reactions: {
          trigger: "robot_face",
          changesWorkflow: { enabled: true, trigger: "wrench" },
        },
        directMessages: {
          enabled: true,
          changesWorkflow: { enabled: true },
        },
      }),
    );

    const cfg = loadConfig(configPath, true);

    assert.equal(cfg.changesWorkflow?.enabled, true);
    assert.equal(cfg.changesWorkflow?.timeoutMinutes, 30);
    assert.deepEqual(cfg.changesWorkflow?.additionalAllowedTools, ["tool_a", "tool_b"]);
    assert.equal(cfg.changesWorkflow?.sessionExpiryHours, 48);
    assert.equal(cfg.changesWorkflow?.monitoringIntervalMinutes, 10);
    assert.equal(cfg.changesWorkflow?.requirePRReviewers, true);

    assert.equal(cfg.reactions.changesWorkflow?.enabled, true);
    assert.equal(cfg.reactions.changesWorkflow?.trigger, "wrench");
    assert.equal(cfg.directMessages.changesWorkflow?.enabled, true);
  });

  it("defaults requirePRReviewers to false when omitted", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        changesWorkflow: { enabled: true },
      }),
    );

    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.changesWorkflow?.requirePRReviewers, false);
  });

  it("omits reusableFolders when changesWorkflow has no reusableFolders block", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        changesWorkflow: { enabled: true },
      }),
    );

    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.changesWorkflow?.reusableFolders, undefined);
  });

  it("applies reusableFolders defaults when block is empty", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        changesWorkflow: {
          enabled: true,
          reusableFolders: {},
        },
      }),
    );

    const cfg = loadConfig(configPath, true);
    const rf = cfg.changesWorkflow?.reusableFolders;
    assert.equal(rf?.enabled, false);
    assert.equal(rf?.minimumProvisioned, 0);
    assert.equal(rf?.maxConcurrent, 3);
    assert.equal(rf?.maxQueueDepth, 5);
    assert.equal(rf?.idleReleaseHours, 24);
    assert.equal(rf?.reclaimAfterMinutes, 15);
    assert.equal(rf?.dirtyTrackedQuarantine, true);
  });

  it("parses partial reusableFolders block applying defaults to missing fields", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        changesWorkflow: {
          enabled: true,
          reusableFolders: {
            enabled: true,
            maxConcurrent: 5,
          },
        },
      }),
    );

    const cfg = loadConfig(configPath, true);
    const rf = cfg.changesWorkflow?.reusableFolders;
    assert.equal(rf?.enabled, true);
    assert.equal(rf?.maxConcurrent, 5);
    assert.equal(rf?.minimumProvisioned, 0);
    assert.equal(rf?.maxQueueDepth, 5);
    assert.equal(rf?.idleReleaseHours, 24);
    assert.equal(rf?.dirtyTrackedQuarantine, true);
  });

  it("parses full reusableFolders block", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        changesWorkflow: {
          enabled: true,
          reusableFolders: {
            enabled: true,
            minimumProvisioned: 2,
            maxConcurrent: 4,
            maxQueueDepth: 10,
            idleReleaseHours: 48,
            reclaimAfterMinutes: 30,
            dirtyTrackedQuarantine: false,
          },
        },
      }),
    );

    const cfg = loadConfig(configPath, true);
    const rf = cfg.changesWorkflow?.reusableFolders;
    assert.equal(rf?.enabled, true);
    assert.equal(rf?.minimumProvisioned, 2);
    assert.equal(rf?.maxConcurrent, 4);
    assert.equal(rf?.maxQueueDepth, 10);
    assert.equal(rf?.idleReleaseHours, 48);
    assert.equal(rf?.reclaimAfterMinutes, 30);
    assert.equal(rf?.dirtyTrackedQuarantine, false);
  });

  it("falls back to defaults when reusableFolders fields have invalid types", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        changesWorkflow: {
          enabled: true,
          reusableFolders: {
            maxConcurrent: "three",
            reclaimAfterMinutes: "thirty",
            enabled: "yes",
          },
        },
      }),
    );

    const cfg = loadConfig(configPath, true);
    const rf = cfg.changesWorkflow?.reusableFolders;
    // Non-number is ignored, default is used
    assert.equal(rf?.maxConcurrent, 3);
    assert.equal(rf?.reclaimAfterMinutes, 15);
    // Non-bool is ignored, default is false
    assert.equal(rf?.enabled, false);
  });

  it("parses reactions.stop when provided", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        reactions: { trigger: "robot_face", stop: "clack-stop" },
      }),
    );

    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.reactions.stop, "clack-stop");
  });

  it("coerces empty string to null for reactions.stop (feature disabled)", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        reactions: { trigger: "robot_face", stop: "" },
      }),
    );

    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.reactions.stop, null);
  });

  it("preserves reactions.stop: null as disabled", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        reactions: { trigger: "robot_face", stop: null },
      }),
    );

    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.reactions.stop, null);
  });

  it("rejects reactions.stop with colons", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        reactions: { trigger: "robot_face", stop: ":octagonal_sign:" },
      }),
    );

    assert.throws(() => loadConfig(configPath, true), /without colons or whitespace/);
  });

  it("rejects reactions.stop with whitespace", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        reactions: { trigger: "robot_face", stop: "octagonal sign" },
      }),
    );

    assert.throws(() => loadConfig(configPath, true), /without colons or whitespace/);
  });

  it("rejects reactions.stop that is not a string or null", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        reactions: { trigger: "robot_face", stop: 42 },
      }),
    );

    assert.throws(() => loadConfig(configPath, true), /must be a string or null/);
  });

  it("parses repository with access control and merge strategy", () => {
    writeSlackAuth();
    writeConfig({
      repositories: [
        {
          name: "private-repo",
          url: "https://github.com/org/private.git",
          description: "Private repo",
          branch: "develop",
          access: { read: "dev", write: "admin" },
          mergeStrategy: "squash",
        },
      ],
    });

    const cfg = loadConfig(configPath, true);
    const repo = cfg.repositories[0];

    assert.equal(repo.name, "private-repo");
    assert.equal(repo.branch, "develop");
    assert.equal(repo.access?.read, "dev");
    assert.equal(repo.access?.write, "admin");
    assert.equal(repo.mergeStrategy, "squash");
  });

  it("defaults branch to main when not specified", () => {
    writeSlackAuth();
    writeConfig(minimalConfig());

    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.repositories[0].branch, "main");
  });

  // ---- allowPublicSearch ----

  it("treats absent allowPublicSearch as undefined (off)", () => {
    writeSlackAuth();
    writeConfig(minimalConfig());

    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.allowPublicSearch, undefined);
  });

  it("reads allowPublicSearch: true", () => {
    writeSlackAuth();
    writeConfig(minimalConfig({ allowPublicSearch: true }));

    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.allowPublicSearch, true);
  });

  it("throws when allowPublicSearch is not a boolean", () => {
    writeSlackAuth();
    writeConfig(minimalConfig({ allowPublicSearch: "yes" }));

    assert.throws(() => loadConfig(configPath, true), /allowPublicSearch.*must be a boolean/);
  });

  // ---- slackAccessMode ----

  it("resolves an absent slackAccessMode to requester", () => {
    writeSlackAuth();
    writeConfig(minimalConfig());

    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.slackAccessMode, undefined);
    assert.equal(getSlackAccessMode(), "requester");
  });

  it("reads slackAccessMode: bot", () => {
    writeSlackAuth();
    writeConfig(minimalConfig({ slackAccessMode: "bot" }));

    loadConfig(configPath, true);
    assert.equal(getSlackAccessMode(), "bot");
  });

  it("warns when slackAccessMode is bot, and not when it is requester", () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    writeSlackAuth();

    writeConfig(minimalConfig({ slackAccessMode: "requester" }));
    loadConfig(configPath, true);
    assert.equal(warn.mock.calls.length, 0);

    writeConfig(minimalConfig({ slackAccessMode: "bot" }));
    loadConfig(configPath, true);
    assert.equal(warn.mock.calls.length, 1);
    assert.match(String(warn.mock.calls[0][0]), /slackAccessMode.*requester-access check is off/);
  });

  it("throws when slackAccessMode is not a known mode", () => {
    writeSlackAuth();
    writeConfig(minimalConfig({ slackAccessMode: "everyone" }));

    assert.throws(
      () => loadConfig(configPath, true),
      /slackAccessMode.*must be one of: requester, bot/,
    );
  });

  // ---- codeChannels ----

  it("accepts each codeChannels.privacy value", () => {
    for (const privacy of ["origin", "private"]) {
      writeSlackAuth();
      writeConfig(minimalConfig({ codeChannels: { enabled: true, privacy } }));

      const cfg = loadConfig(configPath, true);
      assert.deepEqual(cfg.codeChannels, { enabled: true, privacy });
    }
  });

  it("throws on an unknown codeChannels.privacy, naming the key", () => {
    writeSlackAuth();
    writeConfig(minimalConfig({ codeChannels: { enabled: true, privacy: "public" } }));

    assert.throws(() => loadConfig(configPath, true), /codeChannels\.privacy.*must be one of/);
  });

  it("leaves codeChannels.recordingDelivery undefined when unset", () => {
    writeSlackAuth();
    writeConfig(minimalConfig({ codeChannels: { enabled: true } }));

    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.codeChannels?.recordingDelivery, undefined);
  });

  it("accepts codeChannels.recordingDelivery 'thread'", () => {
    writeSlackAuth();
    writeConfig(minimalConfig({ codeChannels: { enabled: true, recordingDelivery: "thread" } }));

    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.codeChannels?.recordingDelivery, "thread");
  });

  it("throws on an unknown codeChannels.recordingDelivery, naming the key", () => {
    writeSlackAuth();
    writeConfig(minimalConfig({ codeChannels: { enabled: true, recordingDelivery: "bogus" } }));

    assert.throws(() => loadConfig(configPath, true), /codeChannels\.recordingDelivery/);
  });

  it("leaves codeChannels.attention undefined when unset", () => {
    writeSlackAuth();
    writeConfig(minimalConfig({ codeChannels: { enabled: true } }));

    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.codeChannels?.attention, undefined);
  });

  it("accepts codeChannels.attention 'high'", () => {
    writeSlackAuth();
    writeConfig(minimalConfig({ codeChannels: { enabled: true, attention: "high" } }));

    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.codeChannels?.attention, "high");
  });

  it("throws on an unknown codeChannels.attention, naming the key", () => {
    writeSlackAuth();
    writeConfig(minimalConfig({ codeChannels: { enabled: true, attention: "bogus" } }));

    assert.throws(() => loadConfig(configPath, true), /codeChannels\.attention/);
  });

  it("leaves codeChannels.autoTest undefined when unset", () => {
    writeSlackAuth();
    writeConfig(minimalConfig({ codeChannels: { enabled: true } }));

    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.codeChannels?.autoTest, undefined);
  });

  it("accepts codeChannels.autoTest 'always'", () => {
    writeSlackAuth();
    writeConfig(minimalConfig({ codeChannels: { enabled: true, autoTest: "always" } }));

    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.codeChannels?.autoTest, "always");
  });

  it("throws on an unknown codeChannels.autoTest, naming the key", () => {
    writeSlackAuth();
    writeConfig(minimalConfig({ codeChannels: { enabled: true, autoTest: "bogus" } }));

    assert.throws(() => loadConfig(configPath, true), /codeChannels\.autoTest/);
  });

  // ---- investigations ----

  it("treats absent investigations as undefined", () => {
    writeSlackAuth();
    writeConfig(minimalConfig());

    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.investigations, undefined);
  });

  it("accepts { enabled: true } with default emoji", () => {
    writeSlackAuth();
    writeConfig(minimalConfig({ investigations: { enabled: true } }));

    const cfg = loadConfig(configPath, true);
    assert.deepEqual(cfg.investigations, { enabled: true, emoji: "mag" });
  });

  it("accepts { enabled: true, emoji: 'telescope' }", () => {
    writeSlackAuth();
    writeConfig(minimalConfig({ investigations: { enabled: true, emoji: "telescope" } }));

    const cfg = loadConfig(configPath, true);
    assert.deepEqual(cfg.investigations, { enabled: true, emoji: "telescope" });
  });

  it("accepts { enabled: false } with default emoji", () => {
    writeSlackAuth();
    writeConfig(minimalConfig({ investigations: { enabled: false } }));

    const cfg = loadConfig(configPath, true);
    assert.deepEqual(cfg.investigations, { enabled: false, emoji: "mag" });
  });

  it("throws when enabled is not a boolean", () => {
    writeSlackAuth();
    writeConfig(minimalConfig({ investigations: { enabled: "yes" } }));

    assert.throws(() => loadConfig(configPath, true), /investigations.enabled.*must be a boolean/);
  });

  it("throws when emoji has colons", () => {
    writeSlackAuth();
    writeConfig(minimalConfig({ investigations: { enabled: true, emoji: ":mag:" } }));

    assert.throws(
      () => loadConfig(configPath, true),
      /investigations.emoji.*must be.*without colons/,
    );
  });

  it("throws when emoji has whitespace", () => {
    writeSlackAuth();
    writeConfig(minimalConfig({ investigations: { enabled: true, emoji: "mag search" } }));

    assert.throws(
      () => loadConfig(configPath, true),
      /investigations.emoji.*must be.*without.*whitespace/,
    );
  });

  it("throws when investigations contains unknown key", () => {
    writeSlackAuth();
    writeConfig(minimalConfig({ investigations: { enabled: true, bogus: 1 } }));

    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) =>
        err instanceof Error &&
        err.message.includes("investigations") &&
        err.message.includes("bogus"),
    );
  });

  // ---- dmType ----

  it("accepts dmType: agent", () => {
    writeSlackAuth();
    writeConfig(minimalConfig({ directMessages: { enabled: true, dmType: "agent" } }));

    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.directMessages.dmType, "agent");
  });

  it("throws on an unknown dmType", () => {
    writeSlackAuth();
    writeConfig(minimalConfig({ directMessages: { enabled: true, dmType: "bogus" } }));

    assert.throws(() => loadConfig(configPath, true), /dmType/);
  });

  // ---- Validation errors ----

  it("throws when config is not an object", () => {
    writeSlackAuth();
    writeConfig("not an object");

    assert.throws(() => loadConfig(configPath, true), /Config must be an object/);
  });

  it("throws when repositories is missing", () => {
    writeSlackAuth();
    writeConfig({});

    assert.throws(() => loadConfig(configPath, true), /repositories.*must be an array/);
  });

  it("allows repositories to be an empty array", () => {
    writeSlackAuth();
    writeConfig({ repositories: [] });

    const config = loadConfig(configPath, true);
    assert.deepEqual(config.repositories, []);
  });

  it("throws when a repository is missing name", () => {
    writeSlackAuth();
    writeConfig({
      repositories: [{ url: "https://github.com/org/r.git", description: "d" }],
    });

    assert.throws(() => loadConfig(configPath, true), /Repository 'name' is required/);
  });

  it("throws when a repository is missing url", () => {
    writeSlackAuth();
    writeConfig({
      repositories: [{ name: "r", description: "d" }],
    });

    assert.throws(() => loadConfig(configPath, true), /Repository 'url' is required/);
  });

  it("throws when a repository is missing description", () => {
    writeSlackAuth();
    writeConfig({
      repositories: [{ name: "r", url: "https://github.com/org/r.git" }],
    });

    assert.throws(() => loadConfig(configPath, true), /Repository 'description' is required/);
  });

  it("throws when repository access.read has an invalid role", () => {
    writeSlackAuth();
    writeConfig({
      repositories: [
        {
          name: "r",
          url: "https://github.com/org/r.git",
          description: "d",
          access: { read: "superuser" },
        },
      ],
    });

    assert.throws(() => loadConfig(configPath, true), /access\.read must be one of/);
  });

  it("throws when repository access.write has an invalid role", () => {
    writeSlackAuth();
    writeConfig({
      repositories: [
        {
          name: "r",
          url: "https://github.com/org/r.git",
          description: "d",
          access: { write: "root" },
        },
      ],
    });

    assert.throws(() => loadConfig(configPath, true), /access\.write must be one of/);
  });

  it("throws when repository mergeStrategy is invalid", () => {
    writeSlackAuth();
    writeConfig({
      repositories: [
        {
          name: "r",
          url: "https://github.com/org/r.git",
          description: "d",
          mergeStrategy: "fast-forward",
        },
      ],
    });

    assert.throws(() => loadConfig(configPath, true), /mergeStrategy.*must be one of/);
  });

  it("throws for invalid slackApp.backgroundColor", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        slackApp: { backgroundColor: "not-a-color" },
      }),
    );

    assert.throws(() => loadConfig(configPath, true), /backgroundColor.*must be a hex color/);
  });

  it("throws for empty slackApp.name", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        slackApp: { name: "" },
      }),
    );

    assert.throws(() => loadConfig(configPath, true), /slackApp\.name.*must be a non-empty string/);
  });

  it("throws when config file does not exist", () => {
    assert.throws(() => loadConfig("/nonexistent/path/config.json", true), /Config file not found/);
  });

  it("throws when config file is not valid JSON", () => {
    writeSlackAuth();
    mkdirSync(tmpDataDir, { recursive: true });
    writeFileSync(configPath, "{ invalid json }}}");

    assert.throws(() => loadConfig(configPath, true), /Config file is not valid JSON/);
  });

  // ---- Caching ----

  it("returns cached config on second call without forceReload", () => {
    writeSlackAuth();
    writeConfig(minimalConfig());

    const first = loadConfig(configPath, true);
    // Overwrite file with different data
    writeConfig(
      minimalConfig({
        claudeCode: { model: "haiku" },
      }),
    );
    const second = loadConfig(configPath);
    // Should still be cached
    assert.equal(second.claudeCode.model, first.claudeCode.model);
  });

  it("reloads config when forceReload is true", () => {
    writeSlackAuth();
    writeConfig(minimalConfig());

    const first = loadConfig(configPath, true);
    assert.equal(first.claudeCode.model, "sonnet");

    writeConfig(
      minimalConfig({
        claudeCode: { model: "haiku" },
      }),
    );
    const second = loadConfig(configPath, true);
    assert.equal(second.claudeCode.model, "haiku");
  });

  it("parses a valid mcpServers registry", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        mcpServers: {
          metabase: { alwaysLoad: false, description: "metabase queries" },
          github: { alwaysLoad: true, description: "GitHub MCP — PRs, issues" },
        },
      }),
    );

    const cfg = loadConfig(configPath, true);

    assert.deepEqual(cfg.mcpServers, {
      metabase: { alwaysLoad: false, description: "metabase queries" },
      github: { alwaysLoad: true, description: "GitHub MCP — PRs, issues" },
    });
  });

  it("treats mcpServers as optional", () => {
    writeSlackAuth();
    writeConfig(minimalConfig());

    const cfg = loadConfig(configPath, true);

    assert.equal(cfg.mcpServers, undefined);
  });

  it("throws when mcpServers is not an object", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        mcpServers: ["metabase", "monday"],
      }),
    );

    assert.throws(() => loadConfig(configPath, true), /Config 'mcpServers' must be an object/);
  });

  it("throws when an entry is missing alwaysLoad", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        mcpServers: {
          metabase: { description: "metabase queries" },
        },
      }),
    );

    assert.throws(
      () => loadConfig(configPath, true),
      /'mcpServers\.metabase\.alwaysLoad' must be a boolean/,
    );
  });

  it("throws when an entry's description is empty", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        mcpServers: {
          metabase: { alwaysLoad: false, description: "   " },
        },
      }),
    );

    assert.throws(
      () => loadConfig(configPath, true),
      /'mcpServers\.metabase\.description' must be a non-empty string/,
    );
  });

  it("throws when an entry is not an object", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        mcpServers: { metabase: "not-an-object" },
      }),
    );

    assert.throws(() => loadConfig(configPath, true), /'mcpServers\.metabase' must be an object/);
  });

  it("parses a valid mcpServers entry with toolMapping", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        mcpServers: {
          "mongodb-dev": {
            alwaysLoad: false,
            description: "dev",
            toolMapping: { name: "mongodb", label: "dev" },
          },
          "mongodb-prod": {
            alwaysLoad: true,
            description: "prod",
            toolMapping: { name: "mongodb" },
          },
        },
      }),
    );

    const cfg = loadConfig(configPath, true);

    assert.deepEqual(cfg.mcpServers, {
      "mongodb-dev": {
        alwaysLoad: false,
        description: "dev",
        toolMapping: { name: "mongodb", label: "dev" },
      },
      "mongodb-prod": {
        alwaysLoad: true,
        description: "prod",
        toolMapping: { name: "mongodb" },
      },
    });
  });

  it("throws when toolMapping is not an object", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        mcpServers: {
          "mongodb-dev": { alwaysLoad: false, description: "dev", toolMapping: "mongodb" },
        },
      }),
    );

    assert.throws(
      () => loadConfig(configPath, true),
      /'mcpServers\.mongodb-dev\.toolMapping' must be an object/,
    );
  });

  it("throws when toolMapping.name is missing or has whitespace", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        mcpServers: {
          "mongodb-dev": {
            alwaysLoad: false,
            description: "dev",
            toolMapping: { name: "" },
          },
        },
      }),
    );
    assert.throws(
      () => loadConfig(configPath, true),
      /'mcpServers\.mongodb-dev\.toolMapping\.name' must be a non-empty identifier/,
    );

    writeConfig(
      minimalConfig({
        mcpServers: {
          "mongodb-dev": {
            alwaysLoad: false,
            description: "dev",
            toolMapping: { name: "mongo db" },
          },
        },
      }),
    );
    assert.throws(
      () => loadConfig(configPath, true),
      /'mcpServers\.mongodb-dev\.toolMapping\.name' must be a non-empty identifier/,
    );
  });

  it("throws when toolMapping.label is empty", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        mcpServers: {
          "mongodb-dev": {
            alwaysLoad: false,
            description: "dev",
            toolMapping: { name: "mongodb", label: "   " },
          },
        },
      }),
    );

    assert.throws(
      () => loadConfig(configPath, true),
      /'mcpServers\.mongodb-dev\.toolMapping\.label' must be a non-empty string/,
    );
  });

  it("throws when toolMapping has unknown keys", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        mcpServers: {
          "mongodb-dev": {
            alwaysLoad: false,
            description: "dev",
            toolMapping: { name: "mongodb", label: "dev", extra: true },
          },
        },
      }),
    );

    assert.throws(
      () => loadConfig(configPath, true),
      /'mcpServers\.mongodb-dev\.toolMapping' contains unknown key 'extra'/,
    );
  });

  it.each(["member", "dev", "admin", "owner"])("keeps mcpServers minRole %s", (minRole) => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        mcpServers: { metabase: { alwaysLoad: false, description: "d", minRole } },
      }),
    );

    const cfg = loadConfig(configPath, true);

    assert.deepEqual(cfg.mcpServers, {
      metabase: { alwaysLoad: false, description: "d", minRole },
    });
  });

  it("keeps mcpServers minRole alongside toolMapping", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        mcpServers: {
          metabase: {
            alwaysLoad: false,
            description: "d",
            toolMapping: { name: "mb" },
            minRole: "dev",
          },
        },
      }),
    );

    const cfg = loadConfig(configPath, true);

    assert.deepEqual(cfg.mcpServers, {
      metabase: {
        alwaysLoad: false,
        description: "d",
        toolMapping: { name: "mb" },
        minRole: "dev",
      },
    });
  });

  it("leaves no minRole key when the field is absent", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        mcpServers: { metabase: { alwaysLoad: false, description: "d" } },
      }),
    );

    const cfg = loadConfig(configPath, true);

    assert.equal(Object.hasOwn(cfg.mcpServers?.metabase ?? {}, "minRole"), false);
  });

  it.each(["superuser", "system"])("throws on invalid mcpServers minRole %s", (minRole) => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        mcpServers: { metabase: { alwaysLoad: false, description: "d", minRole } },
      }),
    );

    assert.throws(
      () => loadConfig(configPath, true),
      /'mcpServers\.metabase\.minRole' must be one of: member, dev, admin, owner/,
    );
  });

  it.each(["clack:admin", "trivia:play", RESPONSE_RENDERING_TOPIC])(
    "throws when minRole is set on %s",
    (name) => {
      writeSlackAuth();
      writeConfig(
        minimalConfig({
          mcpServers: { [name]: { alwaysLoad: false, description: "d", minRole: "admin" } },
        }),
      );

      assert.throws(
        () => loadConfig(configPath, true),
        new RegExp(`'mcpServers\\.${name}\\.minRole' is not allowed`),
      );
    },
  );

  it.each(["clack:admin", "response-rendering"])("accepts %s without minRole", (name) => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        mcpServers: { [name]: { alwaysLoad: false, description: "d" } },
      }),
    );

    const cfg = loadConfig(configPath, true);

    assert.deepEqual(cfg.mcpServers, { [name]: { alwaysLoad: false, description: "d" } });
  });

  it("parses a valid skillPlugins registry", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        skillPlugins: {
          marketingskills: { lazyLoad: true, description: "Marketing playbooks" },
          othersskills: { lazyLoad: false },
        },
      }),
    );

    const cfg = loadConfig(configPath, true);

    assert.deepEqual(cfg.skillPlugins, {
      marketingskills: { lazyLoad: true, description: "Marketing playbooks" },
      othersskills: { lazyLoad: false, description: "" },
    });
  });

  it("treats skillPlugins as optional", () => {
    writeSlackAuth();
    writeConfig(minimalConfig());

    const cfg = loadConfig(configPath, true);

    assert.equal(cfg.skillPlugins, undefined);
  });

  it("throws when skillPlugins is not an object", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        skillPlugins: ["marketingskills"],
      }),
    );

    assert.throws(() => loadConfig(configPath, true), /Config 'skillPlugins' must be an object/);
  });

  it("throws when a skillPlugins entry is missing lazyLoad", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        skillPlugins: {
          marketingskills: { description: "Marketing playbooks" },
        },
      }),
    );

    assert.throws(
      () => loadConfig(configPath, true),
      /'skillPlugins\.marketingskills\.lazyLoad' must be a boolean/,
    );
  });

  it("throws when a skillPlugins entry has non-string description", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        skillPlugins: {
          marketingskills: { lazyLoad: false, description: 42 },
        },
      }),
    );

    assert.throws(
      () => loadConfig(configPath, true),
      /'skillPlugins\.marketingskills\.description' must be a string if provided/,
    );
  });

  it("throws when a skillPlugins entry is not an object", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        skillPlugins: { marketingskills: "lazy" },
      }),
    );

    assert.throws(
      () => loadConfig(configPath, true),
      /'skillPlugins\.marketingskills' must be an object/,
    );
  });

  it("throws when a lazy skillPlugins entry has no description", () => {
    writeSlackAuth();
    writeConfig(
      minimalConfig({
        skillPlugins: {
          marketingskills: { lazyLoad: true },
        },
      }),
    );

    assert.throws(
      () => loadConfig(configPath, true),
      /'skillPlugins\.marketingskills\.description' must be a non-empty string when lazyLoad is true/,
    );
  });
});

// ---------------------------------------------------------------------------
// getConfig
// ---------------------------------------------------------------------------

describe("getConfig", () => {
  it("returns the config after loadConfig has been called", () => {
    // loadConfig was called in the previous describe block, so cachedConfig
    // should be set. getConfig should not throw.
    const cfg = getConfig();
    assert.ok(cfg);
    assert.ok(cfg.slack);
    assert.ok(cfg.repositories);
  });
});

// ---------------------------------------------------------------------------
// taskCards / getTaskCardMaxDetails
// ---------------------------------------------------------------------------

describe("taskCards config", () => {
  const originalCwd = process.cwd();

  beforeEach(() => {
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
    mkdirSync(tmpBase, { recursive: true });
    process.chdir(tmpBase);
    writeSlackAuth();
  });

  afterEach(() => {
    process.chdir(originalCwd);
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true, force: true });
  });

  it("parses taskCards.maxDetailsPerGroup when set to a positive integer", () => {
    writeConfig(minimalConfig({ taskCards: { maxDetailsPerGroup: 8 } }));
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.taskCards?.maxDetailsPerGroup, 8);
    assert.equal(getTaskCardMaxDetails(), 8);
  });

  it("accepts maxDetailsPerGroup of 0 (header-only task cards)", () => {
    writeConfig(minimalConfig({ taskCards: { maxDetailsPerGroup: 0 } }));
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.taskCards?.maxDetailsPerGroup, 0);
    assert.equal(getTaskCardMaxDetails(), 0);
  });

  it("falls back to default when taskCards section is absent", () => {
    writeConfig(minimalConfig());
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.taskCards, undefined);
    assert.equal(getTaskCardMaxDetails(), DEFAULT_TASK_CARD_MAX_DETAILS);
  });

  it("falls back to default when maxDetailsPerGroup field is absent", () => {
    writeConfig(minimalConfig({ taskCards: {} }));
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.taskCards?.maxDetailsPerGroup, undefined);
    assert.equal(getTaskCardMaxDetails(), DEFAULT_TASK_CARD_MAX_DETAILS);
  });

  it("falls back to default when maxDetailsPerGroup is negative", () => {
    writeConfig(minimalConfig({ taskCards: { maxDetailsPerGroup: -1 } }));
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.taskCards?.maxDetailsPerGroup, undefined);
    assert.equal(getTaskCardMaxDetails(), DEFAULT_TASK_CARD_MAX_DETAILS);
  });

  it("falls back to default when maxDetailsPerGroup is a non-number", () => {
    writeConfig(minimalConfig({ taskCards: { maxDetailsPerGroup: "five" } }));
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.taskCards?.maxDetailsPerGroup, undefined);
    assert.equal(getTaskCardMaxDetails(), DEFAULT_TASK_CARD_MAX_DETAILS);
  });
});

// ---------------------------------------------------------------------------
// cron.maxRunHistory / getCronMaxRunHistory
// ---------------------------------------------------------------------------

describe("cron.maxRunHistory config", () => {
  const originalCwd = process.cwd();

  beforeEach(() => {
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
    mkdirSync(tmpBase, { recursive: true });
    process.chdir(tmpBase);
    writeSlackAuth();
  });

  afterEach(() => {
    process.chdir(originalCwd);
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true, force: true });
  });

  it("parses cron.maxRunHistory when set to a positive integer", () => {
    writeConfig(minimalConfig({ cron: { maxRunHistory: 200 } }));
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.cron?.maxRunHistory, 200);
    assert.equal(getCronMaxRunHistory(), 200);
  });

  it("falls back to default when field is absent", () => {
    writeConfig(minimalConfig());
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.cron?.maxRunHistory, undefined);
    assert.equal(getCronMaxRunHistory(), DEFAULT_SCHEDULED_MESSAGES_MAX_RUN_HISTORY);
  });

  it("falls back to default when value is zero or negative", () => {
    writeConfig(minimalConfig({ cron: { maxRunHistory: 0 } }));
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.cron?.maxRunHistory, undefined);
    assert.equal(getCronMaxRunHistory(), DEFAULT_SCHEDULED_MESSAGES_MAX_RUN_HISTORY);
  });

  it("falls back to default when value is a non-number", () => {
    writeConfig(minimalConfig({ cron: { maxRunHistory: "fifty" } }));
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.cron?.maxRunHistory, undefined);
    assert.equal(getCronMaxRunHistory(), DEFAULT_SCHEDULED_MESSAGES_MAX_RUN_HISTORY);
  });

  it("falls back to default when value is a non-integer", () => {
    writeConfig(minimalConfig({ cron: { maxRunHistory: 12.5 } }));
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.cron?.maxRunHistory, undefined);
    assert.equal(getCronMaxRunHistory(), DEFAULT_SCHEDULED_MESSAGES_MAX_RUN_HISTORY);
  });

  it("coerces userSchedules to false when enabled is false (logged warning)", () => {
    writeConfig(minimalConfig({ cron: { enabled: false, userSchedules: true } }));
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.cron?.enabled, false);
    assert.equal(cfg.cron?.userSchedules, false);
  });

  it("accepts cron.enabled: false with userSchedules absent", () => {
    writeConfig(minimalConfig({ cron: { enabled: false } }));
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.cron?.enabled, false);
    assert.equal(cfg.cron?.userSchedules, undefined);
  });

  it("reads legacy allowScheduledMessages into cron.userSchedules (deprecation fallback)", () => {
    writeConfig(minimalConfig({ allowScheduledMessages: true }));
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.cron?.userSchedules, true);
  });

  it("reads legacy scheduledMessagesMaxRunHistory into cron.maxRunHistory", () => {
    writeConfig(minimalConfig({ scheduledMessagesMaxRunHistory: 75 }));
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.cron?.maxRunHistory, 75);
  });
});

// ---------------------------------------------------------------------------
// cron.catchUp / getCronCatchUpDelayMinutes
// ---------------------------------------------------------------------------

describe("cron.catchUp config", () => {
  const originalCwd = process.cwd();

  beforeEach(() => {
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
    mkdirSync(tmpBase, { recursive: true });
    process.chdir(tmpBase);
    writeSlackAuth();
  });

  afterEach(() => {
    process.chdir(originalCwd);
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true, force: true });
  });

  it("parses cron.catchUp.delayMinutes and exposes it via the accessor", () => {
    writeConfig(minimalConfig({ cron: { catchUp: { delayMinutes: 10 } } }));
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.cron?.catchUp?.delayMinutes, 10);
    assert.equal(getCronCatchUpDelayMinutes(), 10);
  });

  it("accessor falls back to 3 when the block is absent", () => {
    writeConfig(minimalConfig());
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.cron?.catchUp, undefined);
    assert.equal(getCronCatchUpDelayMinutes(), 3);
  });

  it("accepts delayMinutes: 0", () => {
    writeConfig(minimalConfig({ cron: { catchUp: { delayMinutes: 0 } } }));
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.cron?.catchUp?.delayMinutes, 0);
    assert.equal(getCronCatchUpDelayMinutes(), 0);
  });

  it("rejects a negative delayMinutes at boot", () => {
    writeConfig(minimalConfig({ cron: { catchUp: { delayMinutes: -1 } } }));
    assert.throws(
      () => loadConfig(configPath, true),
      /cron\.catchUp\.delayMinutes.*must be an integer >= 0/,
    );
  });

  it("rejects a non-integer delayMinutes at boot", () => {
    writeConfig(minimalConfig({ cron: { catchUp: { delayMinutes: 2.5 } } }));
    assert.throws(
      () => loadConfig(configPath, true),
      /cron\.catchUp\.delayMinutes.*must be an integer >= 0/,
    );
  });

  it("rejects an unknown key in cron.catchUp at boot", () => {
    writeConfig(minimalConfig({ cron: { catchUp: { delay: 5 } } }));
    assert.throws(() => loadConfig(configPath, true), /cron\.catchUp.*unknown key 'delay'/);
  });
});

describe("language config", () => {
  beforeEach(() => {
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
    mkdirSync(tmpBase, { recursive: true });
    process.chdir(tmpBase);
    writeSlackAuth();
  });

  afterEach(() => {
    process.chdir(resolve(tmpBase, ".."));
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
  });

  it("is undefined when the field is absent", () => {
    writeConfig(minimalConfig());
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.language, undefined);
  });

  it("accepts 'en'", () => {
    writeConfig(minimalConfig({ language: "en" }));
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.language, "en");
  });

  it("accepts 'fr'", () => {
    writeConfig(minimalConfig({ language: "fr" }));
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.language, "fr");
  });

  it("rejects an unsupported language code with a descriptive error", () => {
    writeConfig(minimalConfig({ language: "de" }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) =>
        err instanceof Error &&
        err.message.includes("language") &&
        err.message.includes("en") &&
        err.message.includes("fr"),
    );
  });

  it("rejects a non-string language with a descriptive error", () => {
    writeConfig(minimalConfig({ language: 42 }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) => err instanceof Error && err.message.includes("language"),
    );
  });
});

describe("submitResponse config", () => {
  beforeEach(() => {
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
    mkdirSync(tmpBase, { recursive: true });
    process.chdir(tmpBase);
    writeSlackAuth();
  });

  afterEach(() => {
    process.chdir(resolve(tmpBase, ".."));
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
  });

  it("defaults maxAdditionalMessages to 5 when the section is absent", () => {
    writeConfig(minimalConfig());
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.submitResponse?.maxAdditionalMessages, DEFAULT_MAX_ADDITIONAL_MESSAGES);
    assert.equal(DEFAULT_MAX_ADDITIONAL_MESSAGES, 5);
  });

  it("defaults maxAdditionalMessages to 5 when the section is empty", () => {
    writeConfig(minimalConfig({ submitResponse: {} }));
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.submitResponse?.maxAdditionalMessages, DEFAULT_MAX_ADDITIONAL_MESSAGES);
  });

  it("accepts a valid in-range integer (3)", () => {
    writeConfig(minimalConfig({ submitResponse: { maxAdditionalMessages: 3 } }));
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.submitResponse?.maxAdditionalMessages, 3);
  });

  it("accepts the boundary value 1", () => {
    writeConfig(minimalConfig({ submitResponse: { maxAdditionalMessages: 1 } }));
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.submitResponse?.maxAdditionalMessages, 1);
  });

  it("accepts the boundary value 10", () => {
    writeConfig(minimalConfig({ submitResponse: { maxAdditionalMessages: 10 } }));
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.submitResponse?.maxAdditionalMessages, 10);
  });

  it("rejects 0 (below range)", () => {
    writeConfig(minimalConfig({ submitResponse: { maxAdditionalMessages: 0 } }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) =>
        err instanceof Error && err.message.includes("submitResponse.maxAdditionalMessages"),
    );
  });

  it("rejects 11 (above range)", () => {
    writeConfig(minimalConfig({ submitResponse: { maxAdditionalMessages: 11 } }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) =>
        err instanceof Error && err.message.includes("submitResponse.maxAdditionalMessages"),
    );
  });

  it("rejects a non-integer (4.5)", () => {
    writeConfig(minimalConfig({ submitResponse: { maxAdditionalMessages: 4.5 } }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) => err instanceof Error && err.message.includes("integer"),
    );
  });

  it("rejects a string value", () => {
    writeConfig(minimalConfig({ submitResponse: { maxAdditionalMessages: "five" } }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) => err instanceof Error && err.message.includes("integer"),
    );
  });

  it("rejects a non-object submitResponse section", () => {
    writeConfig(minimalConfig({ submitResponse: "nope" }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) => err instanceof Error && err.message.includes("submitResponse"),
    );
  });
});

// ---------------------------------------------------------------------------
// admin config
// ---------------------------------------------------------------------------

describe("admin.additionalWords config", () => {
  beforeEach(() => {
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
    mkdirSync(tmpBase, { recursive: true });
    process.chdir(tmpBase);
    writeSlackAuth();
  });

  afterEach(() => {
    process.chdir(resolve(tmpBase, ".."));
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
  });

  it("is undefined (and accessor returns []) when the section is absent", () => {
    writeConfig(minimalConfig());
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.admin, undefined);
    assert.deepEqual(getAdditionalAdminWords(), []);
  });

  it("normalizes (trim, lowercase, curly apostrophe) and dedupes entries", () => {
    writeConfig(
      minimalConfig({ admin: { additionalWords: ["  SUDO ", "sudo", "en tant qu’admin"] } }),
    );
    const cfg = loadConfig(configPath, true);
    assert.deepEqual(cfg.admin?.additionalWords, ["sudo", "en tant qu'admin"]);
    assert.deepEqual(getAdditionalAdminWords(), ["sudo", "en tant qu'admin"]);
  });

  it("treats an empty additionalWords array as absent (undefined)", () => {
    writeConfig(minimalConfig({ admin: { additionalWords: [] } }));
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.admin, undefined);
  });

  it("rejects an entry shorter than the minimum length", () => {
    writeConfig(minimalConfig({ admin: { additionalWords: ["ok", "a"] } }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) => err instanceof Error && err.message.includes("admin.additionalWords"),
    );
  });

  it("rejects an empty-string entry", () => {
    writeConfig(minimalConfig({ admin: { additionalWords: [""] } }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) => err instanceof Error && err.message.includes("admin.additionalWords"),
    );
  });

  it("rejects a non-string entry", () => {
    writeConfig(minimalConfig({ admin: { additionalWords: [123] } }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) => err instanceof Error && err.message.includes("admin.additionalWords"),
    );
  });

  it("rejects a non-array additionalWords", () => {
    writeConfig(minimalConfig({ admin: { additionalWords: "sudo" } }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) => err instanceof Error && err.message.includes("admin.additionalWords"),
    );
  });

  it("rejects a non-object admin section", () => {
    writeConfig(minimalConfig({ admin: "nope" }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) => err instanceof Error && err.message.includes("admin"),
    );
  });
});

// ---------------------------------------------------------------------------
// userSkills config
// ---------------------------------------------------------------------------

describe("userSkills config", () => {
  const originalCwd = process.cwd();

  beforeEach(() => {
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
    mkdirSync(tmpBase, { recursive: true });
    process.chdir(tmpBase);
    writeSlackAuth();
  });

  afterEach(() => {
    process.chdir(originalCwd);
  });

  it("is undefined when the block is absent", () => {
    writeConfig(minimalConfig());
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.userSkills, undefined);
  });

  it("accepts { enabled: true }", () => {
    writeConfig(minimalConfig({ userSkills: { enabled: true } }));
    const cfg = loadConfig(configPath, true);
    assert.deepEqual(cfg.userSkills, { enabled: true });
  });

  it("accepts { enabled: false }", () => {
    writeConfig(minimalConfig({ userSkills: { enabled: false } }));
    const cfg = loadConfig(configPath, true);
    assert.deepEqual(cfg.userSkills, { enabled: false });
  });

  it("rejects a non-object userSkills section", () => {
    writeConfig(minimalConfig({ userSkills: "nope" }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) => err instanceof Error && err.message.includes("userSkills"),
    );
  });

  it("rejects userSkills as array", () => {
    writeConfig(minimalConfig({ userSkills: [] }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) => err instanceof Error && err.message.includes("userSkills"),
    );
  });

  it("rejects non-boolean enabled", () => {
    writeConfig(minimalConfig({ userSkills: { enabled: "yes" } }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) => err instanceof Error && err.message.includes("userSkills.enabled"),
    );
  });

  it("rejects missing enabled field", () => {
    writeConfig(minimalConfig({ userSkills: {} }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) => err instanceof Error && err.message.includes("userSkills.enabled"),
    );
  });

  it("accepts maxBodyChars", () => {
    writeConfig(minimalConfig({ userSkills: { enabled: true, maxBodyChars: 50000 } }));
    const cfg = loadConfig(configPath, true);
    assert.deepEqual(cfg.userSkills, { enabled: true, maxBodyChars: 50000 });
  });

  for (const maxBodyChars of [1000, 200000]) {
    it(`accepts maxBodyChars at the bound ${maxBodyChars}`, () => {
      writeConfig(minimalConfig({ userSkills: { enabled: true, maxBodyChars } }));
      const cfg = loadConfig(configPath, true);
      assert.equal(cfg.userSkills?.maxBodyChars, maxBodyChars);
    });
  }

  for (const maxBodyChars of [500, 200001, 30000.5, "30000"]) {
    it(`rejects maxBodyChars ${JSON.stringify(maxBodyChars)}`, () => {
      writeConfig(minimalConfig({ userSkills: { enabled: true, maxBodyChars } }));
      assert.throws(
        () => loadConfig(configPath, true),
        (err: unknown) => err instanceof Error && err.message.includes("userSkills.maxBodyChars"),
      );
    });
  }

  it("rejects unknown sibling keys", () => {
    writeConfig(minimalConfig({ userSkills: { enabled: true, packs: {} } }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) =>
        err instanceof Error && err.message.includes("userSkills") && err.message.includes("packs"),
    );
  });
});

// ---------------------------------------------------------------------------
// assistant pane config
// ---------------------------------------------------------------------------

describe("assistant config", () => {
  const originalCwd = process.cwd();

  beforeEach(() => {
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
    mkdirSync(tmpBase, { recursive: true });
    process.chdir(tmpBase);
    writeSlackAuth();
  });

  afterEach(() => {
    process.chdir(originalCwd);
  });

  it("is undefined when the block is absent", () => {
    writeConfig(minimalConfig());
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.assistant, undefined);
  });

  it("parses a custom greeting", () => {
    writeConfig(minimalConfig({ assistant: { greeting: "Yo!" } }));
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.assistant?.greeting, "Yo!");
  });

  it("parses custom suggested prompts", () => {
    writeConfig(
      minimalConfig({
        assistant: { suggestedPrompts: [{ title: "T", message: "M" }] },
      }),
    );
    const cfg = loadConfig(configPath, true);
    assert.deepEqual(cfg.assistant?.suggestedPrompts, [{ title: "T", message: "M" }]);
  });

  it("rejects a non-object assistant section", () => {
    writeConfig(minimalConfig({ assistant: "nope" }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) => err instanceof Error && err.message.includes("assistant"),
    );
  });

  it("rejects an empty greeting", () => {
    writeConfig(minimalConfig({ assistant: { greeting: "   " } }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) => err instanceof Error && err.message.includes("assistant.greeting"),
    );
  });

  it("rejects more than 4 suggested prompts", () => {
    const prompts = Array.from({ length: 5 }, (_, i) => ({ title: `T${i}`, message: `M${i}` }));
    writeConfig(minimalConfig({ assistant: { suggestedPrompts: prompts } }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) => err instanceof Error && err.message.includes("suggestedPrompts"),
    );
  });

  it("rejects a prompt missing its message", () => {
    writeConfig(minimalConfig({ assistant: { suggestedPrompts: [{ title: "T" }] } }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) => err instanceof Error && err.message.includes("message"),
    );
  });
});

// ---------------------------------------------------------------------------
// tester config
// ---------------------------------------------------------------------------

describe("tester config", () => {
  const originalCwd = process.cwd();

  beforeEach(() => {
    if (existsSync(tmpBase)) rmSync(tmpBase, { recursive: true });
    mkdirSync(tmpBase, { recursive: true });
    process.chdir(tmpBase);
    writeSlackAuth();
  });

  afterEach(() => {
    process.chdir(originalCwd);
  });

  it("is undefined when the block is absent", () => {
    writeConfig(minimalConfig());
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.tester, undefined);
  });

  it("accepts { enabled: false } without sidecar fields", () => {
    writeConfig(minimalConfig({ tester: { enabled: false } }));
    const cfg = loadConfig(configPath, true);
    assert.deepEqual(cfg.tester, { enabled: false });
  });

  it("accepts a fully-populated enabled block", () => {
    writeConfig(
      minimalConfig({
        tester: {
          enabled: true,
          sidecarUrl: "http://clack-playwright:8931/mcp",
          recordingsDir: "/recordings",
          maxConcurrent: 2,
        },
      }),
    );
    const cfg = loadConfig(configPath, true);
    assert.deepEqual(cfg.tester, {
      enabled: true,
      sidecarUrl: "http://clack-playwright:8931/mcp",
      recordingsDir: "/recordings",
      maxConcurrent: 2,
    });
  });

  it("rejects a non-object tester section", () => {
    writeConfig(minimalConfig({ tester: "nope" }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) => err instanceof Error && err.message.includes("tester"),
    );
  });

  it("rejects non-boolean enabled", () => {
    writeConfig(minimalConfig({ tester: { enabled: "yes" } }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) => err instanceof Error && err.message.includes("tester.enabled"),
    );
  });

  it("rejects enabled: true without sidecarUrl/recordingsDir", () => {
    writeConfig(minimalConfig({ tester: { enabled: true } }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) =>
        err instanceof Error &&
        err.message.includes("tester.sidecarUrl") &&
        err.message.includes("required"),
    );
  });

  it("rejects a non-positive maxConcurrent", () => {
    writeConfig(
      minimalConfig({
        tester: {
          enabled: true,
          sidecarUrl: "http://sidecar/mcp",
          recordingsDir: "/recordings",
          maxConcurrent: 0,
        },
      }),
    );
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) => err instanceof Error && err.message.includes("tester.maxConcurrent"),
    );
  });

  it("rejects unknown keys", () => {
    writeConfig(minimalConfig({ tester: { enabled: false, uploadTargets: ["slack"] } }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) =>
        err instanceof Error &&
        err.message.includes("tester") &&
        err.message.includes("uploadTargets"),
    );
  });

  it("accepts the service keys (dockerProxyUrl, servicesBudgetMb, serviceImageAllowlist)", () => {
    writeConfig(
      minimalConfig({
        tester: {
          enabled: true,
          sidecarUrl: "http://clack-playwright:8931/mcp",
          recordingsDir: "/recordings",
          dockerProxyUrl: "http://clack-svc-launcher:2375",
          servicesBudgetMb: 512,
          serviceImageAllowlist: ["mysql:8", "redis:7"],
        },
      }),
    );
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.tester?.dockerProxyUrl, "http://clack-svc-launcher:2375");
    assert.equal(cfg.tester?.servicesBudgetMb, 512);
    assert.deepEqual(cfg.tester?.serviceImageAllowlist, ["mysql:8", "redis:7"]);
  });

  it("accepts servicesBudgetMb of 0", () => {
    writeConfig(minimalConfig({ tester: { enabled: false, servicesBudgetMb: 0 } }));
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.tester?.servicesBudgetMb, 0);
  });

  it("rejects an empty-string dockerProxyUrl", () => {
    writeConfig(minimalConfig({ tester: { enabled: false, dockerProxyUrl: " " } }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) => err instanceof Error && err.message.includes("tester.dockerProxyUrl"),
    );
  });

  it("rejects a negative or non-integer servicesBudgetMb", () => {
    writeConfig(minimalConfig({ tester: { enabled: false, servicesBudgetMb: -1 } }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) => err instanceof Error && err.message.includes("tester.servicesBudgetMb"),
    );
    writeConfig(minimalConfig({ tester: { enabled: false, servicesBudgetMb: 1.5 } }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) => err instanceof Error && err.message.includes("tester.servicesBudgetMb"),
    );
  });

  it("rejects a serviceImageAllowlist with non-string or empty entries", () => {
    writeConfig(
      minimalConfig({ tester: { enabled: false, serviceImageAllowlist: ["mysql:8", ""] } }),
    );
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) =>
        err instanceof Error && err.message.includes("tester.serviceImageAllowlist"),
    );
    writeConfig(minimalConfig({ tester: { enabled: false, serviceImageAllowlist: [42] } }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) =>
        err instanceof Error && err.message.includes("tester.serviceImageAllowlist"),
    );
  });

  it("keeps serviceAccess 'loopback'", () => {
    writeConfig(minimalConfig({ tester: { enabled: false, serviceAccess: "loopback" } }));
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.tester?.serviceAccess, "loopback");
  });

  it("keeps serviceAccess 'network'", () => {
    writeConfig(minimalConfig({ tester: { enabled: false, serviceAccess: "network" } }));
    const cfg = loadConfig(configPath, true);
    assert.equal(cfg.tester?.serviceAccess, "network");
  });

  it("rejects a serviceAccess other than 'network' or 'loopback'", () => {
    writeConfig(minimalConfig({ tester: { enabled: false, serviceAccess: "host" } }));
    assert.throws(
      () => loadConfig(configPath, true),
      (err: unknown) =>
        err instanceof Error &&
        err.message.includes(
          `Config 'tester.serviceAccess' must be "network" or "loopback" (got "host")`,
        ),
    );
  });
});

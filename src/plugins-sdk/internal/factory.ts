// Implementation half of the plugin SDK — bridge file (imports bot core).
// Kept OUT of `sdk.ts` so that plugins can value-import the `sdk.js` façade
// without evaluating the core module graph (sdk → cronScheduler → handlers/core
// → tools/server → lifecycle → registry → plugin). Core (registry/lifecycle) imports the factory
// from here; plugins never do — plugin tests get `createClackSdk` via
// `plugins-sdk/testHelpers.js`.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync, mkdirSync, watch as fsWatch, type FSWatcher } from "node:fs";
import { basename, join, normalize, isAbsolute } from "node:path";
import {
  createSdkMcpServer,
  type SdkMcpToolDefinition,
  type AnyZodRawShape,
} from "@anthropic-ai/claude-agent-sdk";
import { loadRoles, type UserRole } from "../../roles.js";
import { createUsersSurface } from "./users.js";
import { createCodeChannelsSurface, defaultCodeChannelsSurfaceDeps } from "./codeChannels.js";
import { createPullRequestsSurface, defaultPullRequestsSurfaceDeps } from "./pullRequests.js";
import { createMemorySurface } from "./memory.js";
import { createCronSurface } from "./cron.js";
import { createMessagingSurface } from "./messaging.js";
import { createPreferencesSurface } from "./preferences.js";
import type { RoleDir } from "../../cascadingConfigResolver.js";
import { topicPathPrefix } from "../../topicFolders.js";
import { openDmChannel } from "../../slack/channelResolver.js";
import { logger } from "../../logger.js";
import { getSlackClient as defaultGetSlackClient } from "../../slack/slackClient.js";
import type { PluginActionHandler, PluginViewHandler } from "../../slack/pluginActionRegistry.js";
import { findByPluginOwner, createJob, updateJob, deleteJob } from "../../cronJobs.js";
import { registerDelayedBootHandler } from "../../cronCatchUp.js";
import { registerCronFireGate } from "../../cronFireGates.js";
import { registerChangeOutcomeListener } from "../../changeOutcomeListeners.js";
import { findOpenCodeChannel } from "../../codeChannels/registry.js";
import { registerThreadSession, setThreadCreationContext } from "../../sessions.js";
import { clackQuery as defaultClackQuery } from "../../claude/query.js";
import { getConfig } from "../../config.js";
import { createFile, reservePath } from "../../managedFiles/files.js";
import { isPathInside, isPathInsideSync } from "../../pathContainment.js";
import { pluginOwner } from "../../managedFiles/roots.js";
import { readPluginSecret } from "../../pluginSecrets.js";
import { debounce } from "../../debounce.js";
import {
  featureId,
  keyZod,
  refuse,
  registerConnectionActionExecutor,
  registerConnectionFeature,
  registerConnectionProvider,
} from "../../connections/registry.js";
import { connectionsFetch, connectionsFetchBytes } from "../../connections/fetch.js";
import { lookupCallContext } from "../../connections/callContext.js";
import { openFile, type OpenFileScope } from "../../managedFiles/openFile.js";
import { stageConnectionAction } from "../../connections/pendingActions.js";
import { registerPluginRefKind } from "../../slack/pluginRefKinds.js";
import { textResult, errorResult, MAX_TOOL_OUTPUT_CHARS } from "../toolResults.js";
import { zodErrorToResult } from "../zodResult.js";
import {
  imageAndTextResult,
  sourceErrorResult,
  validateQuery,
  MAX_QUERY_LENGTH,
} from "../imageSearchResult.js";
import { BlockSchema, ALLOWED_BLOCK_TYPES } from "../../slack/blockSchema.js";
import {
  CONTAINER_MAX_CHILDREN,
  deliveredBlockCount,
  TOTAL_BLOCKS_LIMIT,
  validateBlocks,
} from "../../slack/blockValidate.js";
import { postStructuredMessage, notificationText } from "../../slack/messagePoster.js";
import { toRichTextWithEmoji } from "../../slack/richText.js";
import type { Lang } from "../../i18n/languages.js";
import type { App } from "@slack/bolt";
import type {
  ClackSdk,
  ClackSdkCapabilities,
  ClackSdkDeps,
  ClackSdkOpenFile,
  ClackSdkOpenFileResult,
  PluginDictionary,
  PluginLoadResult,
  PluginLogger,
  PluginMcpServerSpec,
  PluginToolDefinition,
  PluginVars,
  RegisteredActionEntry,
  RegisteredInstruction,
  RegisteredTool,
  RegisteredViewEntry,
  RegisterToolOptions,
  ToolGroupHandle,
  ToolMapping,
  RegisterPreferencesInput,
  RegisteredPreferences,
} from "../sdk.js";
import { z } from "zod";
import {
  connectionToolMappingZod,
  type ToolMappingConfig,
} from "../../streaming/toolMappingSchema.js";

function validateRelativePath(path: string): void {
  if (isAbsolute(path)) {
    throw new Error(`Absolute paths are not allowed: ${path}`);
  }
  const normalized = normalize(path);
  if (normalized.startsWith("..")) {
    throw new Error(`Path traversal is not allowed: ${path}`);
  }
}

/**
 * Refuses a target whose symlink-resolved location (through its nearest existing ancestor) leaves
 * the plugin's data folder. A plugin folder that does not exist yet resolves through its own
 * nearest existing ancestor, so nothing below it can be outside.
 */
async function assertInsidePluginFolder(pluginDir: string, path: string): Promise<void> {
  if (!(await isPathInside(join(pluginDir, path), pluginDir))) {
    throw new Error(`Path escapes the plugin data folder: ${path}`);
  }
}

/** Synchronous `assertInsidePluginFolder`, for `watchFile`. */
function assertInsidePluginFolderSync(pluginDir: string, path: string): void {
  if (!isPathInsideSync(join(pluginDir, path), pluginDir)) {
    throw new Error(`Path escapes the plugin data folder: ${path}`);
  }
}

async function defaultFindOpenCodeChannel(
  repo: string,
  branch: string,
): Promise<{ channelId: string } | null> {
  if (!getConfig().codeChannels?.enabled) return null;
  const entry = await findOpenCodeChannel(repo, branch);
  return entry ? { channelId: entry.channelId } : null;
}

/**
 * Opens a plugin-fetched file in the downloads folder of the access that fetched it: the
 * requester's private folder when the call used their own connection in their private
 * conversation, else the session's shared folder.
 */
async function openPluginFile(
  open: typeof openFile,
  ctx: unknown,
  file: ClackSdkOpenFile,
): Promise<ClackSdkOpenFileResult> {
  const entry = lookupCallContext(ctx);
  if (!entry) return errorResult("This file can only be opened from inside a tool call.");
  if (entry.sessionId === undefined) {
    return errorResult("This file can only be opened inside a conversation.");
  }
  const grantUser = entry.grantUserId ?? entry.requesterId;
  const scope: OpenFileScope =
    grantUser !== null &&
    entry.privateConversationOwner !== undefined &&
    entry.privateConversationOwner === grantUser
      ? { kind: "private", userId: grantUser, sessionId: entry.sessionId }
      : { kind: "shared", sessionId: entry.sessionId };
  return open({ ...file, scope });
}

export const defaultClackSdkDeps: ClackSdkDeps = {
  getSlackClient: defaultGetSlackClient,
  loadRoles,
  openDmChannel,
  registerThreadSession,
  setThreadCreationContext,
  findByPluginOwner,
  createJob,
  updateJob,
  deleteJob,
  registerDelayedBootHandler,
  registerCronFireGate,
  registerChangeOutcomeListener,
  clackQuery: defaultClackQuery,
  createFile,
  reservePath,
};

const WATCH_DEBOUNCE_MS = 500;

export function createClackSdk(
  pluginName: string,
  dataDir: string,
  deps: ClackSdkDeps = defaultClackSdkDeps,
): {
  sdk: ClackSdk;
  harvest: () => PluginLoadResult;
} {
  const instructions: RegisteredInstruction[] = [];
  const tools: RegisteredTool[] = [];
  const mcpServers: PluginMcpServerSpec[] = [];
  const toolMappings = new Map<string, ToolMapping>();
  const connectionToolMappings = new Map<string, ToolMappingConfig>();
  const watchers: FSWatcher[] = [];
  const actionHandlers: RegisteredActionEntry[] = [];
  const viewHandlers: RegisteredViewEntry[] = [];
  const errors: string[] = [];
  const capabilities: ClackSdkCapabilities = deps.capabilities ?? { crons: true };
  const pluginDataDir = join(dataDir, pluginName);
  const pluginPrefix = `plugin:${pluginName}:`;

  function registerToolOn<T extends AnyZodRawShape>(
    serverKey: string | undefined,
    minRole: UserRole,
    toolDef: PluginToolDefinition<T>,
    mapping: ToolMapping,
    options?: RegisterToolOptions,
  ): void {
    const connection = options?.requires?.connection;
    tools.push({
      name: toolDef.name,
      minRole,
      serverKey,
      ...(connection && {
        requiresConnection: {
          provider: connection.provider,
          feature: featureId(pluginName, connection.feature),
          ...(connection.shareInThread && { shareInThread: connection.shareInThread }),
        },
      }),
      ...(toolDef.redact && { redact: toolDef.redact }),
      pushTo: (target) => target.push(toolDef as SdkMcpToolDefinition<AnyZodRawShape>),
    });
    toolMappings.set(toolDef.name, mapping);
  }

  let reconciledSpecCount = 0;
  const namedToolGroups = new Set<string>();

  function assertGroupName(method: string, name: string): void {
    if (typeof name !== "string" || name.length === 0) {
      throw new Error(`${method} requires a non-empty name (plugin: ${pluginName})`);
    }
    if (name.includes(":")) {
      throw new Error(
        `${method} name must not contain ':' (got "${name}" in plugin "${pluginName}"). The SDK auto-prefixes the plugin name to produce "<plugin>:<name>".`,
      );
    }
    if (name.includes("+")) {
      throw new Error(
        `${method} name must not contain '+' (got "${name}" in plugin "${pluginName}"). The group's topic folder spells "<plugin>:<name>" as "<plugin>+<name>".`,
      );
    }
    if (mcpServers.some((s) => s.key === name)) {
      throw new Error(
        `${method}("${name}") reuses a group name in plugin "${pluginName}" — names must be unique within a plugin.`,
      );
    }
  }

  function createToolGroupHandle(key: string, kind: ToolGroupHandle["kind"]): ToolGroupHandle {
    const fullName = `${pluginName}:${key}`;
    return {
      fullName,
      pluginName,
      kind,
      toolName: (tool) => `mcp__${pluginName}_${key}__${tool}`,
      registerTool: (minRole, toolDef, mapping, options) =>
        registerToolOn(key, minRole, toolDef, mapping, options),
      addInstruction(role: RoleDir, filename: string, content: string): void {
        const filenameKey = `${topicPathPrefix(fullName)}${pluginName}__${filename}.md`;
        instructions.push({ role, filename: filenameKey, content });
      },
    };
  }

  function buildFullKey(key: string | RegExp): string | RegExp {
    if (typeof key === "string") {
      if (key.startsWith("plugin:")) {
        throw new Error(
          `Plugin "${pluginName}" attempted to register a key starting with "plugin:" ("${key}"). The SDK auto-prefixes; pass only the suffix.`,
        );
      }
      return pluginPrefix + key;
    }
    if (key.source.startsWith("plugin:") || key.source.startsWith("^plugin:")) {
      throw new Error(
        `Plugin "${pluginName}" attempted to register a RegExp whose source starts with "plugin:" (source: "${key.source}"). The SDK auto-prefixes; the source should match the suffix only.`,
      );
    }
    const cleaned = key.source.replace(/^\^/, "");
    return new RegExp("^" + pluginPrefix + cleaned, key.flags);
  }

  const pluginLogPrefix = `[${pluginName}]`;
  const pluginLogger: PluginLogger = {
    debug: (...args) => logger.debug(pluginLogPrefix, ...args),
    info: (...args) => logger.info(pluginLogPrefix, ...args),
    warn: (...args) => logger.warn(pluginLogPrefix, ...args),
    error: (...args) => logger.error(pluginLogPrefix, ...args),
  };

  let dictionary: PluginDictionary | null = null;
  const fallbackWarned = new Set<string>();
  let registeredPreferences: RegisteredPreferences | null = null;

  function activeLanguage(): Lang {
    try {
      return getConfig().language ?? "en";
    } catch {
      return "en";
    }
  }

  function interpolate(template: string, vars: PluginVars): string {
    let out = template;
    for (const [name, value] of Object.entries(vars)) {
      out = out.replaceAll(`{${name}}`, String(value));
    }
    return out;
  }

  function translate(key: string, vars?: PluginVars): string {
    if (dictionary === null) {
      throw new Error(
        `Plugin "${pluginName}" called sdk.t("${key}") before sdk.registerDictionary(...) — register your dictionary at plugin init.`,
      );
    }
    if (!(key in dictionary.en)) {
      throw new Error(`Plugin "${pluginName}": missing translation key "${key}" in \`en\` table`);
    }
    const lang = activeLanguage();
    let template = dictionary.en[key];
    if (lang !== "en") {
      const table = dictionary[lang];
      const value = table?.[key];
      if (value !== undefined && value !== "") {
        template = value;
      } else if (!fallbackWarned.has(key)) {
        fallbackWarned.add(key);
        pluginLogger.warn(
          `i18n: missing translation for key "${key}" in language "${lang}" — falling back to "en"`,
        );
      }
    }
    if (!vars) return template;
    return interpolate(template, vars);
  }

  const sdk: ClackSdk = {
    ...createCronSurface(pluginName, deps, (specCount, toolGroupNames) => {
      reconciledSpecCount += specCount;
      for (const name of toolGroupNames) namedToolGroups.add(name);
    }),
    ...createMessagingSurface(pluginName, pluginLogger, deps),

    logger: pluginLogger,
    capabilities,
    onChangeOutcome(handler): void {
      if (typeof handler !== "function") {
        throw new Error("onChangeOutcome: handler must be a function");
      }
      const register = deps.registerChangeOutcomeListener ?? registerChangeOutcomeListener;
      register(pluginName, handler);
    },
    async findOpenCodeChannel(repo, branch) {
      const find = deps.findOpenCodeChannel ?? defaultFindOpenCodeChannel;
      try {
        return await find(repo, branch);
      } catch (err) {
        pluginLogger.warn(
          `findOpenCodeChannel(${repo}, ${branch}) failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        return null;
      }
    },
    registerToolGroup(name: string, options: { description: string }): ToolGroupHandle {
      assertGroupName("registerToolGroup", name);
      if (typeof options?.description !== "string" || options.description.trim().length === 0) {
        throw new Error(
          `registerToolGroup("${name}") requires a non-empty description (plugin: ${pluginName})`,
        );
      }
      mcpServers.push({
        key: name,
        fullName: `${pluginName}:${name}`,
        kind: "onDemand",
        description: options.description,
      });
      return createToolGroupHandle(name, "onDemand");
    },
    registerCronToolGroup(name: string): ToolGroupHandle {
      assertGroupName("registerCronToolGroup", name);
      mcpServers.push({ key: name, fullName: `${pluginName}:${name}`, kind: "cron" });
      return createToolGroupHandle(name, "cron");
    },
    error(reason: string): void {
      errors.push(reason);
      logger.warn(pluginLogPrefix, "sdk.error:", reason);
    },
    addInlineInstruction(role: RoleDir, filename: string, content: string): void {
      instructions.push({ role, filename: `${pluginName}__${filename}.md`, content });
    },

    addPluginInstruction(role: RoleDir, filename: string, content: string): void {
      const key = `${topicPathPrefix(pluginName)}${pluginName}__${filename}.md`;
      instructions.push({ role, filename: key, content });
    },

    registerInlineTool<T extends AnyZodRawShape>(
      minRole: UserRole,
      toolDef: PluginToolDefinition<T>,
      mapping: ToolMapping,
      options?: RegisterToolOptions,
    ): void {
      registerToolOn(undefined, minRole, toolDef, mapping, options);
    },

    inlineToolName(tool: string): string {
      return `mcp__${pluginName}__${tool}`;
    },

    registerConnectionProvider: (spec) => registerConnectionProvider(pluginName, spec),

    registerConnectionFeature: (spec) => registerConnectionFeature(pluginName, spec),

    registerConnectionToolMappings: (featureKey, mapping) => {
      const label = `connection tool mapping '${featureKey}'`;
      if (!keyZod.safeParse(featureKey).success) {
        return refuse(pluginName, label, `${label}: feature key must match ^[a-z0-9-]+$`);
      }
      const parsed = connectionToolMappingZod.safeParse(mapping);
      if (!parsed.success) {
        return refuse(pluginName, label, zodErrorToResult(parsed.error, label).error);
      }
      if (connectionToolMappings.has(featureKey)) {
        return refuse(pluginName, label, `${label} is already registered`);
      }
      connectionToolMappings.set(featureKey, parsed.data);
      return { ok: true };
    },

    connections: {
      fetch: (ctx, provider, url, init) => connectionsFetch(pluginName, ctx, provider, url, init),
      fetchBytes: (ctx, provider, url, init) =>
        connectionsFetchBytes(pluginName, ctx, provider, url, init),
      registerAction: (key, executor) =>
        registerConnectionActionExecutor(pluginName, key, executor),
      stageAction: (ctx, action) => stageConnectionAction(pluginName, ctx, action),
    },

    registerRefKind: (spec) =>
      registerPluginRefKind(pluginName, spec, (toolName) =>
        tools.some((registered) => registered.name === toolName),
      ),

    async readFile(path: string): Promise<string | null> {
      validateRelativePath(path);
      await assertInsidePluginFolder(pluginDataDir, path);
      const fullPath = join(pluginDataDir, path);
      try {
        return await readFile(fullPath, "utf-8");
      } catch {
        return null;
      }
    },

    async readFileBuffer(path: string): Promise<Buffer | null> {
      validateRelativePath(path);
      await assertInsidePluginFolder(pluginDataDir, path);
      const fullPath = join(pluginDataDir, path);
      try {
        return await readFile(fullPath);
      } catch {
        return null;
      }
    },

    async writeFile(path: string, content: string): Promise<void> {
      validateRelativePath(path);
      await assertInsidePluginFolder(pluginDataDir, path);
      const fullPath = join(pluginDataDir, path);
      const parentDir = join(fullPath, "..");
      if (!existsSync(parentDir)) {
        await mkdir(parentDir, { recursive: true });
      }
      await writeFile(fullPath, content, "utf-8");
    },

    async readFileOrSeed(path: string, defaultContent: string): Promise<string> {
      const existing = await this.readFile(path);
      if (existing !== null) return existing;
      try {
        await this.writeFile(path, defaultContent);
      } catch (err) {
        pluginLogger.warn(
          `could not seed "${path}" (running on defaults): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      return defaultContent;
    },

    watchFile(path: string, callback: () => void): FSWatcher {
      validateRelativePath(path);
      assertInsidePluginFolderSync(pluginDataDir, path);
      const fullPath = join(pluginDataDir, path);
      const debounced = debounce(callback, WATCH_DEBOUNCE_MS);
      let watcher: FSWatcher;
      if (existsSync(fullPath)) {
        watcher = fsWatch(fullPath, debounced);
      } else {
        const parentDir = join(fullPath, "..");
        const base = basename(fullPath);
        if (existsSync(parentDir)) {
          watcher = fsWatch(parentDir, (_event, filename) => {
            if (filename === base) debounced();
          });
        } else {
          // Parent dir doesn't exist yet. Attach to the plugin data dir as a no-op so callers
          // always get back an FSWatcher; the contract is "missing file does not throw."
          if (!existsSync(pluginDataDir)) {
            try {
              mkdirSync(pluginDataDir, { recursive: true });
            } catch {
              /* best-effort */
            }
          }
          watcher = fsWatch(pluginDataDir, () => {
            /* no-op until parent/file exists */
          });
        }
      }
      watcher.on("error", (err) => {
        logger.warn(`[plugin:${pluginName}] watchFile("${path}") watcher error:`, err);
      });
      watcher.on("close", () => debounced.cancel());
      watchers.push(watcher);
      return watcher;
    },

    getSlackClient(): App["client"] | null {
      return deps.getSlackClient();
    },

    users: createUsersSurface(deps, pluginName, (message) => logger.warn(message)),
    codeChannels: createCodeChannelsSurface(
      { ...defaultCodeChannelsSurfaceDeps, ...deps.codeChannels },
      pluginName,
      (message) => logger.warn(message),
    ),
    pullRequests: createPullRequestsSurface({
      ...defaultPullRequestsSurfaceDeps,
      ...deps.pullRequests,
    }),

    memory: createMemorySurface({}, pluginName, (message) => logger.warn(message)),

    files: {
      create: (name, data) =>
        deps.createFile({
          root: "downloads",
          owner: pluginOwner(pluginName),
          name,
          data,
        }),
      reservePath: (name) =>
        deps.reservePath({
          root: "downloads",
          owner: pluginOwner(pluginName),
          name,
        }),
      open: (ctx, file) => openPluginFile(deps.openFile ?? openFile, ctx, file),
    },

    secrets: {
      get: (key) => (deps.readPluginSecret ?? readPluginSecret)(pluginName, key),
    },

    preferences: createPreferencesSurface({}, pluginName, (message) => logger.warn(message)),

    registerAction(key: string | RegExp, handler: PluginActionHandler): void {
      const fullKey = buildFullKey(key);
      actionHandlers.push({ key: fullKey, handler });
    },

    registerView(key: string | RegExp, handler: PluginViewHandler): void {
      const fullKey = buildFullKey(key);
      viewHandlers.push({ key: fullKey, handler });
    },

    actionId(key: string): string {
      if (key.startsWith("plugin:")) {
        throw new Error(
          `Plugin "${pluginName}" called actionId() with a key starting with "plugin:" ("${key}"). The SDK auto-prefixes; pass only the suffix.`,
        );
      }
      return pluginPrefix + key;
    },

    viewCallbackId(key: string): string {
      if (key.startsWith("plugin:")) {
        throw new Error(
          `Plugin "${pluginName}" called viewCallbackId() with a key starting with "plugin:" ("${key}"). The SDK auto-prefixes; pass only the suffix.`,
        );
      }
      return pluginPrefix + key;
    },

    requestSoftRestart(reason: string): void {
      const fn = deps.requestSoftRestart;
      if (!fn) {
        pluginLogger.warn(
          `requestSoftRestart("${reason}") called but no handler was wired into ClackSdkDeps — ignoring`,
        );
        return;
      }
      fn(`[plugin:${pluginName}] ${reason}`);
    },

    registerDictionary(dictionaries: PluginDictionary): void {
      if (
        dictionaries === null ||
        typeof dictionaries !== "object" ||
        typeof dictionaries.en !== "object" ||
        dictionaries.en === null
      ) {
        throw new Error(
          `registerDictionary requires an object with an \`en\` table (plugin: ${pluginName})`,
        );
      }
      dictionary = dictionaries;
      fallbackWarned.clear();
    },

    registerPreferences<T>(input: RegisterPreferencesInput<T>): void {
      if (
        input === null ||
        typeof input !== "object" ||
        input.schema === undefined ||
        !Array.isArray(input.fields)
      ) {
        errors.push(`registerPreferences requires { schema, fields } (plugin: ${pluginName})`);
        return;
      }
      const shapeKeys =
        typeof input.schema === "object" &&
        input.schema !== null &&
        "shape" in input.schema &&
        typeof input.schema.shape === "object" &&
        input.schema.shape !== null
          ? Object.keys(input.schema.shape)
          : null;
      const valid: typeof input.fields = [];
      for (const f of input.fields) {
        if (f.type !== "toggle") {
          pluginLogger.warn(
            `[plugin:${pluginName}] registerPreferences: unsupported field type "${f.type}" for "${f.key}" — dropping`,
          );
          continue;
        }
        if (shapeKeys !== null && !shapeKeys.includes(f.key)) {
          pluginLogger.warn(
            `[plugin:${pluginName}] registerPreferences: field "${f.key}" is not on the schema — dropping`,
          );
          continue;
        }
        valid.push(f);
      }
      if (valid.length === 0) {
        registeredPreferences = null;
        return;
      }
      if (registeredPreferences !== null) {
        pluginLogger.warn(
          `[plugin:${pluginName}] registerPreferences called more than once — last call wins`,
        );
      }
      registeredPreferences = {
        fields: valid,
        schema: input.schema as z.ZodType<object>,
        ...(input.title !== undefined ? { title: input.title } : {}),
        translate: (key: string) => translate(key),
      };
    },

    t(key: string, vars?: PluginVars): string {
      return translate(key, vars);
    },

    textResult,
    errorResult,
    MAX_TOOL_OUTPUT_CHARS,
    zodErrorToResult,
    imageAndTextResult,
    sourceErrorResult,
    validateQuery,
    MAX_QUERY_LENGTH,
    BlockSchema,
    ALLOWED_BLOCK_TYPES,
    validateBlocks,
    deliveredBlockCount,
    TOTAL_BLOCKS_LIMIT,
    CONTAINER_MAX_CHILDREN,
    postStructuredMessage,
    notificationText,
    toRichTextWithEmoji,
  };

  return {
    sdk,
    harvest: () => {
      // Materialize the plugin's inline tool definitions into a heterogeneous array for its server.
      const toolDefs: SdkMcpToolDefinition<AnyZodRawShape>[] = [];
      for (const registered of tools) {
        if (registered.serverKey === undefined) registered.pushTo(toolDefs);
      }
      const unnamedCronGroupErrors =
        reconciledSpecCount > 0
          ? mcpServers
              .filter((spec) => spec.kind === "cron" && !namedToolGroups.has(spec.fullName))
              .map(
                (spec) =>
                  `Cron tool group "${spec.fullName}" is named by none of the plugin's cron specs, so its tools never load.`,
              )
          : [];
      const mcpServer = createSdkMcpServer({
        name: pluginName,
        version: "1.0.0",
        tools: toolDefs,
      });
      return {
        name: pluginName,
        instructions,
        tools,
        mcpServers,
        toolMappings,
        connectionToolMappings,
        mcpServer,
        watchers,
        actionHandlers,
        viewHandlers,
        errors: [...errors, ...unnamedCronGroupErrors],
        ...(registeredPreferences ? { preferences: registeredPreferences } : {}),
      };
    },
  };
}

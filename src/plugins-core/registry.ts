import { resolve, dirname, basename, extname, relative } from "node:path";
import { createRequire } from "node:module";
import { createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { logger } from "../logger.js";
import { getConfig, getDataDir } from "../config.js";
import { createClackSdk, defaultClackSdkDeps } from "../plugins-sdk/internal/factory.js";
import type { ClackPlugin, ClackSdkDeps, PluginLoadResult } from "../plugins-sdk/sdk.js";
import { triviaPlugin } from "../plugins/trivia/index.js";
import { tenorGifPlugin } from "../plugins/tenor-gif/index.js";
import { giphyPlugin } from "../plugins/giphy/index.js";
import { casualTalkPlugin } from "../plugins/casual-talk/index.js";
import { commonsImageSearchPlugin } from "../plugins/commons-image-search/index.js";
import { braveImageSearchPlugin } from "../plugins/brave-image-search/index.js";
import { coverartImageSearchPlugin } from "../plugins/coverart-image-search/index.js";
import { tmdbImageSearchPlugin } from "../plugins/tmdb-image-search/index.js";
import { geminiImagePlugin } from "../plugins/gemini-image/index.js";
import { idlerPlugin } from "../plugins/idler/index.js";
import { geolocationPlugin } from "../plugins/geolocation/index.js";
import { googlePlugin } from "../plugins/google/index.js";
import { setLoadedPlugins } from "./state.js";
import {
  resolveLocalPluginFolder,
  scanLocalPluginFolder,
  type LocalPluginViolation,
} from "./localPluginScan.js";
import { defaultOwnerNoticeDeps, type OwnerNoticeDeps } from "../slack/ownerDm.js";
import { errorMessage } from "../errors.js";
import { isPlainPluginName } from "../secureDir.js";
import {
  registerAction as registerPluginAction,
  registerView as registerPluginView,
} from "../slack/pluginActionRegistry.js";

// ============================================================================
// Built-in Plugin Registry
// ============================================================================

export const BUILTIN_PLUGINS: { [key: string]: ClackPlugin } = {
  trivia: triviaPlugin,
  "tenor-gif": tenorGifPlugin,
  giphy: giphyPlugin,
  "casual-talk": casualTalkPlugin,
  "commons-image-search": commonsImageSearchPlugin,
  "brave-image-search": braveImageSearchPlugin,
  "coverart-image-search": coverartImageSearchPlugin,
  "tmdb-image-search": tmdbImageSearchPlugin,
  "gemini-image": geminiImagePlugin,
  idler: idlerPlugin,
  geolocation: geolocationPlugin,
  google: googlePlugin,
};

// ============================================================================
// External plugin loading
// ============================================================================

/**
 * Expected shape of an external plugin module's exports. The plugin function
 * may be exported as either a named `plugin` export or as the module's default.
 */
interface LocalPluginModule {
  plugin?: ClackPlugin;
  default?: ClackPlugin;
}

/**
 * A `plugins` config entry is either a built-in plugin name (e.g. `"giphy"`)
 * or a path to a local plugin module (e.g. `"data/plugins/my-gifs/index.js"`).
 * Path entries are detected by a `/` or a JS-family extension and loaded via
 * `createRequire` — Node 22+ supports requiring synchronous ESM, so the local
 * plugin can be a plain `.js` file. The plugin's namespace name is derived from
 * the parent directory.
 */
function isPathEntry(entry: string): boolean {
  return entry.includes("/") || /\.(m|c)?js$/.test(entry);
}

function deriveLocalPluginName(absPath: string): string {
  const parent = basename(dirname(absPath));
  if (parent && parent !== "." && parent !== "plugins") return parent;
  return basename(absPath, extname(absPath));
}

const requireFromCwd = createRequire(resolve(process.cwd(), "package.json"));

function loadLocalPluginModule(entry: string): { name: string; pluginFn: ClackPlugin | undefined } {
  const absPath = resolve(process.cwd(), entry);
  const mod: LocalPluginModule = requireFromCwd(absPath);
  const name = deriveLocalPluginName(absPath);
  const candidate = mod.plugin ?? mod.default;
  return { name, pluginFn: typeof candidate === "function" ? candidate : undefined };
}

const REFUSED_PLUGIN_NOTICE_KEYS = {
  titleKey: "plugins.refused.dm_title",
  entryKey: "plugins.refused.dm_entry",
  footerKey: "plugins.refused.dm_footer",
} as const;

const DUPLICATE_PLUGIN_NOTICE_KEYS = {
  titleKey: "plugins.duplicate.dm_title",
  entryKey: "plugins.duplicate.dm_entry",
  footerKey: "plugins.duplicate.dm_footer",
} as const;

const BAD_NAME_PLUGIN_NOTICE_KEYS = {
  titleKey: "plugins.bad_name.dm_title",
  entryKey: "plugins.bad_name.dm_entry",
  footerKey: "plugins.bad_name.dm_footer",
} as const;

/** Why a plugin was refused. */
type PluginRefusal =
  | { kind: "scan"; folder: string; violations: [LocalPluginViolation, ...LocalPluginViolation[]] }
  | { kind: "duplicate"; existing: string; refused: string }
  | { kind: "name"; refused: string };

/** Log a refused plugin and queue an owner notice about it. Never throws. */
function reportRefusedPlugin(name: string, refusal: PluginRefusal, deps: OwnerNoticeDeps): void {
  if (refusal.kind === "name") {
    logger.error(
      `Plugin name "${name}" is not a plain folder name (letters, digits, "_" and "-") — refusing ${refusal.refused}`,
    );
    deps.queueOwnerNotice(
      BAD_NAME_PLUGIN_NOTICE_KEYS,
      { plugin: name, refused: refusal.refused },
      `${name}:${refusal.refused}`,
    );
  } else if (refusal.kind === "scan") {
    for (const v of refusal.violations) {
      logger.error(`Plugin "${name}" refused: ${v.file}:${v.line} ${v.rule} ${v.detail}`);
    }
    const [first] = refusal.violations;
    deps.queueOwnerNotice(
      REFUSED_PLUGIN_NOTICE_KEYS,
      {
        plugin: name,
        file: relative(refusal.folder, first.file),
        line: first.line,
        rule: first.rule,
      },
      name,
    );
  } else {
    logger.error(
      `Duplicate plugin name "${name}": already loaded from ${refusal.existing} — refusing ${refusal.refused}`,
    );
    deps.queueOwnerNotice(
      DUPLICATE_PLUGIN_NOTICE_KEYS,
      { plugin: name, existing: refusal.existing, refused: refusal.refused },
      `${name}:${refusal.refused}`,
    );
  }
  deps.flushOwnerNotices().catch((error: unknown) => {
    logger.warn(`Failed to notify the owner about refused plugins: ${errorMessage(error)}`);
  });
}

/** Scan a local plugin's folder. Returns the scan refusal, or undefined when clean. */
function scanLocalPlugin(absPath: string): PluginRefusal | undefined {
  const folder = resolveLocalPluginFolder(absPath);
  const [first, ...rest] = scanLocalPluginFolder(folder);
  if (first === undefined) return undefined;
  return { kind: "scan", folder, violations: [first, ...rest] };
}

/**
 * Whether crons are enabled for this load. True when no config is loaded (fixture/test
 * paths); production calls loadConfig() before loadPlugins() at boot.
 */
function resolveCronsEnabled(): boolean {
  try {
    return getConfig().cron?.enabled !== false;
  } catch {
    return true;
  }
}

interface ResolvedPlugin {
  name: string;
  pluginFn: ClackPlugin;
}

/** Claims a plugin name for a source; false when another source already holds it. */
type ClaimName = (name: string, source: string) => boolean;

function loadPathEntryPlugin(
  entry: string,
  claimName: ClaimName,
  deps: OwnerNoticeDeps,
): ResolvedPlugin | undefined {
  const absPath = resolve(process.cwd(), entry);
  const localName = deriveLocalPluginName(absPath);
  const source = `local module "${absPath}"`;
  if (!isPlainPluginName(localName)) {
    reportRefusedPlugin(localName, { kind: "name", refused: source }, deps);
    return undefined;
  }
  if (!claimName(localName, source)) return undefined;
  const refusal = scanLocalPlugin(absPath);
  if (refusal) {
    reportRefusedPlugin(localName, refusal, deps);
    return undefined;
  }
  const { name, pluginFn } = loadLocalPluginModule(entry);
  if (!pluginFn) {
    logger.warn(
      `Local plugin "${entry}" did not export a \`plugin\` (or default) function — skipping`,
    );
    return undefined;
  }
  return { name, pluginFn };
}

function loadBuiltinPlugin(entry: string, claimName: ClaimName): ResolvedPlugin | undefined {
  const pluginFn = BUILTIN_PLUGINS[entry];
  if (!pluginFn) {
    logger.warn(`Unknown plugin "${entry}" — skipping (not found in built-in registry)`);
    return undefined;
  }
  if (!claimName(entry, `built-in plugin "${entry}"`)) return undefined;
  return { name: entry, pluginFn };
}

// ============================================================================
// Plugin Loading
// ============================================================================

export interface LoadedPlugins {
  results: PluginLoadResult[];
}

/**
 * Build a degraded `PluginLoadResult` for a plugin whose init threw. Exported so the
 * shape is unit-testable without driving the full plugin loader. Used by the registry's
 * catch path; admins see the resulting row in the Home Tab's `Status > Plugins` section
 * with its error banner rendered beneath.
 */
export function synthesizeErrorResult(name: string, error: unknown): PluginLoadResult {
  const message = error instanceof Error ? error.message : String(error);
  return {
    name,
    instructions: [],
    tools: [],
    mcpServers: [],
    toolMappings: new Map(),
    mcpServer: createSdkMcpServer({ name, version: "1.0.0", tools: [] }),
    watchers: [],
    actionHandlers: [],
    viewHandlers: [],
    errors: [message],
  };
}

export async function loadPlugins(
  pluginNames: string[],
  sdkDeps?: Partial<ClackSdkDeps>,
  dataDir: string = resolve(getDataDir(), "plugins"),
  ownerNoticeDeps: OwnerNoticeDeps = defaultOwnerNoticeDeps,
): Promise<LoadedPlugins> {
  const results: PluginLoadResult[] = [];
  const mergedDeps: ClackSdkDeps = {
    ...defaultClackSdkDeps,
    capabilities: { crons: resolveCronsEnabled() },
    ...sdkDeps,
  };

  const loadedSources = new Map<string, string>();
  const claimName: ClaimName = (name, source) => {
    const existing = loadedSources.get(name);
    if (existing !== undefined) {
      reportRefusedPlugin(name, { kind: "duplicate", existing, refused: source }, ownerNoticeDeps);
      return false;
    }
    loadedSources.set(name, source);
    return true;
  };

  for (const entry of pluginNames) {
    try {
      if (entry === "clack") {
        logger.warn(
          `Plugin name "clack" is reserved for the core MCP server — skipping plugin "${entry}"`,
        );
        continue;
      }

      const resolved = isPathEntry(entry)
        ? loadPathEntryPlugin(entry, claimName, ownerNoticeDeps)
        : loadBuiltinPlugin(entry, claimName);
      if (!resolved) continue;
      const { name, pluginFn } = resolved;

      const { sdk, harvest } = createClackSdk(name, dataDir, mergedDeps);
      await pluginFn(sdk);
      const result = harvest();
      results.push(result);
      logger.info(
        `Plugin "${name}" loaded: ${result.instructions.length} instructions, ${result.tools.length} tools`,
      );
    } catch (error) {
      logger.error(`Plugin "${entry}" failed to load — recording error:`, error);
      const errorName = isPathEntry(entry)
        ? deriveLocalPluginName(resolve(process.cwd(), entry))
        : entry;
      // Synthesize a degraded result so the failing plugin still appears in the loaded
      // set — admins see it in the Home Tab with its error banner instead of it being
      // silently dropped.
      results.push(synthesizeErrorResult(errorName, error));
    }
  }

  return { results };
}

/**
 * Install every plugin's harvested Slack action/view handlers into the central
 * dispatcher. Exposed for the lifecycle layer's reload path (which clears the
 * prior generation before re-installing). Most callers should use
 * `loadAndInstallPlugins` instead.
 */
export function installPluginInteractivity(plugins: LoadedPlugins): void {
  for (const result of plugins.results) {
    for (const entry of result.actionHandlers) {
      registerPluginAction(entry.key, entry.handler, result.name);
    }
    for (const entry of result.viewHandlers) {
      registerPluginView(entry.key, entry.handler, result.name);
    }
  }
}

/**
 * Load plugins, publish to global state, and install Slack interactivity in
 * one shot. These three steps must run together — splitting them once let a
 * cold-start path forget the install step, silently breaking every plugin
 * button click. Soft-restart callers must tear down the prior generation
 * (close watchers + `unregisterByPluginName`) before calling this.
 */
export async function loadAndInstallPlugins(
  pluginNames: string[],
  sdkDeps?: Partial<ClackSdkDeps>,
): Promise<LoadedPlugins> {
  const loaded = await loadPlugins(pluginNames, sdkDeps);
  setLoadedPlugins(loaded);
  installPluginInteractivity(loaded);
  return loaded;
}

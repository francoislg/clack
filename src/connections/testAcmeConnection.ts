/**
 * Integration-test fixture: an "acme" provider with one `acme:docs` feature, a plugin tool gated
 * on it, a connection-bound MCP server in a temp `mcp.json`, and a permission store over a temp
 * directory. Everything registered here goes through the real registry and mcp.json loader.
 */
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { getStateDir, type McpServerRegistry } from "../config.js";
import { defaultMcpDeps, getConnectionMcpServers, resetMcpCache } from "../mcp.js";
import { checkRemoteServer, defaultMcpCredentialGuard } from "../mcpCredentialCheck.js";
import type { PluginLoadResult } from "../plugins-sdk/sdk.js";
import type { ResilientStoreDeps } from "../state/resilientStore.js";
import { stub } from "../testStubs.js";
import type { ConnectionVerdictDeps } from "../tools/pluginConnectionGate.js";
import { resetConnectionPermissionsForTesting } from "./permissions.js";
import {
  getFeature,
  getProvider,
  registerConnectionFeature,
  registerConnectionProvider,
  resetConnectionRegistryForTesting,
  type FeatureChildrenSpec,
} from "./registry.js";
import type { ConnectionGrant } from "./store.js";

export const ACME_FEATURE = "acme:docs";
export const ACME_SERVER = "acme-docs-mcp";

/** A plugin whose one tool requires the `acme:docs` connection feature. */
export const ACME_PLUGIN = stub<PluginLoadResult>({
  name: "acme",
  mcpServers: [],
  tools: [
    {
      name: "search_docs",
      minRole: "member",
      requiresConnection: { provider: "acme", feature: ACME_FEATURE },
      pushTo: () => {},
    },
  ],
});

/** The registry entries of the connection-bound server and one unbound server. */
export const ACME_REGISTRY: McpServerRegistry = {
  [ACME_SERVER]: { alwaysLoad: false, description: "Acme docs" },
  other: { alwaysLoad: false, description: "Another server" },
};

// Connections count as enabled without a real secrets key.
export const ACME_VERDICT_DEPS: ConnectionVerdictDeps = {
  getFeature,
  getProvider,
  connectionsEnabled: () => true,
};

/** An active grant of `acme:docs` for `userId`. */
export function acmeGrant(userId: string, account: string): ConnectionGrant {
  return {
    userId,
    provider: "acme",
    account,
    scopes: ["openid", "docs.read"],
    features: [ACME_FEATURE],
    status: "active",
    connectedAt: "2026-01-01T00:00:00.000Z",
    secret: { iv: "", ciphertext: "", tag: "" },
  };
}

/** Store deps over `node:fs/promises` with every state-dir path rewritten into `dir`. */
export function storeDepsIn(dir: string): ResilientStoreDeps {
  const stateDir = getStateDir();
  const inDir = (path: string): string =>
    path.startsWith(stateDir) ? join(dir, path.slice(stateDir.length)) : join(dir, basename(path));
  return {
    readFile: (path) => readFile(inDir(path), "utf-8"),
    writeFile: (path, data) => writeFile(inDir(path), data),
    fileExists: async (path) => {
      try {
        await stat(inDir(path));
        return true;
      } catch {
        return false;
      }
    },
    mkdir: (path, opts) => mkdir(inDir(path), opts),
  };
}

/**
 * Registers the acme provider and feature, and loads an `mcp.json` holding the connection-bound
 * server from `dir` the way production does. `options.children` gives the feature a children spec.
 */
export async function setUpAcmeConnection(
  dir: string,
  options: { children?: FeatureChildrenSpec } = {},
): Promise<void> {
  registerConnectionProvider("acme", {
    key: "acme",
    label: "Acme",
    authorizeUrl: "https://auth.acme.example/authorize",
    tokenUrl: "https://auth.acme.example/token",
    clientIdKey: "ACME_CLIENT_ID",
    clientSecretKey: "ACME_CLIENT_SECRET",
    baseScopes: ["openid"],
    apiHosts: ["mcp.acme.example"],
  });
  registerConnectionFeature("acme", {
    provider: "acme",
    key: "docs",
    label: "Acme docs",
    scopes: ["docs.read"],
    ...(options.children ? { children: options.children } : {}),
  });

  const mcpPath = join(dir, "mcp.json");
  await writeFile(
    mcpPath,
    JSON.stringify({
      mcpServers: {
        [ACME_SERVER]: {
          type: "http",
          url: "https://mcp.acme.example/mcp",
          headers: { Authorization: "Bearer ${CLACK_CONNECTION_TOKEN}" },
          connection: ACME_FEATURE,
        },
      },
    }),
  );
  getConnectionMcpServers({
    ...defaultMcpDeps,
    existsSync: () => existsSync(mcpPath),
    readFileSync: (_path, options) => readFileSync(mcpPath, options),
    // The real remote-server check, against a credentials dir inside the temp directory.
    credentialGuard: {
      ...defaultMcpCredentialGuard,
      checkRemote: (server) =>
        checkRemoteServer(server, [{ label: "credentials directory", path: join(dir, "secure") }]),
    },
  });
}

/** Clears the registry, the permission warnings and the mcp.json cache. */
export function resetAcmeConnection(): void {
  resetConnectionRegistryForTesting();
  resetConnectionPermissionsForTesting();
  resetMcpCache();
}

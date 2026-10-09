import { buildMcpServerEnv } from "./agentSandbox/agentEnv.js";
import { errorMessage } from "./errors.js";
import { listStdioServerTools, StdioListError } from "./mcpStdioTools.js";
import { scrub } from "./secretRedaction.js";

const DIAGNOSE_TIMEOUT_MS = 15_000;

interface StdioConfig {
  type?: "stdio";
  command: string;
  args?: string[];
  env?: Record<string, string>;
}

interface RemoteConfig {
  type: "sse" | "http";
  url: string;
  headers?: Record<string, string>;
}

export type DiagnosableConfig = StdioConfig | RemoteConfig;

export interface DiagnoseDeps {
  listStdioServerTools: typeof listStdioServerTools;
  buildMcpServerEnv: typeof buildMcpServerEnv;
}

export const defaultDiagnoseDeps: DiagnoseDeps = { listStdioServerTools, buildMcpServerEnv };

export async function diagnoseMcpServer(
  config: DiagnosableConfig,
  deps: DiagnoseDeps = defaultDiagnoseDeps,
): Promise<string> {
  const output = "url" in config ? await diagnoseHttp(config) : await diagnoseStdio(config, deps);
  return scrub(output);
}

function stdioFailure(error: StdioListError): string {
  const stderr = error.stderrTail;
  switch (error.failure) {
    case "spawn":
      return `spawn error: ${errorMessage(error.cause)}`;
    case "timeout":
      return `timed out after ${DIAGNOSE_TIMEOUT_MS}ms${stderr ? `: ${stderr}` : ""}`;
    case "exit":
      return stderr
        ? `exit ${error.exitCode ?? "?"}: ${stderr}`
        : `exited with code ${error.exitCode ?? "?"} (no stderr)`;
    case "protocol":
      return error.message;
  }
}

async function diagnoseStdio(config: StdioConfig, deps: DiagnoseDeps): Promise<string> {
  try {
    await deps.listStdioServerTools(
      { command: config.command, args: config.args },
      deps.buildMcpServerEnv(config.env),
      DIAGNOSE_TIMEOUT_MS,
    );
    return "handshake succeeded but SDK reported failure — check tool list";
  } catch (error) {
    return error instanceof StdioListError ? stdioFailure(error) : errorMessage(error);
  }
}

async function diagnoseHttp(config: RemoteConfig): Promise<string> {
  try {
    const response = await fetch(config.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...config.headers,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "clack-diagnose", version: "1.0.0" },
        },
      }),
      signal: AbortSignal.timeout(DIAGNOSE_TIMEOUT_MS),
    });

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      return `HTTP ${response.status}${body ? `: ${scrub(body).slice(0, 200)}` : ""}`;
    }
    return "handshake succeeded but SDK reported failure";
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

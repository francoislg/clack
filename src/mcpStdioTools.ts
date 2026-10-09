import {
  spawn,
  type ChildProcessWithoutNullStreams,
  type SpawnOptionsWithoutStdio,
} from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ReadBuffer, serializeMessage } from "@modelcontextprotocol/sdk/shared/stdio.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ErrorCode, McpError, type JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";

const DEFAULT_TIMEOUT_MS = 30_000;
const STDERR_TAIL_CHARS = 500;
/** How long `close()` waits for the killed child to exit before sending SIGKILL. */
const CLOSE_WAIT_MS = 2_000;

export interface StdioServerCommand {
  command: string;
  args?: string[];
}

/** Starts the server's child process; injectable for tests. */
export type SpawnStdioChild = (
  command: string,
  args: readonly string[],
  options: SpawnOptionsWithoutStdio,
) => ChildProcessWithoutNullStreams;

/** Why a listing failed: the child never started, exited, timed out, or broke the protocol. */
export type StdioListFailure = "spawn" | "exit" | "timeout" | "protocol";

/** A failed `listStdioServerTools`, with what the child left behind. */
export class StdioListError extends Error {
  constructor(
    message: string,
    readonly failure: StdioListFailure,
    readonly stderrTail: string,
    /** The child's exit code; null when a signal ended it, undefined when it had not exited. */
    readonly exitCode: number | null | undefined,
    options: { cause: unknown },
  ) {
    super(message, options);
    this.name = "StdioListError";
  }
}

/**
 * Stdio transport whose child gets exactly `env`. The MCP SDK's own stdio transport merges
 * a default set of the parent's variables into the child's environment, which would hide a
 * server that only works with a variable the agent env allowlist drops.
 */
export class ExactEnvStdioTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;

  spawnFailed = false;
  exitCode: number | null | undefined;

  private child: ChildProcessWithoutNullStreams | undefined;
  private exited = false;
  private readonly buffer = new ReadBuffer();
  private stderr = "";

  constructor(
    private readonly server: StdioServerCommand,
    private readonly env: Record<string, string>,
    private readonly spawnChild: SpawnStdioChild = spawn,
  ) {}

  stderrTail(): string {
    return this.stderr.trim().slice(-STDERR_TAIL_CHARS);
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = this.spawnChild(this.server.command, this.server.args ?? [], {
        env: this.env,
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
      });
      this.child = child;
      child.on("error", (error) => {
        if (child.pid === undefined) {
          this.spawnFailed = true;
          this.exited = true;
        }
        reject(error);
        this.onerror?.(error);
      });
      child.on("spawn", () => resolve());
      child.on("exit", (code) => {
        this.exited = true;
        this.exitCode = code;
      });
      child.on("close", (code) => {
        this.exited = true;
        if (this.exitCode === undefined) this.exitCode = code;
        this.onclose?.();
      });
      child.stdin.on("error", (error) => this.onerror?.(error));
      child.stderr.on("data", (chunk: Buffer) => {
        this.stderr = (this.stderr + chunk.toString()).slice(-STDERR_TAIL_CHARS * 2);
      });
      child.stdout.on("data", (chunk: Buffer) => {
        this.buffer.append(chunk);
        try {
          for (
            let message = this.buffer.readMessage();
            message;
            message = this.buffer.readMessage()
          ) {
            this.onmessage?.(message);
          }
        } catch (error) {
          this.onerror?.(error instanceof Error ? error : new Error(String(error)));
        }
      });
    });
  }

  send(message: JSONRPCMessage): Promise<void> {
    return new Promise((resolve) => {
      const child = this.child;
      if (!child?.stdin.writable) {
        resolve();
        return;
      }
      if (child.stdin.write(serializeMessage(message))) {
        resolve();
        return;
      }
      const settle = (): void => {
        child.stdin.off("drain", settle);
        child.off("close", settle);
        resolve();
      };
      child.stdin.once("drain", settle);
      child.once("close", settle);
    });
  }

  async close(): Promise<void> {
    this.buffer.clear();
    const child = this.child;
    if (!child || this.exited) return;
    let timer: NodeJS.Timeout | undefined;
    const exited = new Promise<void>((resolve) => {
      const settle = (): void => {
        child.off("exit", settle);
        child.off("close", settle);
        resolve();
      };
      child.once("exit", settle);
      child.once("close", settle);
      timer = setTimeout(() => {
        child.kill("SIGKILL");
        settle();
      }, CLOSE_WAIT_MS);
    });
    child.kill();
    await exited;
    clearTimeout(timer);
  }
}

function classify(error: unknown, transport: ExactEnvStdioTransport): StdioListFailure {
  if (transport.spawnFailed) return "spawn";
  if (transport.exitCode !== undefined) return "exit";
  if (error instanceof McpError && error.code === ErrorCode.RequestTimeout) return "timeout";
  return "protocol";
}

/**
 * Spawns a stdio MCP server with exactly `env`, lists its tools, and stops it. Rejects with a
 * `StdioListError` when the server fails to start, exits, or does not list within the
 * timeout; its message carries the tail of the server's stderr.
 */
export async function listStdioServerTools(
  server: StdioServerCommand,
  env: Record<string, string>,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<string[]> {
  const transport = new ExactEnvStdioTransport(server, env);
  const client = new Client({ name: "clack-sandbox-check", version: "1.0.0" });
  try {
    await client.connect(transport, { timeout: timeoutMs });
    const { tools } = await client.listTools({}, { timeout: timeoutMs });
    return tools.map((tool) => tool.name);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const stderr = transport.stderrTail();
    throw new StdioListError(
      stderr ? `${message} — stderr: ${stderr}` : message,
      classify(error, transport),
      stderr,
      transport.exitCode,
      { cause: error },
    );
  } finally {
    await client.close().catch(() => undefined);
  }
}

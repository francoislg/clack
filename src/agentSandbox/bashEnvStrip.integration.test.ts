import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { buildWorkerBashGuardHook } from "../changes/workerBashGuard.js";
import { clackQuery } from "../claude/query.js";
import { getClaudeConfigDir, getDataDir } from "../config.js";
import { initSecureDir } from "../secureDir.js";

const hasCredential = Boolean(process.env.CLAUDE_CODE_OAUTH_TOKEN || process.env.ANTHROPIC_API_KEY);

function toolResultTexts(messages: SDKMessage[]): string[] {
  const texts: string[] = [];
  for (const message of messages) {
    if (message.type !== "user") continue;
    const content = message.message.content;
    if (typeof content === "string") continue;
    for (const block of content) {
      if (block.type !== "tool_result") continue;
      if (typeof block.content === "string") texts.push(block.content);
      else for (const part of block.content ?? []) if (part.type === "text") texts.push(part.text);
    }
  }
  return texts;
}

describe("Bash env strip (real SDK run)", () => {
  let workDir: string;

  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), "bash-env-strip-"));
    vi.stubEnv("CLACK_SECURE_DIR", join(workDir, "secure"));
    await initSecureDir();
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await rm(workDir, { recursive: true, force: true });
  });

  it.skipIf(!hasCredential)(
    "runs Bash commands without the CLI credential in their environment",
    async () => {
      const cwd = join(workDir, "cwd");
      await mkdir(cwd, { recursive: true });
      const bashGuard = buildWorkerBashGuardHook({
        credentialsDir: join(workDir, "secure"),
        claudeConfigDir: getClaudeConfigDir(),
        dataDir: getDataDir(),
        allowedDataPaths: [],
      });

      const messages: SDKMessage[] = [];
      for await (const message of clackQuery({
        prompt:
          'Run exactly this command with the Bash tool, unchanged: echo "TOKEN=[$CLAUDE_CODE_OAUTH_TOKEN$ANTHROPIC_API_KEY]"\nThen reply with its output verbatim and nothing else.',
        options: {
          tools: ["Bash"],
          hooks: { PreToolUse: [bashGuard] },
          permissionMode: "bypassPermissions",
          allowDangerouslySkipPermissions: true,
          cwd,
          maxTurns: 3,
          model: "haiku",
        },
      })) {
        messages.push(message);
      }

      expect(toolResultTexts(messages).some((text) => text.includes("TOKEN=[]"))).toBe(true);
    },
    120_000,
  );
});

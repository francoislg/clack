/**
 * The credential guard against a real repository checkout on disk (real `realpath`): a
 * `.git/config` carrying a push token stays unreadable through the built-in file tools.
 *
 * What ripgrep then reads under an allowed Grep root (whether it descends into `.git`) is
 * the CLI's behaviour and needs a real CLI run; this file covers the guard's verdicts only.
 */
import type { HookCallback, PreToolUseHookInput } from "@anthropic-ai/claude-agent-sdk";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CREDENTIAL_DENY_REASON, createCredentialGuard } from "./credentialGuard.js";

const DENIED = {
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: CREDENTIAL_DENY_REASON,
  },
};
const ALLOWED = { continue: true };

let base: string;
let repo: string;
let hook: HookCallback;

function run(toolName: string, toolInput: unknown) {
  const input: PreToolUseHookInput = {
    hook_event_name: "PreToolUse",
    session_id: "s",
    transcript_path: "/t",
    cwd: repo,
    tool_name: toolName,
    tool_input: toolInput,
    tool_use_id: "u",
  };
  return hook(input, "u", { signal: new AbortController().signal });
}

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "clack-credential-guard-")));
  repo = join(base, "repo");
  await mkdir(join(repo, ".git"), { recursive: true });
  await writeFile(
    join(repo, ".git", "config"),
    '[remote "origin"]\n\turl = https://x-access-token:FAKE@example.com/r.git\n',
  );
  await writeFile(join(repo, "README.md"), "hello\n");
  const secure = join(base, "secure");
  await mkdir(secure);
  hook = createCredentialGuard({ protectedRoots: [secure, join(base, ".claude")] }).hooks[0];
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("credential guard on a real checkout", () => {
  it("denies Read of .git/config, relative and absolute", async () => {
    expect(await run("Read", { file_path: ".git/config" })).toEqual(DENIED);
    expect(await run("Read", { file_path: join(repo, ".git", "config") })).toEqual(DENIED);
  });

  it("denies Grep rooted at the .git directory", async () => {
    expect(await run("Grep", { pattern: "x-access-token", path: ".git" })).toEqual(DENIED);
  });

  it("allows Grep from the repository root and Read of a tracked file", async () => {
    expect(await run("Grep", { pattern: "x-access-token" })).toEqual(ALLOWED);
    expect(await run("Read", { file_path: "README.md" })).toEqual(ALLOWED);
  });
});

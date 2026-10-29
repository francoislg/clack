/**
 * The credential guard against a real repository checkout on disk (real `realpath`): a
 * `.git/config` carrying a push token stays unreadable through the built-in file tools.
 *
 * What ripgrep then reads under an allowed Grep root (whether it descends into `.git`) is
 * the CLI's behaviour and needs a real CLI run; this file covers the guard's verdicts only.
 */
import type { HookCallback, PreToolUseHookInput } from "@anthropic-ai/claude-agent-sdk";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CREDENTIAL_DENY_REASON,
  DATA_DENY_REASON,
  createCredentialGuard,
  type DataAccess,
} from "./credentialGuard.js";

const DENIED = {
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: CREDENTIAL_DENY_REASON,
  },
};
const DATA_DENIED = {
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: DATA_DENY_REASON,
  },
};
const ALLOWED = { continue: true };

let base: string;
let repo: string;
let hook: HookCallback;
let data: string;
let access: DataAccess;

function run(toolName: string, toolInput: unknown, cwd = repo) {
  const input: PreToolUseHookInput = {
    hook_event_name: "PreToolUse",
    session_id: "s",
    transcript_path: "/t",
    cwd,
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
  data = join(base, "data");
  await mkdir(join(data, "state"), { recursive: true });
  await writeFile(join(data, "state", "roles.json"), "{}\n");
  await mkdir(join(data, "sessions", "other"), { recursive: true });
  await writeFile(join(data, "sessions", "other", "context.json"), "{}\n");
  await mkdir(join(data, "downloads", "own"), { recursive: true });
  await writeFile(join(data, "downloads", "own", "report.csv"), "a,b\n");
  access = { readable: [repo], readableFiles: [], writable: [], confineWrites: false };
  hook = createCredentialGuard({
    protectedRoots: [secure, join(base, ".claude")],
    dataDir: data,
    access: () => access,
  }).hooks[0];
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

describe("data guard on a real data directory", () => {
  it("denies a Write through a committed worktree symlink pointing at data/state", async () => {
    const worktree = join(data, "worktrees", "repo", "worker-1");
    await mkdir(worktree, { recursive: true });
    await symlink(join(data, "state"), join(worktree, "state-link"));
    access = {
      readable: [worktree],
      readableFiles: [],
      writable: [worktree],
      confineWrites: true,
    };
    expect(
      await run("Write", { file_path: "state-link/roles.json", content: "{}" }, worktree),
    ).toEqual(DATA_DENIED);
    expect(await run("Write", { file_path: "src/app.ts", content: "x" }, worktree)).toEqual(
      ALLOWED,
    );
  });

  it("denies a relative ../sessions Read and allows the session's own downloads", async () => {
    const repositories = join(data, "repositories");
    await mkdir(repositories, { recursive: true });
    const own = join(data, "downloads", "own");
    access = {
      readable: [repositories, own],
      readableFiles: [],
      writable: [own],
      confineWrites: false,
    };
    expect(
      await run("Read", { file_path: "../sessions/other/context.json" }, repositories),
    ).toEqual(DATA_DENIED);
    expect(await run("Read", { file_path: join(own, "report.csv") }, repositories)).toEqual(
      ALLOWED,
    );
  });
});

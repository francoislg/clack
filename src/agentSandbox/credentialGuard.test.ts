import type { HookCallback, PreToolUseHookInput } from "@anthropic-ai/claude-agent-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ContainmentDeps } from "../pathContainment.js";
import {
  CREDENTIAL_DENY_REASON,
  GUARDED_FILE_TOOLS,
  createCredentialGuard,
} from "./credentialGuard.js";

const SECURE = "/srv/secure";
const CLAUDE_DIR = "/home/clack/.claude";
const REPOS = "/srv/data/repositories";
const CWD = REPOS;

function enoent(): Error {
  return Object.assign(new Error("ENOENT"), { code: "ENOENT" });
}

let realpath: ReturnType<typeof vi.fn<ContainmentDeps["realpath"]>>;
let hook: HookCallback;
let matcher: string | undefined;

function inputFor(toolName: string, toolInput: unknown, cwd = CWD): PreToolUseHookInput {
  return {
    hook_event_name: "PreToolUse",
    session_id: "s",
    transcript_path: "/t",
    cwd,
    tool_name: toolName,
    tool_input: toolInput,
    tool_use_id: "u",
  };
}

async function run(toolName: string, toolInput: unknown, cwd?: string) {
  return hook(inputFor(toolName, toolInput, cwd), "u", { signal: new AbortController().signal });
}

const DENIED = {
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: CREDENTIAL_DENY_REASON,
  },
};
const ALLOWED = { continue: true };

beforeEach(() => {
  const symlinks = new Map([[`${REPOS}/my-repo/link`, `${SECURE}/auth`]]);
  const missing = new Set([`${SECURE}/auth/newfile`]);
  realpath = vi.fn<ContainmentDeps["realpath"]>(async (p) => {
    if (missing.has(p)) throw enoent();
    for (const [link, target] of symlinks) {
      if (p === link || p.startsWith(`${link}/`)) return target + p.slice(link.length);
    }
    return p;
  });
  const guard = createCredentialGuard({ protectedRoots: [SECURE, CLAUDE_DIR], deps: { realpath } });
  hook = guard.hooks[0];
  matcher = guard.matcher;
});

describe("createCredentialGuard", () => {
  it("matches every guarded file tool", () => {
    expect(matcher?.split("|")).toEqual([...GUARDED_FILE_TOOLS]);
  });

  it("allows reading a repository file", async () => {
    expect(await run("Read", { file_path: "my-repo/src/index.ts" })).toEqual(ALLOWED);
  });

  it("denies reading a credential by absolute path", async () => {
    expect(await run("Read", { file_path: `${SECURE}/auth/.env` })).toEqual(DENIED);
  });

  it("denies reading a credential by relative path", async () => {
    expect(await run("Read", { file_path: "../../secure/auth/.env" })).toEqual(DENIED);
  });

  it("denies writing a not-yet-existing file in the credentials directory", async () => {
    expect(await run("Write", { file_path: `${SECURE}/auth/newfile`, content: "x" })).toEqual(
      DENIED,
    );
    expect(realpath).toHaveBeenCalledWith(`${SECURE}/auth/newfile`);
    expect(realpath).toHaveBeenCalledWith(`${SECURE}/auth`);
  });

  it("denies editing a credential", async () => {
    expect(
      await run("Edit", {
        file_path: `${SECURE}/auth/slack.json`,
        old_string: "a",
        new_string: "b",
      }),
    ).toEqual(DENIED);
  });

  it("denies reading inside the Claude config directory", async () => {
    expect(await run("Read", { file_path: `${CLAUDE_DIR}/.credentials.json` })).toEqual(DENIED);
  });

  it("denies a notebook path inside the credentials directory", async () => {
    expect(await run("NotebookEdit", { notebook_path: `${SECURE}/x.ipynb` })).toEqual(DENIED);
  });

  it("denies reading through a symlink into the credentials directory", async () => {
    expect(await run("Read", { file_path: "my-repo/link/.env" })).toEqual(DENIED);
  });

  it("allows a sibling directory with a similar name", async () => {
    expect(await run("Read", { file_path: "/srv/secure-backup/file.txt" })).toEqual(ALLOWED);
  });

  it("denies reading a repository .git/config", async () => {
    expect(await run("Read", { file_path: "my-repo/.git/config" })).toEqual(DENIED);
  });

  it("denies reading /proc/self/environ", async () => {
    expect(await run("Read", { file_path: "/proc/self/environ" })).toEqual(DENIED);
  });

  it("denies reading /dev/fd/3", async () => {
    expect(await run("Read", { file_path: "/dev/fd/3" })).toEqual(DENIED);
  });

  it("denies Grep inside a git directory", async () => {
    expect(await run("Grep", { pattern: "token", path: "my-repo/.git" })).toEqual(DENIED);
  });

  it("denies Grep whose glob targets .git", async () => {
    expect(await run("Grep", { pattern: "token", glob: "**/.git/config" })).toEqual(DENIED);
  });

  it("denies Glob whose pattern targets .git/config", async () => {
    expect(await run("Glob", { pattern: "*/.git/config" })).toEqual(DENIED);
  });

  it("denies Grep from the filesystem root", async () => {
    expect(await run("Grep", { pattern: "token", path: "/" })).toEqual(DENIED);
  });

  it("denies Grep from the parent of the credentials directory", async () => {
    expect(await run("Grep", { pattern: "token", path: "/srv" })).toEqual(DENIED);
  });

  it("denies Glob with an absolute pattern into the credentials directory", async () => {
    expect(await run("Glob", { pattern: `${SECURE}/**/*` })).toEqual(DENIED);
  });

  it("denies Glob with a relative pattern climbing into the credentials directory", async () => {
    expect(await run("Glob", { pattern: "../../secure/**" })).toEqual(DENIED);
  });

  it("allows a relative Glob without a parent segment", async () => {
    expect(await run("Glob", { pattern: "src/**/*.ts" })).toEqual(ALLOWED);
  });

  it("allows a relative Glob climbing into a sibling repository", async () => {
    expect(await run("Glob", { pattern: "../other-repo/**" })).toEqual(ALLOWED);
  });

  it("allows Grep from a repository root, defaulting to cwd", async () => {
    expect(await run("Grep", { pattern: "token", path: "my-repo" })).toEqual(ALLOWED);
    expect(await run("Grep", { pattern: "token" })).toEqual(ALLOWED);
  });

  it("allows a Glob inside a repository", async () => {
    expect(await run("Glob", { pattern: "src/**/*.ts", path: "my-repo" })).toEqual(ALLOWED);
  });

  it("denies WebFetch of a file: URL", async () => {
    expect(await run("WebFetch", { url: `file://${SECURE}/auth/.env`, prompt: "p" })).toEqual(
      DENIED,
    );
  });

  it("allows WebFetch of an http URL", async () => {
    expect(await run("WebFetch", { url: "https://example.com", prompt: "p" })).toEqual(ALLOWED);
  });

  it("allows input it cannot parse", async () => {
    expect(await run("Read", { nope: 1 })).toEqual(ALLOWED);
    expect(await run("Read", null)).toEqual(ALLOWED);
  });

  it("denies when path resolution fails unexpectedly", async () => {
    realpath.mockRejectedValue(Object.assign(new Error("EACCES"), { code: "EACCES" }));
    expect(await run("Read", { file_path: "my-repo/src/index.ts" })).toEqual(DENIED);
  });

  it("never echoes the path in the reason", async () => {
    const result = await run("Read", { file_path: `${SECURE}/auth/.env` });
    expect(JSON.stringify(result)).not.toContain(SECURE);
  });
});

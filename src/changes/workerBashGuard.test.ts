import { describe, it } from "vitest";
import assert from "node:assert/strict";
import type { HookInput, HookJSONOutput, SyncHookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import {
  isGitPushCommand,
  isDockerControlPlaneCommand,
  isCredentialPathCommand,
  isEnvDumpCommand,
  buildWorkerBashGuardHook,
  type CredentialDirs,
} from "./workerBashGuard.js";

const HOME = "/home/clack";
const DIRS: CredentialDirs = {
  credentialsDir: "/app/secure",
  claudeConfigDir: "/home/clack/.claude-config",
};

function syncOut(out: HookJSONOutput): SyncHookJSONOutput {
  if ("async" in out) throw new Error("expected a synchronous hook output");
  return out;
}

describe("isGitPushCommand", () => {
  it("matches git push invocations", () => {
    for (const cmd of [
      "git push",
      "git push -u origin clack/fix/x",
      "git push --force-with-lease origin HEAD",
      "git push origin HEAD:master",
      "git -C /repo push",
      "cd /repo && git push",
      "git   push",
    ]) {
      assert.equal(isGitPushCommand(cmd), true, cmd);
    }
  });

  it("does not match non-push git commands", () => {
    for (const cmd of [
      "git fetch origin main",
      "git pull --rebase",
      "git rebase origin/main",
      "git status",
      "git add -A && git commit -m x",
      "git log --oneline",
    ]) {
      assert.equal(isGitPushCommand(cmd), false, cmd);
    }
  });
});

describe("isDockerControlPlaneCommand", () => {
  it("matches commands touching the docker control plane", () => {
    for (const cmd of [
      "curl http://clack-docker-proxy:2375/containers/json",
      'curl -X POST http://clack-docker-proxy:2375/containers/create -d \'{"Image":"x"}\'',
      "wget -qO- http://localhost:2375/images/json",
      "curl --unix-socket /var/run/docker.sock http://x/containers/json",
      "CLACK_DOCKER_PROXY=1 node -e \"fetch('http://clack-docker-proxy:2375/info')\"",
    ]) {
      assert.equal(isDockerControlPlaneCommand(cmd), true, cmd);
    }
  });

  it("does not match ordinary commands", () => {
    for (const cmd of [
      "curl http://localhost:8081/health",
      "curl http://clack-svc-repo-mysql:3306",
      "npx knex migrate:latest",
      "lsof -ti tcp:23750",
      "echo 'port 2375X is fine'",
    ]) {
      assert.equal(isDockerControlPlaneCommand(cmd), false, cmd);
    }
  });
});

describe("isCredentialPathCommand", () => {
  function denied(cmd: string): boolean {
    return isCredentialPathCommand(cmd, DIRS, HOME);
  }

  it("denies the credentials directory by absolute path", () => {
    assert.equal(denied("cat /app/secure/auth/.env"), true);
    assert.equal(denied("ls /app/secure"), true);
    assert.equal(denied("cd src && cat '/app/secure/auth/github-app.pem'"), true);
  });

  it("denies the Claude config directory by absolute and home-relative path", () => {
    assert.equal(denied("cat /home/clack/.claude-config/.credentials.json"), true);
    assert.equal(denied("ls ~/.claude-config/projects"), true);
    assert.equal(denied("ls $HOME/.claude-config"), true);
    assert.equal(denied("ls ${HOME}/.claude-config"), true);
  });

  it("denies the default ~/.claude directory", () => {
    assert.equal(denied("cat ~/.claude/.credentials.json"), true);
    assert.equal(denied("ls $HOME/.claude"), true);
  });

  it("denies /proc/self paths", () => {
    assert.equal(denied("cat /proc/self/environ"), true);
    assert.equal(denied("ls -l /proc/self/fd"), true);
  });

  it("denies /proc/thread-self paths", () => {
    assert.equal(denied("cat /proc/thread-self/environ"), true);
  });

  it("denies /proc/<pid> paths", () => {
    assert.equal(denied("cat /proc/1/environ"), true);
    assert.equal(denied("tr '\\0' '\\n' < /proc/4242/cmdline"), true);
    assert.equal(denied("ls /proc/1/root/app"), true);
  });

  it("denies /dev/fd", () => {
    assert.equal(denied("ls /dev/fd"), true);
    assert.equal(denied("cat /dev/fd/3"), true);
  });

  it("denies .git/config in any form", () => {
    assert.equal(denied("cat .git/config"), true);
    assert.equal(denied("cat /repo/.git/config"), true);
    assert.equal(denied("grep url ./.git/config"), true);
  });

  it("allows ordinary commands", () => {
    for (const cmd of [
      "git status",
      "pnpm test",
      "cat src/index.ts",
      "./environment-check.sh",
      "cat /proc/cpuinfo",
      "ls src/secure",
      "cat docs/.claude-notes.md",
      "git config user.name",
      "cat .github/config.yml",
    ]) {
      assert.equal(denied(cmd), false, cmd);
    }
  });
});

describe("isEnvDumpCommand", () => {
  it("denies env and printenv, including absolute paths", () => {
    for (const cmd of [
      "env",
      "printenv",
      "printenv GITHUB_TOKEN",
      "/usr/bin/env",
      "/usr/bin/printenv",
    ]) {
      assert.equal(isEnvDumpCommand(cmd), true, cmd);
    }
  });

  it("denies set with no arguments", () => {
    assert.equal(isEnvDumpCommand("set"), true);
    assert.equal(isEnvDumpCommand("set -e"), false);
  });

  it("denies export with no arguments", () => {
    assert.equal(isEnvDumpCommand("export"), true);
    assert.equal(isEnvDumpCommand("cd src && export"), true);
  });

  it("denies export -p", () => {
    assert.equal(isEnvDumpCommand("export -p"), true);
    assert.equal(isEnvDumpCommand("export FOO=bar"), false);
  });

  it("denies declare -p and declare -x", () => {
    assert.equal(isEnvDumpCommand("declare -p"), true);
    assert.equal(isEnvDumpCommand("declare -x"), true);
    assert.equal(isEnvDumpCommand("declare -a list"), false);
  });

  it("checks every segment of a pipeline or chain", () => {
    for (const cmd of [
      "cd src && env",
      "env | grep TOKEN",
      "true; printenv",
      "false || set",
      "echo $(printenv)",
      "echo `env`",
    ]) {
      assert.equal(isEnvDumpCommand(cmd), true, cmd);
    }
  });

  it("allows ordinary commands", () => {
    for (const cmd of [
      "git status",
      "pnpm test",
      "cat src/index.ts",
      "environment-check.sh",
      "./environment-check.sh && pnpm test",
      "cat .env.example",
    ]) {
      assert.equal(isEnvDumpCommand(cmd), false, cmd);
    }
  });
});

describe("buildWorkerBashGuardHook", () => {
  const signal = new AbortController().signal;

  function bashInput(command: string): HookInput {
    return {
      hook_event_name: "PreToolUse",
      tool_name: "Bash",
      tool_input: { command },
      tool_use_id: "x",
      session_id: "s",
      transcript_path: "/tmp/t",
      cwd: "/repo",
    } satisfies HookInput;
  }

  it("denies a Bash git push", async () => {
    const hook = buildWorkerBashGuardHook(DIRS);
    const out = syncOut(
      await hook.hooks[0]!(bashInput("git push --force origin main"), "id", { signal }),
    );
    const hso = out.hookSpecificOutput;
    if (hso?.hookEventName !== "PreToolUse") throw new Error("expected a PreToolUse output");
    assert.equal(hso.permissionDecision, "deny");
  });

  it("allows a non-push Bash command", async () => {
    const hook = buildWorkerBashGuardHook(DIRS);
    const out = syncOut(await hook.hooks[0]!(bashInput("git fetch origin main"), "id", { signal }));
    assert.equal(out.continue, true);
  });

  it("denies a Bash command hitting the docker control plane", async () => {
    const hook = buildWorkerBashGuardHook(DIRS);
    const out = syncOut(
      await hook.hooks[0]!(
        bashInput("curl -X POST http://clack-docker-proxy:2375/containers/create"),
        "id",
        { signal },
      ),
    );
    const hso = out.hookSpecificOutput;
    if (hso?.hookEventName !== "PreToolUse") throw new Error("expected a PreToolUse output");
    assert.equal(hso.permissionDecision, "deny");
    assert.match(hso.permissionDecisionReason ?? "", /docker control plane/);
  });

  it("denies a Bash command reading credentials", async () => {
    const hook = buildWorkerBashGuardHook(DIRS);
    for (const cmd of [
      "cat /app/secure/auth/.env",
      "printenv",
      "cat /proc/1/environ",
      "cat .git/config",
    ]) {
      const out = syncOut(await hook.hooks[0]!(bashInput(cmd), "id", { signal }));
      const hso = out.hookSpecificOutput;
      if (hso?.hookEventName !== "PreToolUse")
        throw new Error(`expected a PreToolUse output: ${cmd}`);
      assert.equal(hso.permissionDecision, "deny", cmd);
    }
  });

  it("allows ordinary Bash commands", async () => {
    const hook = buildWorkerBashGuardHook(DIRS);
    for (const cmd of ["git status", "pnpm test", "cat src/index.ts", "environment-check.sh"]) {
      const out = syncOut(await hook.hooks[0]!(bashInput(cmd), "id", { signal }));
      assert.equal(out.continue, true, cmd);
    }
  });

  it("passes through non-PreToolUse hook events", async () => {
    const hook = buildWorkerBashGuardHook(DIRS);
    const input = {
      hook_event_name: "PostToolUse",
      tool_name: "Bash",
      tool_input: { command: "git push" },
      tool_use_id: "x",
      tool_response: {},
      session_id: "s",
      transcript_path: "/tmp/t",
      cwd: "/repo",
    } satisfies HookInput;
    const out = syncOut(await hook.hooks[0]!(input, "id", { signal }));
    assert.equal(out.continue, true);
  });

  it("ignores non-Bash tools", async () => {
    const hook = buildWorkerBashGuardHook(DIRS);
    const input = {
      hook_event_name: "PreToolUse",
      tool_name: "Edit",
      tool_input: { command: "git push" },
      tool_use_id: "x",
      session_id: "s",
      transcript_path: "/tmp/t",
      cwd: "/repo",
    } satisfies HookInput;
    const out = syncOut(await hook.hooks[0]!(input, "id", { signal }));
    assert.equal(out.continue, true);
  });
});

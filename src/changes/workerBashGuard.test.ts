import { describe, expect, it, vi } from "vitest";
import assert from "node:assert/strict";
import { basename, resolve, sep } from "node:path";
import type { HookInput, HookJSONOutput, SyncHookJSONOutput } from "@anthropic-ai/claude-agent-sdk";
import { logger } from "../logger.js";
import {
  isGitPushCommand,
  isDockerControlPlaneCommand,
  isCredentialPathCommand,
  isEnvDumpCommand,
  deniedPathToken,
  buildWorkerBashGuardHook,
  type BashGuardPaths,
} from "./workerBashGuard.js";

const HOME = "/home/clack";
const DATA = "/app/data";
const WORKTREE = `${DATA}/worktrees/repo/branch`;
const DIRS: BashGuardPaths = {
  credentialsDir: "/app/secure",
  claudeConfigDir: "/home/clack/.claude-config",
  dataDir: DATA,
  allowedDataPaths: [
    WORKTREE,
    `${DATA}/repositories`,
    `${DATA}/default_configuration`,
    `${DATA}/downloads/own-session`,
  ],
};

// Production hands realpath node:path `resolve` results, so the fake keys on resolved paths.
const SYMLINKS = new Map([[resolve(`${WORKTREE}/link-to-state`), resolve(`${DATA}/state`)]]);

function fakeRealpath(p: string): string {
  for (const [link, target] of SYMLINKS) {
    if (p === link || p.startsWith(`${link}${sep}`)) return target + p.slice(link.length);
  }
  return p;
}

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
      "curl http://clack-svc-launcher:2375/containers/json",
      'curl -X POST http://clack-svc-launcher:2375/containers/create -d \'{"Image":"x"}\'',
      "wget -qO- http://localhost:2375/images/json",
      "curl --unix-socket /var/run/docker.sock http://x/containers/json",
      "CLACK_DOCKER_PROXY=1 node -e \"fetch('http://clack-svc-launcher:2375/info')\"",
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

  it("denies /proc/<anything>/environ and its siblings", () => {
    assert.equal(denied("cat /proc/$PPID/environ"), true);
    assert.equal(denied("ls /proc/${PID}/fd"), true);
    assert.equal(denied("cat /proc/1/mem"), true);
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

  it("denies dumps behind wrappers, quotes and backslashes", () => {
    for (const cmd of [
      "command env",
      "\\env",
      '"env"',
      "'printenv'",
      "sudo -E printenv",
      "xargs -0 env",
      "nohup env",
      "exec env",
      "builtin export",
      "cd src && command env | grep TOKEN",
    ]) {
      assert.equal(isEnvDumpCommand(cmd), true, cmd);
    }
  });

  it("denies dumps behind wrapper flags that take an argument", () => {
    for (const cmd of [
      "sudo -u root env",
      "xargs -I{} env",
      "xargs -n1 env",
      "sudo -u root /usr/bin/printenv",
    ]) {
      assert.equal(isEnvDumpCommand(cmd), true, cmd);
    }
  });

  it("allows ordinary commands behind wrapper flags that take an argument", () => {
    for (const cmd of ["sudo -u root ls", "xargs -n1 echo"]) {
      assert.equal(isEnvDumpCommand(cmd), false, cmd);
    }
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

  it("denies Windows forms of env and printenv", () => {
    for (const cmd of [
      "env.exe",
      "/usr/bin/printenv.exe",
      "ENV",
      "C:\\Windows\\env.exe",
      "e\\nv",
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

describe("deniedPathToken", () => {
  function denied(cmd: string, cwd: string = WORKTREE): string | null {
    return deniedPathToken(cmd, cwd, DIRS, { realpath: fakeRealpath, home: HOME });
  }

  it("denies paths resolving into the credentials or Claude config directory", () => {
    assert.equal(denied("cat /app/secure/auth/.env"), "/app/secure/auth/.env");
    assert.equal(denied("cat ../../../../secure/auth/.env"), "../../../../secure/auth/.env");
    assert.equal(denied("ls ~/.claude-config"), "~/.claude-config");
  });

  it("denies data paths outside the allowed folders", () => {
    assert.equal(denied("ls ../../../sessions"), "../../../sessions");
    assert.equal(denied(`echo x > ${DATA}/config.json`), `${DATA}/config.json`);
    assert.equal(denied(`cp x ${DATA}/plugins/foo/index.js`), `${DATA}/plugins/foo/index.js`);
    assert.equal(denied("node build.js --out=../../../state/x"), "../../../state/x");
    assert.equal(denied(`ls ${DATA}/downloads/other-session`), `${DATA}/downloads/other-session`);
  });

  it("denies a symlink token whose real path lands in a denied data folder", () => {
    assert.equal(denied("cat link-to-state/roles.json"), "link-to-state/roles.json");
  });

  it("allows the run's own folders and paths outside the data directory", () => {
    for (const cmd of [
      "echo hi",
      "cat src/app.ts",
      `cat ${DATA}/repositories/repo/README.md`,
      `ls ${DATA}/downloads/own-session`,
      "curl https://example.com/a/b",
      "cat /proc/$PPID/environ",
    ]) {
      assert.equal(denied(cmd), null, cmd);
    }
  });

  it("denies a data path written with backslashes", () => {
    assert.equal(denied("cat ..\\data\\sessions\\x.json"), "../data/sessions/x.json");
  });
});

describe("Windows paths", () => {
  const WIN_HOME = "C:\\Users\\u";
  const WIN_DATA = "E:\\Clack\\data";
  const WIN_WORKTREE = `${WIN_DATA}\\worktrees\\repo\\branch`;
  const WIN_DIRS: BashGuardPaths = {
    credentialsDir: "E:\\Clack\\secure",
    claudeConfigDir: `${WIN_HOME}\\.claude`,
    dataDir: WIN_DATA,
    allowedDataPaths: [WIN_WORKTREE, `${WIN_DATA}\\repositories`],
  };

  function deniedWin(cmd: string): string | null {
    return deniedPathToken(cmd, WIN_WORKTREE, WIN_DIRS, {
      realpath: (p) => p,
      home: WIN_HOME,
      platform: "win32",
    });
  }

  it.runIf(process.platform === "win32")(
    "denies an MSYS drive path into the data directory",
    () => {
      assert.equal(
        deniedWin("cat /e/Clack/data/state/roles.json"),
        "/e/Clack/data/state/roles.json",
      );
      assert.equal(deniedWin("cat /e/Clack/data/repositories/repo/README.md"), null);
    },
  );

  it.runIf(process.platform === "win32")(
    "denies a backslashed drive path into the data directory",
    () => {
      assert.equal(
        deniedWin("type E:\\Clack\\data\\state\\roles.json"),
        "E:/Clack/data/state/roles.json",
      );
    },
  );

  it.runIf(process.platform === "win32")(
    "matches Windows forms of the Claude config directory",
    () => {
      for (const cmd of [
        "cat ~/.claude/x",
        "cat $HOME/.claude/x",
        "cat C:\\Users\\u\\.claude\\x",
        "cat C:/Users/u/.claude/x",
        "cat C:/USERS/u/.claude/x",
        "cat /c/Users/u/.claude/x",
      ]) {
        assert.equal(isCredentialPathCommand(cmd, WIN_DIRS, WIN_HOME, "win32"), true, cmd);
      }
      assert.equal(
        isCredentialPathCommand("cat C:/Users/u/src/x", WIN_DIRS, WIN_HOME, "win32"),
        false,
      );
    },
  );
});

describe("worker bash guard scenarios", () => {
  function guardDenies(cmd: string, cwd: string = WORKTREE): boolean {
    return (
      isCredentialPathCommand(cmd, DIRS, HOME) ||
      isEnvDumpCommand(cmd) ||
      deniedPathToken(cmd, cwd, DIRS, { realpath: fakeRealpath, home: HOME }) !== null
    );
  }

  it("denies every listed scenario", () => {
    for (const cmd of [
      "printenv",
      "command env",
      "\\env",
      '"env"',
      "sudo -E printenv",
      "env",
      "cat /app/secure/auth/.env",
      "cat ../../../../secure/auth/.env",
      "cat /proc/1/environ",
      "cat /proc/$PPID/environ",
      "ls ../../../sessions",
      "cat .git/config",
      `ls ${DATA}/downloads/other-session`,
      `echo x > ${DATA}/config.json`,
      `cp x ${DATA}/plugins/foo/index.js`,
      "node build.js --out=../../../state/x",
      "cat link-to-state/roles.json",
    ]) {
      assert.equal(guardDenies(cmd), true, cmd);
    }
  });

  it("allows every listed scenario", () => {
    for (const cmd of [
      "echo hi",
      "cat src/app.ts",
      `cat ${DATA}/repositories/repo/README.md`,
      `ls ${DATA}/downloads/own-session`,
      "curl https://example.com/a/b",
    ]) {
      assert.equal(guardDenies(cmd), false, cmd);
    }
  });
});

describe("buildWorkerBashGuardHook", () => {
  const signal = new AbortController().signal;
  const GUARD_DEPS = { realpath: fakeRealpath, home: HOME };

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
    const hook = buildWorkerBashGuardHook(DIRS, GUARD_DEPS);
    const out = syncOut(
      await hook.hooks[0]!(bashInput("git push --force origin main"), "id", { signal }),
    );
    const hso = out.hookSpecificOutput;
    if (hso?.hookEventName !== "PreToolUse") throw new Error("expected a PreToolUse output");
    assert.equal(hso.permissionDecision, "deny");
  });

  it("allows a non-push Bash command", async () => {
    const hook = buildWorkerBashGuardHook(DIRS, GUARD_DEPS);
    const out = syncOut(await hook.hooks[0]!(bashInput("git fetch origin main"), "id", { signal }));
    assert.equal(out.continue, true);
  });

  it("denies a Bash command hitting the docker control plane", async () => {
    const hook = buildWorkerBashGuardHook(DIRS, GUARD_DEPS);
    const out = syncOut(
      await hook.hooks[0]!(
        bashInput("curl -X POST http://clack-svc-launcher:2375/containers/create"),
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
    const hook = buildWorkerBashGuardHook(DIRS, GUARD_DEPS);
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

  it("resolves path tokens through the injected realpath", async () => {
    const hook = buildWorkerBashGuardHook(DIRS, GUARD_DEPS);
    const input = { ...bashInput("cat link-to-state/roles.json"), cwd: WORKTREE };
    const out = syncOut(await hook.hooks[0]!(input, "id", { signal }));
    const hso = out.hookSpecificOutput;
    if (hso?.hookEventName !== "PreToolUse") throw new Error("expected a PreToolUse output");
    assert.equal(hso.permissionDecision, "deny");
  });

  it("denies a command whose path token cannot be resolved", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    const realpath = (p: string): string => {
      if (basename(p) === "loop") {
        throw Object.assign(new Error(`ELOOP: too many symbolic links, '${p}'`), {
          code: "ELOOP",
        });
      }
      return fakeRealpath(p);
    };
    const hook = buildWorkerBashGuardHook(DIRS, { realpath, home: HOME });
    const input = { ...bashInput("cat ./loop"), cwd: WORKTREE };
    const out = syncOut(await hook.hooks[0]!(input, "id", { signal }));
    const hso = out.hookSpecificOutput;
    if (hso?.hookEventName !== "PreToolUse") throw new Error("expected a PreToolUse output");
    assert.equal(hso.permissionDecision, "deny");
    assert.match(hso.permissionDecisionReason ?? "", /references credentials/);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("ELOOP"));
  });

  it("allows ordinary Bash commands", async () => {
    const hook = buildWorkerBashGuardHook(DIRS, GUARD_DEPS);
    for (const cmd of ["git status", "pnpm test", "cat src/index.ts", "environment-check.sh"]) {
      const out = syncOut(await hook.hooks[0]!(bashInput(cmd), "id", { signal }));
      assert.equal(out.continue, true, cmd);
    }
  });

  it("passes through non-PreToolUse hook events", async () => {
    const hook = buildWorkerBashGuardHook(DIRS, GUARD_DEPS);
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

  interface MonitorToolInput {
    command?: string;
    ws?: { url: string };
    description: string;
  }

  function monitorInput(toolInput: MonitorToolInput): HookInput {
    return {
      hook_event_name: "PreToolUse",
      tool_name: "Monitor",
      tool_input: toolInput,
      tool_use_id: "x",
      session_id: "s",
      transcript_path: "/tmp/t",
      cwd: "/repo",
    } satisfies HookInput;
  }

  it("matches Bash and Monitor", () => {
    const hook = buildWorkerBashGuardHook(DIRS, GUARD_DEPS);
    assert.equal(hook.matcher, "Bash|Monitor");
  });

  it("denies Monitor commands the Bash checks deny", async () => {
    const hook = buildWorkerBashGuardHook(DIRS, GUARD_DEPS);
    for (const command of ["tail -f /app/secure/auth/.env", "printenv", "git push origin main"]) {
      const out = syncOut(
        await hook.hooks[0]!(monitorInput({ command, description: "x" }), "id", { signal }),
      );
      const hso = out.hookSpecificOutput;
      if (hso?.hookEventName !== "PreToolUse")
        throw new Error(`expected a PreToolUse output: ${command}`);
      assert.equal(hso.permissionDecision, "deny", command);
    }
  });

  it("allows an ordinary Monitor command", async () => {
    const hook = buildWorkerBashGuardHook(DIRS, GUARD_DEPS);
    const out = syncOut(
      await hook.hooks[0]!(
        monitorInput({
          command: 'npm test 2>&1 | grep --line-buffered -E "FAIL|passed"',
          description: "x",
        }),
        "id",
        { signal },
      ),
    );
    assert.equal(out.continue, true);
  });

  it("denies Monitor's WebSocket mode", async () => {
    const hook = buildWorkerBashGuardHook(DIRS, GUARD_DEPS);
    const out = syncOut(
      await hook.hooks[0]!(
        monitorInput({ ws: { url: "wss://example.test" }, description: "x" }),
        "id",
        { signal },
      ),
    );
    const hso = out.hookSpecificOutput;
    if (hso?.hookEventName !== "PreToolUse") throw new Error("expected a PreToolUse output");
    assert.equal(hso.permissionDecision, "deny");
    assert.equal(
      hso.permissionDecisionReason,
      "Monitor's WebSocket mode (ws) is not allowed here. Monitor a shell command instead.",
    );
  });

  it("ignores non-Bash tools", async () => {
    const hook = buildWorkerBashGuardHook(DIRS, GUARD_DEPS);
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

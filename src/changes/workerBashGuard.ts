/**
 * Worker-mode PreToolUse guard for the `Bash` tool.
 *
 * It denies raw `git push`, access to the docker control plane, and commands that
 * reference credentials: the credentials directory, the Claude config directory,
 * `/proc/{self,thread-self,<pid>}/…`, `/dev/fd`, any `.git/config`, and
 * environment dumps (`env`, `printenv`, `set` or `export` with no arguments, `export -p`,
 * `declare -p` / `declare -x` / `typeset -p` / `typeset -x`).
 *
 * This is a best-effort, defense-in-depth layer that matches command text. It
 * does not stop deliberate obfuscation: paths or commands built through shell
 * variables or other indirection, base64-decoded or `eval`ed commands,
 * interpreters reading files themselves (`node -e`, `python -c`, …), hardlinks or
 * symlinks to protected files, and `/proc/<pid>/root` or other paths it does not
 * recognize all get through. The isolation of the agent's environment and
 * filesystem is the real boundary.
 */
import { homedir } from "node:os";
import type {
  HookCallbackMatcher,
  HookInput,
  HookJSONOutput,
} from "@anthropic-ai/claude-agent-sdk";

const GIT_GLOBAL_FLAGS_WITH_ARG = new Set(["-C", "-c"]);

/**
 * Whether a shell command invokes `git push` as a git subcommand. Splits on
 * shell separators and, in each segment, finds `git` and its first non-flag
 * token — blocking only when that subcommand is `push`. Matches things like
 * `git push`, `git push --force-with-lease`, `git -C path push`, and
 * `cd x && git push`, while leaving `git fetch`/`pull`/`rebase`/`status` alone.
 *
 * This is a guardrail against accidental direct pushes (e.g. a raw force-push
 * fallback after a rebase), not a defense against deliberate obfuscation —
 * GitHub branch protection is the backstop for anything this misses.
 */
export function isGitPushCommand(command: string): boolean {
  const segments = command.split(/&&|\|\||[;|\n]/);
  for (const segment of segments) {
    const tokens = segment.trim().split(/\s+/).filter(Boolean);
    const gitIdx = tokens.indexOf("git");
    if (gitIdx === -1) continue;

    let i = gitIdx + 1;
    while (i < tokens.length && tokens[i].startsWith("-")) {
      i += GIT_GLOBAL_FLAGS_WITH_ARG.has(tokens[i]) ? 2 : 1;
    }
    if (tokens[i] === "push") return true;
  }
  return false;
}

const DOCKER_CONTROL_PLANE_PATTERNS = [
  /clack-docker-proxy/i,
  /:2375\b/,
  /\/var\/run\/docker\.sock/,
];

/**
 * Whether a shell command references the tester-services docker control plane (the
 * socket proxy's container name, the docker API port, or the raw socket). The proxy
 * filters endpoints, not payloads, so an agent reaching it directly could create
 * containers the core-code guards (image allowlist, name prefix) never see. Like the
 * git-push guard this blocks casual/accidental access, not deliberate obfuscation —
 * the residual risk is documented in docs/tester-services.md.
 */
export function isDockerControlPlaneCommand(command: string): boolean {
  return DOCKER_CONTROL_PLANE_PATTERNS.some((pattern) => pattern.test(command));
}

/** Directories whose contents a worker Bash command must never reference. */
export interface CredentialDirs {
  /** The credentials directory (the secure dir holding `auth/`). */
  credentialsDir: string;
  /** The Claude Code config directory (session transcripts, CLI credentials). */
  claudeConfigDir: string;
}

const PATH_END = String.raw`(?![\w.-])`;
const PATH_START = String.raw`(?<![\w.-])`;

const PROC_PATTERN = new RegExp(String.raw`/proc/(?:self|thread-self|\d+)` + PATH_END);
const DEV_FD_PATTERN = new RegExp(String.raw`/dev/fd` + PATH_END);
const GIT_CONFIG_PATTERN = /(?:^|[^\w-])\.git\/config(?![\w-])/;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The textual forms a directory can take in a command: absolute and home-relative. */
function directoryForms(dir: string, home: string): string[] {
  const trimmed = dir.replace(/\/+$/, "");
  const forms = [trimmed];
  if (home && trimmed.startsWith(`${home}/`)) {
    const rest = trimmed.slice(home.length);
    forms.push(`~${rest}`, `$HOME${rest}`, `\${HOME}${rest}`);
  }
  return forms;
}

function directoryPatterns(dirs: CredentialDirs, home: string): RegExp[] {
  const forms = [
    ...directoryForms(dirs.credentialsDir, home),
    ...directoryForms(dirs.claudeConfigDir, home),
    "~/.claude",
    "$HOME/.claude",
    "${HOME}/.claude",
  ];
  return [...new Set(forms)]
    .filter((form) => form.length > 1)
    .map((form) => new RegExp(PATH_START + escapeRegExp(form) + PATH_END));
}

const ENV_DUMP_SEGMENT_SPLIT = /&&|\|\||\$\(|[;|\n&(){}`]/;

function isEnvDumpSegment(segment: string): boolean {
  const tokens = segment.trim().split(/\s+/).filter(Boolean);
  const raw = tokens[0];
  if (raw === undefined) return false;
  const head = raw.slice(raw.lastIndexOf("/") + 1);
  const args = tokens.slice(1);
  switch (head) {
    case "env":
    case "printenv":
      return true;
    case "set":
      return args.length === 0;
    case "export":
      return args.length === 0 || args.includes("-p");
    case "declare":
    case "typeset":
      return args.some((arg) => /^-[a-zA-Z]*[px]/.test(arg));
    default:
      return false;
  }
}

/**
 * Whether a shell command dumps the process environment. Each segment of a
 * pipeline, `&&` / `||` / `;` chain, or `$(…)` / backtick substitution is checked
 * for a head of `env`, `printenv`, `set` or `export` with no arguments, `export -p`, or
 * `declare -p` / `declare -x` / `typeset -p` / `typeset -x`, including absolute paths such as `/usr/bin/env`.
 */
export function isEnvDumpCommand(command: string): boolean {
  return command.split(ENV_DUMP_SEGMENT_SPLIT).some(isEnvDumpSegment);
}

/**
 * Whether a shell command references credentials: the credentials directory or
 * the Claude config directory (absolute, `~/…`, or `$HOME/…` forms), a
 * `/proc/{self,thread-self,<pid>}` path, `/dev/fd`, or any `.git/config`.
 */
export function isCredentialPathCommand(
  command: string,
  dirs: CredentialDirs,
  home: string = homedir(),
): boolean {
  if (PROC_PATTERN.test(command)) return true;
  if (DEV_FD_PATTERN.test(command)) return true;
  if (GIT_CONFIG_PATTERN.test(command)) return true;
  return directoryPatterns(dirs, home).some((pattern) => pattern.test(command));
}

function extractCommand(toolInput: unknown): string {
  if (toolInput && typeof toolInput === "object" && "command" in toolInput) {
    const command = (toolInput as { command: unknown }).command;
    return typeof command === "string" ? command : "";
  }
  return "";
}

const workerBashGuards = new WeakSet<HookCallbackMatcher>();

/**
 * PreToolUse hook matcher that denies any `Bash` command invoking `git push`
 * (steering the worker to the `git_push` tool, which enforces protected-branch
 * and force-with-lease rules), reaching the docker control plane, referencing
 * credentials, or dumping the environment. Registered on every worker SDK
 * invocation.
 */
export function buildWorkerBashGuardHook(dirs: CredentialDirs): HookCallbackMatcher {
  const matcher: HookCallbackMatcher = {
    matcher: "Bash",
    hooks: [
      async (input: HookInput): Promise<HookJSONOutput> => {
        if (input.hook_event_name !== "PreToolUse") return { continue: true };
        if (input.tool_name !== "Bash") return { continue: true };
        const command = extractCommand(input.tool_input);
        if (isGitPushCommand(command)) {
          return {
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "deny",
              permissionDecisionReason:
                "Raw `git push` is disabled in worker mode. Use the git_push tool — it enforces the protected-branch refusal and force-with-lease rules. Pass force=true to git_push for a post-rebase force push.",
            },
          };
        }
        if (isDockerControlPlaneCommand(command)) {
          return {
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "deny",
              permissionDecisionReason:
                "Direct access to the docker control plane (socket proxy, docker API port, or docker socket) is not allowed. Tester services are provisioned for you before the run — see the TEST SERVICES section; you never need to talk to docker.",
            },
          };
        }
        if (isCredentialPathCommand(command, dirs) || isEnvDumpCommand(command)) {
          return {
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "deny",
              permissionDecisionReason:
                "This command reads credentials or the process environment (credentials or Claude config directory, /proc/<pid>, /dev/fd, .git/config, or an environment dump), which is not allowed in worker mode. Work only with the repository's source files.",
            },
          };
        }
        return { continue: true };
      },
    ],
  };
  workerBashGuards.add(matcher);
  return matcher;
}

/** Whether a PreToolUse matcher was built by `buildWorkerBashGuardHook`. */
export function isWorkerBashGuard(matcher: HookCallbackMatcher): boolean {
  return workerBashGuards.has(matcher);
}

/**
 * Worker-mode PreToolUse guard for the `Bash` and `Monitor` tools.
 *
 * It judges a `Monitor` command exactly as a `Bash` command and denies Monitor's
 * WebSocket mode (`ws`). It denies raw `git push`, access to the docker control
 * plane, environment dumps, and commands that reference the credentials directory,
 * the Claude config directory, Clack's data directory outside the run's allowed
 * paths, `/proc/<pid>` paths, `/dev/fd`, or any `.git/config`. It matches command
 * text and resolves path tokens against the command's cwd, through symlinks.
 *
 * It is defense in depth. It does not withstand deliberate obfuscation,
 * interpreters building paths at runtime (`node -e`, `python -c`), paths held in
 * variables or run through `eval`, or hardlinks. The boundaries are the agent file
 * hook, the stripped Bash environment and the scoped git credentials.
 */
import { homedir } from "node:os";
import { relative, resolve } from "node:path";
import type {
  HookCallbackMatcher,
  HookInput,
  HookJSONOutput,
} from "@anthropic-ai/claude-agent-sdk";
import {
  canonicalizeSync,
  defaultSyncContainmentDeps,
  isWithinOrEqual,
  samePath,
} from "../pathContainment.js";
import { COMMAND_TOOL_MATCHER, isCommandTool } from "../agentSandbox/commandTools.js";
import { errorMessage } from "../errors.js";
import { logger } from "../logger.js";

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
  /clack-svc-launcher/i,
  /:2375\b/,
  /\/var\/run\/docker\.sock/,
];

/**
 * Whether a shell command references the tester-services docker control plane (the
 * service launcher's container name `clack-svc-launcher`, the docker API port, or the
 * raw socket). Only core code talks to the launcher; an agent never needs to. Like the
 * git-push guard this blocks casual/accidental access, not deliberate obfuscation —
 * the residual risk is documented in docs/tester-services.md.
 */
export function isDockerControlPlaneCommand(command: string): boolean {
  return DOCKER_CONTROL_PLANE_PATTERNS.some((pattern) => pattern.test(command));
}

export interface BashGuardPaths {
  credentialsDir: string;
  claudeConfigDir: string;
  /** Clack's data directory; a path inside it is denied unless it is inside an allowed path. */
  dataDir: string;
  /** Paths inside `dataDir` the run may reference (its worktree, repositories/, default_configuration/, its own downloads folder). */
  allowedDataPaths: string[];
}

const PATH_END = String.raw`(?![\w.-])`;
const PATH_START = String.raw`(?<![\w.-])`;

const PROC_PATTERN = new RegExp(String.raw`/proc/(?:self|thread-self|\d+)` + PATH_END);
const PROC_GENERIC_PATTERN = new RegExp(
  String.raw`/proc/[^/\s]+/(?:environ|cmdline|root|cwd|fd|mem)` + PATH_END,
);
const DEV_FD_PATTERN = new RegExp(String.raw`/dev/fd` + PATH_END);
const GIT_CONFIG_PATTERN = /(?:^|[^\w-])\.git\/config(?![\w-])/;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The textual forms a directory can take in a command: absolute and home-relative. */
function directoryForms(dir: string, home: string): string[] {
  const trimmed = dir.replace(/[/\\]+$/, "");
  const forms = [trimmed];
  const forward = trimmed.replace(/\\/g, "/");
  forms.push(forward);
  const drive = /^([A-Za-z]):\//.exec(forward);
  if (drive) forms.push(`/${drive[1].toLowerCase()}${forward.slice(2)}`);
  if (home && isWithinOrEqual(trimmed, home) && !samePath(trimmed, home)) {
    const rest = `/${relative(home, trimmed).replace(/\\/g, "/")}`;
    forms.push(`~${rest}`, `$HOME${rest}`, `\${HOME}${rest}`);
  }
  return forms;
}

function directoryPatterns(
  paths: BashGuardPaths,
  home: string,
  platform: NodeJS.Platform,
): RegExp[] {
  const flags = platform === "win32" ? "i" : "";
  const forms = [
    ...directoryForms(paths.credentialsDir, home),
    ...directoryForms(paths.claudeConfigDir, home),
    "~/.claude",
    "$HOME/.claude",
    "${HOME}/.claude",
  ];
  return [...new Set(forms)]
    .filter((form) => form.length > 1)
    .map(
      (form) =>
        new RegExp(
          PATH_START + escapeRegExp(form).replace(/\\\\|\//g, "[\\\\/]") + PATH_END,
          flags,
        ),
    );
}

const ENV_DUMP_SEGMENT_SPLIT = /&&|\|\||\$\(|[;|\n&(){}`]/;
const QUOTES_AND_BACKSLASHES = /['"\\]/g;
const WRAPPER_HEADS = new Set(["command", "builtin", "exec", "nohup", "xargs", "sudo"]);

function normalizedBase(token: string): string {
  return token
    .slice(token.lastIndexOf("/") + 1)
    .toLowerCase()
    .replace(/\.exe$/, "");
}

function isEnvBase(base: string): boolean {
  return base === "env" || base === "printenv";
}

interface TokenForms {
  /** Quotes and backslashes removed, as a POSIX shell reads the token. */
  stripped: string;
  /** Quotes removed and backslashes read as `/`, as a Windows path. */
  slashed: string;
}

function tokenForms(raw: string): TokenForms {
  return {
    stripped: raw.replace(QUOTES_AND_BACKSLASHES, ""),
    slashed: raw.replace(/['"]/g, "").replace(/\\+/g, "/"),
  };
}

function isEnvToken(token: TokenForms): boolean {
  return isEnvBase(normalizedBase(token.stripped)) || isEnvBase(normalizedBase(token.slashed));
}

function isEnvDumpSegment(segment: string): boolean {
  const variants = segment
    .trim()
    .split(/\s+/)
    .map(tokenForms)
    .filter((token) => token.stripped);
  const tokens = variants.map((token) => token.stripped);
  let i = 0;
  let skippedWrapper = false;
  while (i < tokens.length && WRAPPER_HEADS.has(tokens[i])) {
    skippedWrapper = true;
    i++;
    while (i < tokens.length && tokens[i].startsWith("-")) i++;
  }
  if (skippedWrapper && variants.slice(i).some(isEnvToken)) {
    return true;
  }
  const raw = variants[i];
  if (raw === undefined) return false;
  if (isEnvToken(raw)) return true;
  const head = normalizedBase(raw.stripped);
  const args = tokens.slice(i + 1);
  switch (head) {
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
 * pipeline, `&&` / `||` / `;` chain, or `$(…)` / backtick substitution is checked,
 * with quotes and backslashes removed and leading wrappers (`command`, `builtin`,
 * `exec`, `nohup`, `xargs`, `sudo`, each with its flags) skipped, for a head of
 * `env`, `printenv`, `set` or `export` with no arguments, `export -p`, or
 * `declare -p` / `declare -x` / `typeset -p` / `typeset -x`, including absolute paths such as `/usr/bin/env`.
 * After a wrapper, an `env` or `printenv` token anywhere in the segment counts, so a
 * wrapper flag's argument (`sudo -u root env`, `xargs -n1 env`) cannot hide it.
 * `env` and `printenv` match case-insensitively, with an optional `.exe` suffix and
 * behind a Windows path such as `C:\Windows\env.exe`.
 */
export function isEnvDumpCommand(command: string): boolean {
  return command.split(ENV_DUMP_SEGMENT_SPLIT).some(isEnvDumpSegment);
}

/**
 * Whether a shell command references credentials: the credentials directory or
 * the Claude config directory (absolute, `~/…`, or `$HOME/…` forms), a
 * `/proc/{self,thread-self,<pid>}` path, a `/proc/<anything>/{environ,cmdline,root,cwd,fd,mem}`
 * path, `/dev/fd`, or any `.git/config`. Directory forms match with either slash, as
 * forward-slash and MSYS `/x/…` drive paths, and case-insensitively on Windows.
 */
export function isCredentialPathCommand(
  command: string,
  paths: BashGuardPaths,
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (PROC_PATTERN.test(command)) return true;
  if (PROC_GENERIC_PATTERN.test(command)) return true;
  if (DEV_FD_PATTERN.test(command)) return true;
  if (GIT_CONFIG_PATTERN.test(command)) return true;
  return directoryPatterns(paths, home, platform).some((pattern) => pattern.test(command));
}

const PATH_TOKEN_SPLIT = /[\s;&|()<>`=]+/;
const HOME_PREFIX = /^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/;

export interface DeniedPathTokenDeps {
  realpath?: (p: string) => string;
  home?: string;
  platform?: NodeJS.Platform;
}

const MSYS_DRIVE = /^\/(?:cygdrive\/)?([A-Za-z])(?:\/|$)/;

/**
 * The first path token of a shell command that resolves, against `cwd` and through
 * symlinks, into the credentials directory, the Claude config directory, or Clack's data
 * directory outside the run's allowed paths; null when there is none. A token is a path
 * when it contains `/`, is `..`, or starts with `~`; a leading `~`, `$HOME` or `${HOME}`
 * is expanded, and tokens still holding `$` and URLs are skipped. Each token is also
 * read with backslashes as `/`, a leading drive letter (`E:`) marks a path, and on
 * Windows an MSYS `/e/…` or `/cygdrive/e/…` path is read as `E:/…`.
 */
export function deniedPathToken(
  command: string,
  cwd: string,
  paths: BashGuardPaths,
  deps: DeniedPathTokenDeps = {},
): string | null {
  const realpathSync = deps.realpath ?? defaultSyncContainmentDeps.realpathSync;
  const home = deps.home ?? homedir();
  const platform = deps.platform ?? process.platform;
  const canonical = (p: string): string => canonicalizeSync(p, { realpathSync });
  const forms = (p: string): string[] => [resolve(p), canonical(p)];
  const credentialRoots = [paths.credentialsDir, paths.claudeConfigDir].flatMap(forms);
  const dataRoots = forms(paths.dataDir);
  const allowedRoots = paths.allowedDataPaths.flatMap(forms);

  const offending = (p: string): boolean => {
    if (credentialRoots.some((root) => isWithinOrEqual(p, root))) return true;
    if (!dataRoots.some((root) => isWithinOrEqual(p, root))) return false;
    return !allowedRoots.some((root) => isWithinOrEqual(p, root));
  };

  const tokenOffends = (token: string): boolean => {
    if (!token) return false;
    const isPath =
      token.includes("/") || token === ".." || token.startsWith("~") || /^[A-Za-z]:/.test(token);
    if (!isPath) return false;
    let expanded = token.replace(HOME_PREFIX, () => home);
    if (expanded.includes("$") || expanded.includes("://")) return false;
    if (platform === "win32") {
      expanded = expanded.replace(
        MSYS_DRIVE,
        (_match, drive: string) => `${drive.toUpperCase()}:/`,
      );
    }
    const lexical = resolve(cwd, expanded);
    return offending(lexical) || offending(canonical(lexical));
  };

  for (const raw of command.split(PATH_TOKEN_SPLIT)) {
    const { stripped, slashed } = tokenForms(raw);
    if (tokenOffends(stripped)) return stripped;
    if (tokenOffends(slashed)) return slashed;
  }
  return null;
}

function extractCommand(toolInput: unknown): string {
  if (toolInput && typeof toolInput === "object" && "command" in toolInput) {
    const command = (toolInput as { command: unknown }).command;
    return typeof command === "string" ? command : "";
  }
  return "";
}

const CREDENTIAL_PATH_DENY_REASON =
  "This command references credentials, Clack's runtime data outside this run's allowed folders, or the process environment (credentials or Claude config directory, data paths such as sessions/state/config, /proc/<pid>, /dev/fd, .git/config, or an environment dump), which is not allowed. Work only with the repository's source files and this run's own folders.";

const MONITOR_WS_DENY_REASON =
  "Monitor's WebSocket mode (ws) is not allowed here. Monitor a shell command instead.";

function usesMonitorWebSocket(toolInput: unknown): boolean {
  if (!toolInput || typeof toolInput !== "object" || !("ws" in toolInput)) return false;
  return toolInput.ws !== undefined && toolInput.ws !== null;
}

const workerBashGuards = new WeakSet<HookCallbackMatcher>();

/**
 * PreToolUse hook matcher that denies any `Bash` or `Monitor` command invoking
 * `git push` (steering the worker to the `git_push` tool, which enforces
 * protected-branch and force-with-lease rules), reaching the docker control plane,
 * referencing credentials or Clack's runtime data outside the run's allowed folders,
 * or dumping the environment. It also denies Monitor's WebSocket mode (`ws`).
 * Registered on every worker SDK invocation.
 */
export function buildWorkerBashGuardHook(
  paths: BashGuardPaths,
  deps: DeniedPathTokenDeps = {},
): HookCallbackMatcher {
  const matcher: HookCallbackMatcher = {
    matcher: COMMAND_TOOL_MATCHER,
    hooks: [
      async (input: HookInput): Promise<HookJSONOutput> => {
        if (input.hook_event_name !== "PreToolUse") return { continue: true };
        if (!isCommandTool(input.tool_name)) return { continue: true };
        if (input.tool_name === "Monitor" && usesMonitorWebSocket(input.tool_input)) {
          return {
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "deny",
              permissionDecisionReason: MONITOR_WS_DENY_REASON,
            },
          };
        }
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
                "Direct access to the docker control plane (service launcher, docker API port, or docker socket) is not allowed. Tester services are provisioned for you before the run — see the TEST SERVICES section; you never need to talk to docker.",
            },
          };
        }
        let denied: boolean;
        try {
          denied =
            isCredentialPathCommand(command, paths) ||
            isEnvDumpCommand(command) ||
            deniedPathToken(command, input.cwd, paths, deps) !== null;
        } catch (error) {
          logger.warn(
            `Worker bash guard denied a command it could not check: ${errorMessage(error)}`,
          );
          denied = true;
        }
        if (denied) {
          return {
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "deny",
              permissionDecisionReason: CREDENTIAL_PATH_DENY_REASON,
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

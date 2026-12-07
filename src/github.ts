import { Octokit } from "@octokit/rest";
import { createAppAuth } from "@octokit/auth-app";
import { readFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { logger } from "./logger.js";
import { getAuthDirSync, githubCredentialsZod } from "./secureDir.js";
import { registerSecret } from "./secretRedaction.js";

export interface GitHubAppCredentials {
  appId: string;
  installationId: string;
  privateKeyPath: string;
}

export interface InstallationTokenResult {
  token: string;
  permissions: Record<string, string>;
  expiresAt: Date;
}

interface CachedToken {
  token: string;
  permissions: Record<string, string>;
  expiresAt: Date;
}

/**
 * GitHub App permissions a change (worker, tester, PR monitor) needs, from the calls it makes:
 * contents:write — git fetch/push, pulls.merge, git.deleteRef (merge_pr, close_pr, git_push);
 * pull_requests:write — pulls.list/get/create/update/requestReviewers, PR feedback reads, PR
 *   comments, the addPullRequestReviewThreadReply and resolveReviewThread mutations (ensure_pr,
 *   close_pr, read_pr_feedback, reply_to_review_thread, comment_on_pr, monitor);
 * checks:read — checks.listForRef, checks.get, checks.listAnnotations (await_ci, read_check_run);
 * workflows:write — a push that changes `.github/workflows/*`;
 * metadata:read — every call.
 */
export const WORKER_PERMISSIONS = {
  contents: "write",
  pull_requests: "write",
  checks: "read",
  workflows: "write",
  metadata: "read",
} as const;

const PERMISSION_RANK: Record<string, number> = { read: 0, write: 1, admin: 2 };

/**
 * For each requested permission the installation was granted, the lower of the two levels.
 * Keys the installation lacks are dropped: requesting them makes GitHub refuse the token.
 */
export function scopePermissions(
  requested: Readonly<Record<string, string>>,
  granted: Readonly<Record<string, string>>,
): Record<string, string> {
  const scoped: Record<string, string> = {};
  for (const [key, level] of Object.entries(requested)) {
    const grantedLevel = granted[key];
    if (grantedLevel === undefined) continue;
    const requestedRank = PERMISSION_RANK[level] ?? 0;
    const grantedRank = PERMISSION_RANK[grantedLevel] ?? 0;
    scoped[key] = requestedRank <= grantedRank ? level : grantedLevel;
  }
  return scoped;
}

const TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000;

let credentials: GitHubAppCredentials | null = null;
let cachedToken: CachedToken | null = null;
const scopedTokens = new Map<string, CachedToken>();
const scopedTokenRequests = new Map<string, Promise<CachedToken>>();
let octokitInstance: Octokit | null = null;

/**
 * Whether GitHub App credentials are present on disk. When absent, GitHub
 * features are simply unavailable rather than a fatal startup error — this lets
 * GitHub-less deployments (e.g. a Slack-only trivia bot) boot normally.
 */
export function gitHubCredentialsExist(): boolean {
  return existsSync(join(getAuthDirSync(), "github.json"));
}

export function loadGitHubCredentials(): GitHubAppCredentials {
  const authDir = getAuthDirSync();
  const authPath = join(authDir, "github.json");

  if (!existsSync(authPath)) {
    throw new Error(
      `GitHub App auth file not found at ${authPath}.\n` +
        `Create a GitHub App and save credentials to github.json in the credentials directory (\`<CLACK_SECURE_DIR>/auth\`, here ${authDir}).\n` +
        `See examples/auth/github.example.json for the expected format.`,
    );
  }

  const content = readFileSync(authPath, "utf-8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error(`GitHub App auth file is not valid JSON: ${authPath}`);
  }

  if (!parsed || typeof parsed !== "object") {
    throw new Error("GitHub App auth file must be an object");
  }

  const auth = parsed as Record<string, unknown>;

  if (typeof auth.appId !== "string" || auth.appId.length === 0) {
    throw new Error("GitHub App auth 'appId' is required (numeric string)");
  }
  if (typeof auth.installationId !== "string" || auth.installationId.length === 0) {
    throw new Error("GitHub App auth 'installationId' is required (numeric string)");
  }

  const fields = githubCredentialsZod.safeParse(parsed);
  const configuredKeyPath = fields.success ? fields.data.privateKeyPath : undefined;
  const privateKeyPath = configuredKeyPath || join(authDir, "github-app.pem");
  const resolvedKeyPath = resolve(process.cwd(), privateKeyPath);

  if (!existsSync(resolvedKeyPath)) {
    throw new Error(
      `GitHub App private key not found at ${resolvedKeyPath}.\n` +
        `Download the private key from your GitHub App settings page.`,
    );
  }

  credentials = {
    appId: auth.appId as string,
    installationId: auth.installationId as string,
    privateKeyPath: resolvedKeyPath,
  };

  return credentials;
}

function getCredentials(): GitHubAppCredentials {
  if (!credentials) {
    throw new Error("GitHub credentials not loaded. Call loadGitHubCredentials() first.");
  }
  return credentials;
}

function getPrivateKey(): string {
  const creds = getCredentials();
  return readFileSync(creds.privateKeyPath, "utf-8");
}

function createInstallationAuth(): ReturnType<typeof createAppAuth> {
  const creds = getCredentials();
  const privateKey = getPrivateKey();
  return createAppAuth({
    appId: creds.appId,
    privateKey,
    installationId: Number(creds.installationId),
  });
}

function isFresh(token: CachedToken): boolean {
  return token.expiresAt.getTime() - Date.now() > TOKEN_REFRESH_BUFFER_MS;
}

export async function getInstallationToken(): Promise<InstallationTokenResult> {
  // Return cached token if still valid (with 5-minute buffer)
  if (cachedToken) {
    if (isFresh(cachedToken)) {
      return cachedToken;
    }
    logger.debug("GitHub App installation token approaching expiry, refreshing...");
  }

  const auth = createInstallationAuth();

  const result = await auth({ type: "installation" });
  const permissions =
    ((result as Record<string, unknown>).permissions as Record<string, string>) ?? {};

  cachedToken = {
    token: result.token,
    permissions,
    expiresAt: new Date(result.expiresAt!),
  };
  registerSecret(result.token);

  logger.debug("Generated new GitHub App installation token");
  return cachedToken;
}

/**
 * An installation token limited to one repository and to `WORKER_PERMISSIONS`
 * (lowered to what the installation was granted), cached per `owner/repo`.
 */
export async function getRepoScopedToken(repoUrl: string): Promise<InstallationTokenResult> {
  const { owner, repo } = parseRepoUrl(repoUrl);
  const key = `${owner}/${repo}`;
  const cached = scopedTokens.get(key);
  if (cached && isFresh(cached)) {
    return cached;
  }

  const pending = scopedTokenRequests.get(key);
  if (pending) {
    return pending;
  }

  const request = (async (): Promise<CachedToken> => {
    const granted = (await getInstallationToken()).permissions;
    const auth = createInstallationAuth();
    const result = await auth({
      type: "installation",
      repositoryNames: [repo],
      permissions: scopePermissions(WORKER_PERMISSIONS, granted),
    });

    const entry: CachedToken = {
      token: result.token,
      permissions: result.permissions ?? {},
      expiresAt: new Date(result.expiresAt),
    };
    scopedTokens.set(key, entry);
    registerSecret(result.token);

    logger.debug(`Generated a GitHub token scoped to ${key}`);
    return entry;
  })();
  scopedTokenRequests.set(key, request);
  try {
    return await request;
  } finally {
    scopedTokenRequests.delete(key);
  }
}

export function clearGitHubTokenCache(): void {
  cachedToken = null;
  scopedTokens.clear();
  scopedTokenRequests.clear();
}

export async function getOctokit(scope?: { repoUrl: string }): Promise<Octokit> {
  const { token } = scope ? await getRepoScopedToken(scope.repoUrl) : await getInstallationToken();

  // Recreate Octokit with fresh token each time to avoid stale auth
  octokitInstance = new Octokit({ auth: token });
  return octokitInstance;
}

export const BRANCH_PRS_PAGE_SIZE = 100;

/** The branch's PRs (head `owner:branch`) in the given state: the first BRANCH_PRS_PAGE_SIZE, newest first. */
export async function listBranchPrs(
  octokit: Octokit,
  owner: string,
  repo: string,
  branch: string,
  state: "open" | "all",
) {
  const { data } = await octokit.pulls.list({
    owner,
    repo,
    head: `${owner}:${branch}`,
    state,
    per_page: BRANCH_PRS_PAGE_SIZE,
    sort: "created",
    direction: "desc",
  });
  return data;
}

/**
 * Parse a repository URL into owner/repo.
 * Accepts: "owner/repo", "https://github.com/owner/repo.git", "https://github.com/owner/repo"
 */
export function parseRepoUrl(url: string): { owner: string; repo: string } {
  // Shorthand: owner/repo
  const shorthandMatch = url.match(/^([^/]+)\/([^/]+)$/);
  if (shorthandMatch) {
    return { owner: shorthandMatch[1], repo: shorthandMatch[2] };
  }

  // HTTPS URL
  const httpsMatch = url.match(/github\.com\/([^/]+)\/([^/.]+)/);
  if (httpsMatch) {
    return { owner: httpsMatch[1], repo: httpsMatch[2] };
  }

  throw new Error(
    `Cannot parse repository URL: ${url}\n` +
      `Use "owner/repo" shorthand or "https://github.com/owner/repo.git" format.`,
  );
}

/**
 * The repository's HTTPS clone URL, with no credential in it.
 */
export function getTokenFreeCloneUrl(repoUrl: string): string {
  const { owner, repo } = parseRepoUrl(repoUrl);
  return `https://github.com/${owner}/${repo}.git`;
}

/**
 * Environment variables that authenticate one git command against github.com
 * with a fresh installation token (with `scoped: true`, a token scoped to this
 * repository). The token travels as an `http.extraheader` set through
 * `GIT_CONFIG_*`, so it is never part of a remote URL or git's argv.
 */
export async function getGitAuthEnv(
  repoUrl: string,
  opts: { scoped?: boolean } = {},
): Promise<Record<string, string>> {
  const { token } = opts.scoped ? await getRepoScopedToken(repoUrl) : await getInstallationToken();
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
  registerSecret(basic);
  return {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
    GIT_TERMINAL_PROMPT: "0",
  };
}

/**
 * Validate GitHub App credentials on startup by generating a test token
 * and fetching the installation info.
 */
export async function validateGitHubApp(): Promise<void> {
  const creds = getCredentials();
  const privateKey = getPrivateKey();

  // Use app-level JWT auth (not installation token) for the /app/installations endpoint
  const appOctokit = new Octokit({
    authStrategy: createAppAuth,
    auth: {
      appId: creds.appId,
      privateKey,
    },
  });

  const { data: installation } = await appOctokit.apps.getInstallation({
    installation_id: Number(creds.installationId),
  });

  const accountName =
    installation.account && "login" in installation.account
      ? installation.account.login
      : "unknown";

  logger.info(
    `GitHub App authenticated — installation on "${accountName}" (ID: ${creds.installationId})`,
  );
}

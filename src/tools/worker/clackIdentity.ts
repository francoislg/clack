import type { Octokit } from "@octokit/rest";

/** Clack's own GitHub login, as GitHub reports the authenticated viewer. */
export async function fetchClackLogin(octokit: Octokit): Promise<string> {
  const result = await octokit.graphql<{ viewer: { login: string } }>("{ viewer { login } }");
  return result.viewer.login;
}

/**
 * Whether `login` is Clack's identity. GitHub reports a GitHub App viewer as `name[bot]`
 * while that app's authored nodes carry the login `name` (REST payloads may carry `name[bot]`).
 */
export function isClackLogin(login: string | undefined, viewerLogin: string): boolean {
  if (!login) return false;
  return login === viewerLogin || login === viewerLogin.replace(/\[bot\]$/, "");
}

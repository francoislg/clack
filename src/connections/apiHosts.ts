/** The target-host allowlist shared by every request made with a connection's access token. */

/**
 * Whether `url` is https on the default port and on a host listed in `apiHosts` (exact
 * hostname, case-insensitive). A URL naming any explicit non-default port is refused.
 */
export function isApiHostUrl(url: string, apiHosts: readonly string[]): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  if (parsed.port !== "") return false;
  const host = parsed.hostname.toLowerCase();
  return apiHosts.some((allowed) => allowed.toLowerCase() === host);
}

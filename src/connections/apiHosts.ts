/** The target-host allowlist shared by every request made with a connection's access token. */

/**
 * Whether `url` is https on a host listed in `apiHosts` (exact hostname, case-insensitive). The
 * port is not part of the match.
 */
export function isApiHostUrl(url: string, apiHosts: readonly string[]): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  return apiHosts.some((allowed) => allowed.toLowerCase() === host);
}

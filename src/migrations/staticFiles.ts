/**
 * The entry of a static migration's `files` whose key ends with `suffix` (written with `/`).
 * Files are matched by suffix, not exact key: the test runner rewrites the keys to sandboxed
 * absolute paths, which use `\` on Windows, while production passes the relative constants.
 */
export function entryFor(
  files: Record<string, string | null>,
  suffix: string,
): { key: string; raw: string | null } | undefined {
  for (const [key, raw] of Object.entries(files)) {
    if (key.replaceAll("\\", "/").endsWith(suffix)) return { key, raw };
  }
  return undefined;
}

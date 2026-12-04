/**
 * Every tracked path must check out on Windows, macOS and Linux. Windows is the strictest: it
 * rejects some characters and device names, strips a trailing dot or space, and (like macOS by
 * default) treats two names differing only by case as the same file.
 */

const FORBIDDEN_CHARACTERS = /[<>:"|?*\\]/;
const FIRST_PRINTABLE_CODE = 0x20;
const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** Why `segment`, one name in a path, can't exist on some platform, or null when it can. */
function segmentProblem(segment: string): string | null {
  const forbidden =
    FORBIDDEN_CHARACTERS.exec(segment)?.[0] ??
    [...segment].find((character) => character.charCodeAt(0) < FIRST_PRINTABLE_CODE);
  if (forbidden) return `contains ${JSON.stringify(forbidden)}, which Windows forbids`;
  if (RESERVED_NAMES.test(segment)) return `"${segment}" is a reserved device name on Windows`;
  if (/[. ]$/.test(segment)) return `"${segment}" ends with a dot or space, which Windows strips`;
  return null;
}

/** `a/b/c` → `a`, `a/b`, `a/b/c`: the path and each folder it sits in. */
function pathAndFolders(segments: readonly string[]): string[] {
  return segments.map((_, i) => segments.slice(0, i + 1).join("/"));
}

/** One message per path that can't be checked out on every platform. */
export function findNonPortablePaths(paths: readonly string[]): string[] {
  const problems: string[] = [];
  const spellingByFolded = new Map<string, string>();

  for (const path of paths) {
    const segments = path.split("/");
    const invalid = segments.map(segmentProblem).find((problem) => problem !== null);
    if (invalid) problems.push(`${path}: ${invalid}`);

    for (const prefix of pathAndFolders(segments)) {
      const folded = prefix.toLowerCase();
      const earlier = spellingByFolded.get(folded);
      if (earlier === undefined) {
        spellingByFolded.set(folded, prefix);
      } else if (earlier !== prefix) {
        problems.push(`${path}: ${prefix} differs from ${earlier} only by case`);
        break;
      }
    }
  }

  return problems;
}

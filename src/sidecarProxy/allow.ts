function globToRegExp(glob: string): RegExp {
  const pattern = glob
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${pattern}$`);
}

/** True when a rule (`"<METHOD|*> <path glob>"`) matches the method and the whole path. */
export function matchesAllow(rules: readonly string[], method: string, path: string): boolean {
  return rules.some((rule) => {
    const space = rule.indexOf(" ");
    if (space === -1) return false;
    const ruleMethod = rule.slice(0, space);
    const glob = rule.slice(space + 1);
    if (ruleMethod !== "*" && ruleMethod !== method) return false;
    return globToRegExp(glob).test(path);
  });
}

/** Quotes a value for a POSIX shell as one single-quoted word. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Quotes each value and joins them with spaces. */
export function shellWords(values: readonly string[]): string {
  return values.map(shellQuote).join(" ");
}

/**
 * Runs `script` as root on the VM. The data disk's mount point is owned by the container user
 * with mode 0750, so the SSH user can't enter it.
 */
export function rootShell(script: string): string {
  return `sudo sh -c ${shellQuote(script)}`;
}

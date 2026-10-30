import { expect } from "vitest";

const ROOT_PREFIX = "sudo sh -c ";

/** The script a `rootShell` command runs, unquoted. */
export function rootScript(command: string): string {
  expect(command.startsWith(`${ROOT_PREFIX}'`)).toBe(true);
  return command.slice(ROOT_PREFIX.length + 1, -1).replaceAll("'\\''", "'");
}

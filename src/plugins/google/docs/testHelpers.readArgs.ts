/** The tool's arguments, with every optional one left out unless given. */
export function readArgs(args: { file: string; tab?: string; section?: string; offset?: number }) {
  return { tab: undefined, section: undefined, offset: undefined, ...args };
}

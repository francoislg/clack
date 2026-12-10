export interface FenceMarker {
  indent: number;
  char: "`" | "~";
  length: number;
}

const OPENER = /^( *)(`{3,}|~{3,})/;
const CLOSER = /^( *)(`{3,}|~{3,})\s*$/;

function toMarker(match: RegExpExecArray | null): FenceMarker | null {
  if (!match) {
    return null;
  }
  return {
    indent: match[1].length,
    char: match[2][0] === "~" ? "~" : "`",
    length: match[2].length,
  };
}

/** A fence opener: optional spaces, then 3+ backticks or tildes (an info string may follow). */
export function fenceOpener(line: string): FenceMarker | null {
  return toMarker(OPENER.exec(line));
}

/** A fence closer: optional spaces, 3+ backticks or tildes, then only whitespace. */
export function fenceCloser(line: string): FenceMarker | null {
  return toMarker(CLOSER.exec(line));
}

/** Whether `closer` closes the fence `open`: same char, at least as long. */
export function closesFence(open: FenceMarker, closer: FenceMarker): boolean {
  return open.char === closer.char && closer.length >= open.length;
}

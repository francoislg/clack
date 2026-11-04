import picomatch from "picomatch";
import type { CommandOutcome } from "./runCommand.js";
import { type BaselineState, DATA_MODES, type DataMode } from "./types.js";

export function maxMode(a: DataMode, b: DataMode): DataMode {
  return DATA_MODES.indexOf(a) >= DATA_MODES.indexOf(b) ? a : b;
}

export interface ResolveModeInput {
  isolatedOverride: boolean;
  state: BaselineState | undefined;
  /** `null` when the changed files could not be listed. */
  changedFiles: string[] | null;
  isolatedPaths: string[];
  clonePaths: string[];
}

export interface ModeResolution {
  mode: DataMode;
  reasons: string[];
}

function firstMatch(files: string[], globs: string[]): string | undefined {
  if (globs.length === 0) return undefined;
  const isMatch = picomatch(globs, { dot: true });
  return files.find((file) => isMatch(file));
}

export function resolveDataMode(input: ResolveModeInput): ModeResolution {
  let mode: DataMode = "shared";
  const reasons: string[] = [];
  const raise = (to: DataMode, reason: string): void => {
    mode = maxMode(mode, to);
    reasons.push(reason);
  };

  if (input.isolatedOverride) raise("isolated", "requester asked for an isolated run");
  if (input.state === undefined) {
    raise("isolated", "baseline was never built");
  } else if (input.state.status !== "ready") {
    raise("isolated", `baseline is ${input.state.status}`);
  }
  if (input.changedFiles === null) {
    raise("isolated", "changed files could not be listed");
    return { mode, reasons };
  }
  const isolatedFile = firstMatch(input.changedFiles, input.isolatedPaths);
  if (isolatedFile !== undefined) raise("isolated", `${isolatedFile} matches isolatedPaths`);
  const cloneFile = firstMatch(input.changedFiles, input.clonePaths);
  if (cloneFile !== undefined) raise("clone", `${cloneFile} matches clonePaths`);

  return { mode, reasons };
}

export function modeAfterCheck(outcome: CommandOutcome): DataMode {
  switch (outcome) {
    case "ok":
      return "shared";
    case "failed":
      return "clone";
    case "invalid":
      return "isolated";
  }
}

export function effectiveMode(mode: DataMode, hasCloneCommand: boolean): DataMode {
  return mode === "clone" && !hasCloneCommand ? "isolated" : mode;
}

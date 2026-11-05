/**
 * Shared types for a repo's tester data baseline: the data mode a run resolves to, the
 * per-repo baseline state, and the data step's outcome handed to the tester prompt.
 */

/** Ordered from cheapest to most isolated; a run takes the highest mode any rule yields. */
export const DATA_MODES = ["shared", "clone", "isolated"] as const;

export type DataMode = (typeof DATA_MODES)[number];

export type BaselineState =
  | { status: "building" }
  | { status: "ready"; sha: string; builtAt: Date; configFingerprint: string }
  | { status: "failed"; error: string };

/** Where the shared services the baseline uses are reachable, with their admin secrets. */
export interface BaselineTargets {
  mysql: { host: string; port: number; rootPassword: string };
  typesense?: { host: string; port: number; apiKey: string };
  redis?: { host: string; port: number };
}

/** What the data step produced: the final mode and the exact app environment to export. */
export interface TesterDataSetup {
  mode: DataMode;
  env: Record<string, string>;
}

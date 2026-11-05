import { describe, expect, it } from "vitest";
import type { CommandOutcome } from "./runCommand.js";
import {
  effectiveMode,
  maxMode,
  modeAfterCheck,
  type ResolveModeInput,
  resolveDataMode,
} from "./resolveMode.js";
import type { DataMode } from "./types.js";

const READY = {
  status: "ready",
  sha: "abc",
  builtAt: new Date(0),
  configFingerprint: "fp",
} as const;

function makeInput(overrides: Partial<ResolveModeInput> = {}): ResolveModeInput {
  return {
    isolatedOverride: false,
    state: READY,
    changedFiles: [],
    isolatedPaths: ["packages/search/**"],
    clonePaths: ["packages/db/drizzle/**"],
    ...overrides,
  };
}

describe("resolveDataMode", () => {
  const cases: {
    name: string;
    input: Partial<ResolveModeInput>;
    mode: DataMode;
    reasons: string[];
  }[] = [
    {
      name: "UI-only PR stays shared",
      input: { changedFiles: ["apps/web/src/Button.tsx"] },
      mode: "shared",
      reasons: [],
    },
    {
      name: "migration file clones",
      input: { changedFiles: ["apps/web/a.ts", "packages/db/drizzle/0042_add.sql"] },
      mode: "clone",
      reasons: ["packages/db/drizzle/0042_add.sql matches clonePaths"],
    },
    {
      name: "isolatedPaths match wins over clonePaths",
      input: {
        changedFiles: [
          "packages/db/drizzle/0042_add.sql",
          "packages/search/index.ts",
          "packages/search/other.ts",
        ],
      },
      mode: "isolated",
      reasons: [
        "packages/search/index.ts matches isolatedPaths",
        "packages/db/drizzle/0042_add.sql matches clonePaths",
      ],
    },
    {
      name: "override isolates with no changed files",
      input: { isolatedOverride: true },
      mode: "isolated",
      reasons: ["requester asked for an isolated run"],
    },
    {
      name: "building baseline isolates",
      input: { state: { status: "building" } },
      mode: "isolated",
      reasons: ["baseline is building"],
    },
    {
      name: "failed baseline isolates",
      input: { state: { status: "failed", error: "boom" } },
      mode: "isolated",
      reasons: ["baseline is failed"],
    },
    {
      name: "never-built baseline isolates",
      input: { state: undefined },
      mode: "isolated",
      reasons: ["baseline was never built"],
    },
    {
      name: "unlisted changed files isolate",
      input: { changedFiles: null },
      mode: "isolated",
      reasons: ["changed files could not be listed"],
    },
    {
      name: "dot-files match",
      input: { changedFiles: [".env.example"], clonePaths: ["**/.env*"] },
      mode: "clone",
      reasons: [".env.example matches clonePaths"],
    },
    {
      name: "empty globs match nothing",
      input: { changedFiles: ["anything.ts"], isolatedPaths: [], clonePaths: [] },
      mode: "shared",
      reasons: [],
    },
  ];

  it.each(cases)("$name", ({ input, mode, reasons }) => {
    expect(resolveDataMode(makeInput(input))).toEqual({ mode, reasons });
  });
});

describe("modeAfterCheck", () => {
  it.each<[CommandOutcome, DataMode]>([
    ["ok", "shared"],
    ["failed", "clone"],
    ["invalid", "isolated"],
  ])("%s -> %s", (outcome, mode) => {
    expect(modeAfterCheck(outcome)).toBe(mode);
  });
});

describe("effectiveMode", () => {
  it.each<[DataMode, boolean, DataMode]>([
    ["clone", false, "isolated"],
    ["clone", true, "clone"],
    ["shared", false, "shared"],
    ["isolated", true, "isolated"],
  ])("%s with clone command %s -> %s", (mode, hasClone, expected) => {
    expect(effectiveMode(mode, hasClone)).toBe(expected);
  });
});

describe("maxMode", () => {
  it.each<[DataMode, DataMode, DataMode]>([
    ["shared", "shared", "shared"],
    ["shared", "clone", "clone"],
    ["clone", "shared", "clone"],
    ["clone", "isolated", "isolated"],
    ["isolated", "shared", "isolated"],
  ])("max(%s, %s) = %s", (a, b, expected) => {
    expect(maxMode(a, b)).toBe(expected);
  });
});

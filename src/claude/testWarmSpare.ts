import { vi, type Mock } from "vitest";
import type { SpareProcess } from "@anthropic-ai/claude-agent-sdk";
import type { WarmSpare } from "./query.js";

/**
 * The canonical warm-spare fake (test-only): a `WarmSpare` whose `process` is a full SDK
 * `SpareProcess` built from typed `vi.fn` members, so its shape tracks the SDK type and a
 * missing or misspelled member is a compile error.
 *
 * A test overrides only what its claim depends on:
 *
 *     const spare = createWarmSpareMock({ claimed: Promise.reject(new Error("refused")) });
 *     ...
 *     expect(spare.process.close).toHaveBeenCalledTimes(1);
 *
 * By default `claimed` resolves with `DEFAULT_CLAIMED_INFO` and `claim` returns `undefined`.
 */

export type ClaimedInfo = Awaited<SpareProcess["claimed"]>;

export const DEFAULT_CLAIMED_INFO: ClaimedInfo = {
  cwd: "/repos",
  sessionId: "warm-id",
  sdkMcpSettled: true,
};

export interface WarmSpareMock extends WarmSpare {
  readonly process: SpareProcess & {
    claim: Mock<SpareProcess["claim"]>;
    close: Mock<SpareProcess["close"]>;
  };
  routeStderr: Mock<WarmSpare["routeStderr"]>;
  setDataAccess: Mock<WarmSpare["setDataAccess"]>;
}

export interface WarmSpareMockOverrides {
  claim?: Mock<SpareProcess["claim"]>;
  claimed?: Promise<ClaimedInfo>;
  close?: Mock<SpareProcess["close"]>;
  abortController?: AbortController;
}

export function createWarmSpareMock(overrides: WarmSpareMockOverrides = {}): WarmSpareMock {
  return {
    process: {
      claim: overrides.claim ?? vi.fn<SpareProcess["claim"]>(),
      claimed: overrides.claimed ?? Promise.resolve(DEFAULT_CLAIMED_INFO),
      exited: Promise.resolve(),
      close: overrides.close ?? vi.fn<SpareProcess["close"]>(),
      [Symbol.asyncDispose]: vi.fn<SpareProcess[typeof Symbol.asyncDispose]>(),
    },
    abortController: overrides.abortController ?? new AbortController(),
    routeStderr: vi.fn<WarmSpare["routeStderr"]>(),
    setDataAccess: vi.fn<WarmSpare["setDataAccess"]>(),
  };
}

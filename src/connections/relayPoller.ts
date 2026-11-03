/**
 * Polls the OAuth relay for the redirect results of pending relay connects. It runs only while
 * a relay state is pending, never overlaps its ticks, and logs an outage once.
 */

import { errorMessage } from "../errors.js";
import type { RelayResult } from "./relayClient.js";

export interface RelayPollerDeps {
  claim: (hashes: string[]) => Promise<RelayResult[]>;
  complete: (result: RelayResult) => Promise<void>;
  pendingHashes: () => string[];
  log: { warn: (msg: string) => void; info: (msg: string) => void };
  intervalMs?: number;
}

export interface RelayPoller {
  ensureRunning(): void;
  stop(): void;
}

const DEFAULT_INTERVAL_MS = 2000;

export function createRelayPoller(deps: RelayPollerDeps): RelayPoller {
  const intervalMs = deps.intervalMs ?? DEFAULT_INTERVAL_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;
  let stopped = false;
  let outage = false;

  function schedule(): void {
    if (timer !== null || inFlight) return;
    timer = setTimeout(() => {
      timer = null;
      tick().catch((error: unknown) => {
        deps.log.warn(`OAuth relay poll failed: ${errorMessage(error)}`);
      });
    }, intervalMs);
  }

  async function claimAndComplete(hashes: string[]): Promise<void> {
    let results: RelayResult[];
    try {
      results = await deps.claim(hashes);
    } catch (error) {
      if (!outage) deps.log.warn(`OAuth relay claim failed: ${errorMessage(error)}`);
      outage = true;
      return;
    }
    if (outage) deps.log.info("OAuth relay reachable again");
    outage = false;
    for (const result of results) {
      try {
        await deps.complete(result);
      } catch (error) {
        deps.log.warn(`OAuth relay completion failed: ${errorMessage(error)}`);
      }
    }
  }

  async function tick(): Promise<void> {
    const hashes = deps.pendingHashes();
    if (hashes.length === 0) return;
    inFlight = true;
    try {
      await claimAndComplete(hashes);
    } finally {
      inFlight = false;
    }
    if (!stopped && deps.pendingHashes().length > 0) schedule();
  }

  return {
    ensureRunning(): void {
      stopped = false;
      schedule();
    },
    stop(): void {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}

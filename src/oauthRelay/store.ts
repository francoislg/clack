import type { OAuthErrorCode } from "./callbackInput.js";

export type RelayResultValue = { code: string } | { error: OAuthErrorCode };

export type RelayClaim = { hash: string; code: string } | { hash: string; error: OAuthErrorCode };

export interface RelayStoreOptions {
  now: () => number;
  ttlMs?: number;
  maxEntries?: number;
}

export interface RelayStore {
  register: (hash: string) => void;
  record: (hash: string, result: RelayResultValue) => "stored" | "unknown" | "already";
  claim: (hashes: readonly string[]) => RelayClaim[];
}

interface Entry {
  registeredAt: number;
  result: RelayResultValue | null;
}

/** In-memory registrations keyed by state hash; expiry is checked lazily on every call. */
export function createRelayStore({
  now,
  ttlMs = 600_000,
  maxEntries = 1000,
}: RelayStoreOptions): RelayStore {
  const entries = new Map<string, Entry>();

  const expire = (): void => {
    const cutoff = now() - ttlMs;
    for (const [hash, entry] of entries) {
      if (entry.registeredAt <= cutoff) entries.delete(hash);
    }
  };

  return {
    register(hash) {
      expire();
      if (entries.has(hash)) return;
      while (entries.size >= maxEntries) {
        const oldest = entries.keys().next();
        if (oldest.done === true) break;
        entries.delete(oldest.value);
      }
      entries.set(hash, { registeredAt: now(), result: null });
    },
    record(hash, result) {
      expire();
      const entry = entries.get(hash);
      if (entry === undefined) return "unknown";
      if (entry.result !== null) return "already";
      entry.result = result;
      return "stored";
    },
    claim(hashes) {
      expire();
      const claims: RelayClaim[] = [];
      for (const hash of hashes) {
        const result = entries.get(hash)?.result;
        if (result === undefined || result === null) continue;
        entries.delete(hash);
        claims.push({ hash, ...result });
      }
      return claims;
    },
  };
}

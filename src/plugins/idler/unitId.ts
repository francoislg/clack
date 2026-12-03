/** Any spelling of a bare pull-request key: `pr:12`, `pr-12`, `PR#12`, `own-pr-12`, `own-pr:12`. */
const PR_ID = /^(?:own[-_:]?)?pr[-_:#]?(\d+)$/i;

/** Spellings the ledger stored pull-request units under before they keyed as `pr:<number>`. */
const LEGACY_PR_PREFIXES = ["own-pr-", "pr-"];

/**
 * The one ledger id for a work unit. Pull-request units all key as `pr:<number>`, the id other
 * Clack sessions give a PR's memory entry, so the idler's unit and that entry are the same record.
 * Every other id is returned unchanged.
 */
export function canonicalUnitId(id: string): string {
  const pr = PR_ID.exec(id.trim());
  return pr ? `pr:${pr[1]}` : id;
}

/**
 * The other ids a unit may already be stored under: the given spelling and the legacy PR
 * spellings, minus the canonical id. Empty for an id that has no other spelling.
 */
export function legacyUnitIds(id: string): string[] {
  const canonical = canonicalUnitId(id);
  if (canonical === id) return [];
  const pr = PR_ID.exec(id.trim());
  const spellings = pr ? [id, ...LEGACY_PR_PREFIXES.map((p) => `${p}${pr[1]}`)] : [id];
  return [...new Set(spellings)].filter((s) => s !== canonical);
}

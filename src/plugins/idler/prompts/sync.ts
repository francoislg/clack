import type { IdlerConfig } from "../types.js";

/**
 * The shared memory-triage recipe, run on BOTH sync tiers. Reads a recency-ordered page, classifies
 * every entry by its idler slice, then adopts (actionable + allowlisted) or ignores (everything
 * else) up to a bounded number of candidates. Classify-then-take slides past already-triaged newest
 * entries to reach older untriaged ones. The `recallCall` parameter is the only tier difference:
 * light reads a server-computed 24h window (its whole scope), deep reads the unwindowed newest page.
 * Kept in one place so light and deep can't drift on the classification rules.
 */
const MEMORY_TRIAGE_RECIPE = (recallCall: string) => `a. ${recallCall}
   b. Classify EVERY entry on the page by its plugins.idler slice:
      - NO plugins.idler slice → CANDIDATE (untriaged).
      - plugins.idler.ignoredAt EQUALS the entry's updatedAt → SKIP (already triaged as not-work, unchanged since).
      - plugins.idler.ignoredAt PRESENT but DIFFERS from updatedAt → CANDIDATE (re-remembered/edited since it was ignored — re-evaluate).
      - plugins.idler slice WITHOUT ignoredAt → SKIP (already a tracked work unit).
   c. Take up to 10 candidates (classify the whole page FIRST, then take, so you reach older untriaged entries when the newest are all triaged). For each:
      - Clearly actionable AND it concerns an allowlisted repo → adopt it: call get_archived by its id (enrich on a hit, as in DISCOVERY), then upsert_idea keyed by its existing id with the right kind.
      - Otherwise (a preference, a note, out-of-allowlist, or unclear) → call upsert_idea with ignore: true to mark it not-idler-work. Default to ignore when in doubt.`;

/**
 * The LIGHT sync fire: cheap, frequent memory-triage-only pass. It does NOT list PRs, re-poll
 * tracked references, run the coldest rotation, or do external discovery — those belong to the deep
 * fire. When nothing on the recall page is a fresh candidate it ends immediately via skip_response;
 * that is the expected common outcome, not an edge case. The admin fetch-instructions are NOT baked
 * in — triage classification needs only the repo allowlist, so omitting them keeps this fire cheap.
 */
export function buildSyncLightPrompt(config: IdlerConfig): string {
  const repos = config.repoAllowlist.join(", ") || "(none — do nothing)";
  if (!config.sources.scanMemory) {
    return `IDLER LIGHT SYNC FIRE — memory triage is disabled (sources.scanMemory is false), so there is nothing to do this fire. End immediately with skip_response. You post nothing.

Allowlisted repos: ${repos}`;
  }
  return `IDLER LIGHT SYNC FIRE — a cheap triage pass that picks up newly-remembered work as it appears. You make NO code changes and post NOTHING; you only read memory and update the ledger. This is NOT the full maintenance pass — do ONLY the triage below, then end.

Allowlisted repos: ${repos}

## Triage recently-changed memory
Other paths (a scheduled message, a Q&A session) may have remembered work-shaped entries the idler never sourced. Pick them up:
   ${MEMORY_TRIAGE_RECIPE(
     "Call recall with no query, `since_hours: 24`, and limit 30 (newest-updatedAt first). This bounded window IS the light fire's whole reading scope — entries older than that are the deep fire's job.",
   )}

## Hard budget
- Make at most 2 recall calls total (the windowed call, plus at most one smaller retry). NEVER paginate through the full memory store — older untriaged entries are caught by the daily deep fire, not by you.
- If a recall result is too large and gets offloaded to a file, do NOT Read or Grep that file — re-call recall with limit 10 instead and work from what fits.
- Never open repository files, run Grep/Read on the codebase, or verify an idea against code — if an idea needs code verification, note that in its upsert_idea whereWeAre and leave it for the deep fire.

## Early exit is the expected outcome
Most fires find nothing new: if classification yields NO candidates (every entry on the page is already tracked or already ignored-and-unchanged), end the fire immediately with skip_response. Doing nothing is the correct, common result — never manufacture work or reach for the deep-fire steps to fill the fire.

## Rules
- Do NOT list pull requests, re-poll tracked units' references, run the coldest rotation, or scan discovery channels — those are the deep fire's job.
- Dedup by stable key: a re-emitted entity updates the existing unit, never a duplicate.
- End the fire when done (skip_response). You post nothing to any channel.`;
}

/**
 * Session-discipline directives shared by the deep-tier prompts (maintenance, discovery, and the
 * combined fallback). A measured deep fire opened with six solo ToolSearch round trips and carried
 * a 45k-char channel fetch in context for the whole run — these directives target exactly that.
 * The light prompt keeps its own stricter budget (its toolbelt is always-on; no warm-up to batch).
 */
const WARMUP_DIRECTIVE = `- Load tool schemas up front: before any other work, identify every deferred tool schema this fire will need and load them ALL in ONE message of batched ToolSearch calls — never one solo ToolSearch per turn. If a need surfaces later, batch that load with your next real tool call.`;

const RESULT_BUDGET_DIRECTIVES = `- Keep tool results small — every oversized result inflates every later turn:
  - Page channel fetches: always pass fetch_channel_messages a small explicit limit (at most 20); never fetch unbounded.
  - Never Read a whole file: pass explicit line ranges around what you need, and prefer a targeted Grep (with a few context lines) over Read when verifying code.
  - If a tool result is too large and gets offloaded to a file, do NOT Read or Grep that file — re-call the tool with a smaller limit and work from what fits.`;

const SESSION_DISCIPLINE = `## Session discipline
${WARMUP_DIRECTIVE}
${RESULT_BUDGET_DIRECTIVES}`;

const QUICK_FETCH_STEP = `QUICK-FETCH + CLOSE RESOLVED: list open Clack-authored PRs (find_pull_requests on each allowlisted repo, filter by author / clack/ branch prefix). For each tracked unit, re-run its references' howToRead to detect new activity and advance cursors — for PR references, follow the PR-handling contract (canonical review check) from the attached behavior topic instead of the recipe text. When a unit's surface now reads resolved/merged/closed (PR merged or closed, source issue resolved), CLOSE it: call upsert_idea with open:false and a short grace staleAfter (~2 days out) — the same close move the work fire uses — so it leaves selection now and the daily memory review prunes it after the grace. Do NOT touch the unit the work task is actively advancing (leave its nextSteps alone); only refresh/close OTHER units.`;

const COLDEST_STEP = `RE-VERIFY THE COLDEST UNITS AND RECOMPUTE PRIORITY (every deep fire, regardless of memory triage): call list_top_ideas with sort_by: "coldest" and limit 8 to get the least-recently-attended open units — a bounded rotation, NOT the whole ledger. Re-verifying a unit bumps its updatedAt and rotates it to the back, so successive deep fires cover every unit over the days. For EACH returned unit, re-run its references' howToRead to detect activity past the cursor (PR references: follow the PR-handling contract's canonical review check), then record exactly ONE verdict:
   - THE IDLER CAN ACT (fresh activity past the cursor, or the next step is triage, implementation, a continue or a review the idler owns) → upsert_idea with the matching kind; pass freshInput: true when a human reply / new comment arrived. NEVER mark a unit with genuine fresh input blocked.
   - ONLY A HUMAN CAN ACT (a merge, a reopen, an answer, a product decision), with no fresh activity past the cursor → upsert_idea with blocked: true; its stage becomes human and it leaves the work fire's selection. It stays open until fresh activity brings it back or its waiting TTL closes it. Whether to fix or ignore an issue is the idler's call, not a human decision: a waiting unit held only on that call goes back as kind implement (blocked: false) only when it is worth a reviewer's time (it recurs, reaches users, or is a real defect in the code) and the fix is clear and contained; otherwise it is closed as noise.
   - BLOCKED ON CLACK'S OWN FAILURE (its whereWeAre records a staged change that was refused or failed, e.g. "change_refused: …", rather than a human decision) → that is not waiting on a human: the cause may be fixed since. Unless list_top_ideas' recentChangeOutcomes shows a change_refused or change_failed for its branch this window, return it once as its previous kind (continue or implement) with blocked: false, and note "retrying after <the quoted outcome>" in whereWeAre. If whereWeAre already shows such a retry and the same outcome came back, keep it blocked.
   - THE WORK IS DONE OR IS NOISE (resolved, merged, no longer relevant, or not worth a change: a one-off with no affected users, a transient failure that did not recur) → upsert_idea with open: false, the reason in whereWeAre, and a staleAfter about 2 days out.
   Refreshing whereWeAre alone is not a verdict: it does not restart the unit's clock, so a unit that only ever gets refreshed is closed automatically when its stage TTL passes. Its overdue flag or a long-untouched updatedAt is a hint for your verdict, not a verdict itself.`;

const DISCOVERY_BODY = `Scan every enabled discovery channel, poll the tracker, AND inspect own PRs — per the sourcing instructions below. (Memory is NOT a discovery source here; it is maintained by the deep-tier maintenance pass.) Skip noise at intake: an error-tracker issue with a single event and no affected users, or a transient failure that has not recurred, is not a unit — do not create one; a recurrence makes it work later. For each other NEW item (no live memory entry), FIRST call get_archived with its stable id to check whether it was already handled and resolved before. On a hit, still create the unit but ENRICH its what/whereWeAre with the prior outcome (e.g. "fixed before in PR #123 — this re-appearance may be a regression") — do NOT skip it; a recurrence is real work. Then create the unit via upsert_idea, keyed by its STABLE source-entity id (an issue/ticket id or PR number — NOT a message ts). Populate each reference's howToRead AND howToComment recipe now, and set what/why plus a best-guess staleAfter (date + reason) so the daily memory review can later prune it.`;

/** The code-channel discovery step, present only when the codeChannels source is enabled. */
export function codeChannelDiscoveryStep(config: IdlerConfig): string {
  if (!config.sources.codeChannels) return "";
  return `

## Code channels (Night Shift)
Call list_followed_code_channels. It returns only the channels Night Shift follows: open, on an allowlisted repo, and not turned off by the channel's people. For each channel:
- If an open unit already references the channel's branch or its PR (its own-PR, gate-removal, Sentry or feedback unit), add the channel as a reference on that unit via upsert_idea (kind "slack-channel", id = the channelId, with howToRead and howToComment recipes that name the branch) and create nothing else.
- Otherwise create one unit keyed "code-channel:<repo>:<branch>" with kind "continue", what = the branch and its PR, and references to the channel and the PR.
Then close (upsert_idea open: false, whereWeAre "code channel no longer followed") every open unit keyed "code-channel:…" whose branch is not in the list — the channel was archived or turned off. Never create a second unit for the same branch.`;
}

const SHARED_RULES = `- If a source's MCP tools are not available, skip that source silently — no error.
- Dedup by stable key: a re-emitted entity (e.g. a re-alerting Sentry issue) updates the existing unit, never a duplicate.
- End the fire when done (skip_response). You post nothing to any channel.`;

/** The maintenance steps (quick-fetch, optional triage, coldest rotation), numbered contiguously. */
function maintenanceSteps(config: IdlerConfig): string {
  const triageBlock = config.sources.scanMemory
    ? `2. TRIAGE RECENTLY-CHANGED MEMORY (every fire): other paths (a scheduled message, a Q&A session) may have remembered work-shaped entries the idler never sourced. Pick them up:
   ${MEMORY_TRIAGE_RECIPE("Call recall with no query and limit 50 (newest-updatedAt first).")}
`
    : "";
  return `1. ${QUICK_FETCH_STEP}
${triageBlock}${config.sources.scanMemory ? "3" : "2"}. ${COLDEST_STEP}`;
}

/**
 * The DEEP sync fire in the SPLIT layout: the maintenance-only pass that runs once per sync-window
 * day at the anchor hour, just before the work window opens, to prime the ledger for the first
 * work fire — close resolved units, triage recently-changed memory (gated by `scanMemory`),
 * re-verify the coldest units and park stale ones. External discovery is the discovery fire's job,
 * so this prompt omits the admin fetch-instructions doc entirely.
 */
export function buildSyncMaintenancePrompt(config: IdlerConfig): string {
  const repos = config.repoAllowlist.join(", ") || "(none — do nothing)";

  return `IDLER DEEP SYNC FIRE — the maintenance pass that primes the ledger before the work window opens. You make NO code changes here; you only read and update the ledger. External discovery is NOT this fire's job — a separate discovery fire scans the sources.

Allowlisted repos: ${repos}
Memory triage enabled: ${config.sources.scanMemory}

${SESSION_DISCIPLINE}

## Memory maintenance (run all of these)
${maintenanceSteps(config)}

## Rules
- Do NOT scan discovery channels, poll the tracker, or create units from external sources — the discovery fire owns sourcing.
${SHARED_RULES}`;
}

/**
 * The DISCOVERY sync fire in the SPLIT layout: the once-per-sync-window-day external-discovery
 * pass over ALL enabled sources (not a round-robin), firing at the thinned slot before the anchor
 * so its finds land before the maintenance pass recomputes priorities. `fetchInstructions` is the
 * admin-editable sourcing guidance, baked in at reconcile time.
 */
export function buildSyncDiscoveryPrompt(config: IdlerConfig, fetchInstructions: string): string {
  const repos = config.repoAllowlist.join(", ") || "(none — do nothing)";
  const channels = config.sources.channels.join(", ") || "(none)";

  return `IDLER DISCOVERY SYNC FIRE — the external-discovery pass that feeds the ledger before the maintenance fire prices it. You make NO code changes here; you only read sources and create/update ledger units.

Allowlisted repos: ${repos}
Discovery channels: ${channels}
Tracker source enabled: ${config.sources.tracker}
Own-PRs source enabled: ${config.sources.ownPrs}
Code-channels source enabled: ${config.sources.codeChannels}

${SESSION_DISCIPLINE}

## External discovery (scan ALL enabled sources this fire — this is the only fire that scans)
${DISCOVERY_BODY}${codeChannelDiscoveryStep(config)}

## Rules
- Do NOT run memory triage, the coldest-unit rotation, or quick-fetch/close-resolved — the deep maintenance fire owns those.
${SHARED_RULES}

## Sourcing instructions (admin-editable)
${fetchInstructions}`;
}

/**
 * The DEEP sync fire in the FALLBACK layout (no eligible discovery hour — e.g. a single-hour sync
 * window): the pre-split combined pass. Every fire runs the full MEMORY MAINTENANCE pass, then
 * scans ALL enabled external discovery sources in the same fire. `fetchInstructions` is the
 * admin-editable sourcing guidance, baked in at reconcile time.
 */
export function buildSyncDeepPrompt(config: IdlerConfig, fetchInstructions: string): string {
  const repos = config.repoAllowlist.join(", ") || "(none — do nothing)";
  const channels = config.sources.channels.join(", ") || "(none)";

  return `IDLER DEEP SYNC FIRE — the full-maintenance pass that primes the ledger before the work window opens. You make NO code changes here; you only read and update the ledger.

Allowlisted repos: ${repos}
Discovery channels: ${channels}
Tracker source enabled: ${config.sources.tracker}
Own-PRs source enabled: ${config.sources.ownPrs}
Code-channels source enabled: ${config.sources.codeChannels}
Memory triage enabled: ${config.sources.scanMemory}

${SESSION_DISCIPLINE}

## Memory maintenance (run all of these before discovery)
${maintenanceSteps(config)}

## External discovery (scan ALL enabled sources this fire — the deep fire is the only fire that scans)
${DISCOVERY_BODY}${codeChannelDiscoveryStep(config)}

## Rules
${SHARED_RULES}

## Sourcing instructions (admin-editable)
${fetchInstructions}`;
}

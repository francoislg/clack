# Spec Delta

## MODIFIED Requirements

### Requirement: Cheap-first freshness check before any integration attach

The work fire SHALL decide whether it has anything to do using ONLY the `idler:ledger` tools its spec loads at fire start, before any `attach_integration` call: step 1 is `list_top_ideas`, and freshness is judged from the ledger state the sync tiers primed. The work fire SHALL NOT sweep sources or probe PRs to find work; reference re-reads run only AFTER a single unit is selected.

#### Scenario: Freshness check precedes any attach

- **WHEN** a work fire starts
- **THEN** `list_top_ideas` is called before any `attach_integration` call
- **AND** it is in the turn's initial tool list because the work spec names the `idler:ledger` cron group in `toolGroups`
- **AND** when the ledger shows no fresh unit, no integration is attached at all

#### Scenario: Stale-on-re-read parks and ends

- **GIVEN** the top unit's ledger state says fresh but re-reading its references shows nothing new
- **WHEN** the work fire verifies the selected unit
- **THEN** the unit is parked via `upsert_idea` `blocked: true`
- **AND** the empty outcome is recorded and the fire ends without deep-reading another unit

#### Scenario: The fire trusts sync-primed state

- **GIVEN** the ledger was primed by a preceding sync fire
- **WHEN** the work fire selects a unit
- **THEN** selection uses the ledger's priority/freshness state (`freshInput`, `blocked`, priority, cursors) without re-discovering work from sources

### Requirement: Light sync fire is memory-triage-only with early exit

The light sync fire SHALL perform ONLY the recently-updated memory triage: read one recency-ordered `recall` page (no query, newest `updatedAt` first), classify the whole page from each entry's idler slice markers, and adopt or ignore up to a small number of candidates per the existing triage rules. When classification yields NO candidates, the fire SHALL end immediately via `skip_response`.

#### Scenario: Nothing new ends the fire immediately

- **GIVEN** every entry on the recall page is already triaged (tracked slice, or `ignoredAt` equal to `updatedAt`)
- **WHEN** a light sync fire runs
- **THEN** it calls `skip_response` right after classification, with no PR probes, no discovery, and no coldest-unit reads
- **AND** the prompt frames this early exit as the expected common outcome

#### Scenario: Light fire never runs maintenance or discovery

- **WHEN** a light sync fire runs, with or without candidates
- **THEN** it does not list pull requests, does not re-run tracked units' reference recipes, does not run the coldest-unit rotation, and does not perform external discovery

#### Scenario: Newly-remembered work is adopted mid-day

- **GIVEN** a Q&A session remembered an actionable, allowlist-repo work item since the previous sync fire
- **WHEN** the next light sync fire runs
- **THEN** the entry is adopted as a work unit (with `get_archived` enrichment and stable-id keying), within the configured cadence latency

#### Scenario: Light prompt carries no fetch instructions

- **WHEN** the light sync prompt is built
- **THEN** it does not interpolate `fetch-instructions.md`
- **AND** it still carries the repo allowlist needed for triage classification
- **AND** the behavior instructions still load, as the implicit `idler` plugin topic of every idler fire

### Requirement: Two-layer instructions

The plugin SHALL ship its behavior/contract instructions (kind ladder, one-step-per-tick, never-merge, proof-required rule, ask-vs-proceed judgment, comment-writing guidance, activity-log contract) as a plugin instruction for role `dev`, via `sdk.addPluginInstruction`. It SHALL read sourcing instructions from the admin-editable `data/plugins/idler/fetch-instructions.md`, whose edits SHALL NOT alter the behavior instructions.

#### Scenario: Behavior instructions are shipped and topic-scoped

- **WHEN** an idler task fires
- **THEN** the behavior/contract instructions are present in the session through the implicit `idler` plugin topic
- **AND** no idler spec lists `idler` in `attachedTopics`

#### Scenario: Fetch instructions are admin-editable and hot-reload

- **GIVEN** an admin edits `data/plugins/idler/fetch-instructions.md`
- **WHEN** the next sync or work task fires
- **THEN** it uses the updated sourcing guidance without a code change

#### Scenario: Editing fetch instructions cannot change behavior

- **WHEN** the fetch-instruction file is edited
- **THEN** the shipped behavior/contract instructions are unchanged

### Requirement: Deep-tier sync prompts carry warm-up and result-budget directives

Every deep-tier sync prompt (deep/maintenance, discovery, and the combined fallback) SHALL include: (a) a **batched warm-up directive** — identify every deferred tool schema the fire needs and load them ALL in a single message of batched `ToolSearch` calls, never one `ToolSearch` per turn; and (b) **result-budget directives**. The light prompt SHALL be exempt.

#### Scenario: Result-budget directives

- **WHEN** a deep-tier sync prompt is built
- **THEN** it directs paging `fetch_channel_messages` with an explicit small limit, using `Read` with line ranges rather than whole files, and preferring targeted Grep during re-verification
- **AND** on a file-offloaded oversized result, re-calling the tool with a smaller limit instead of reading the offload file

#### Scenario: Light prompt is exempt by construction

- **WHEN** the light sync prompt is built
- **THEN** it carries neither directive, because its toolbelt (the inline tools and the `idler:ledger` group its spec loads) is in the tool list from fire start (nothing to warm up)
- **AND** its existing hard-budget rules (recall cap, no codebase reads, offload-file ban) are stricter than the shared directives

#### Scenario: Prompts instruct a single batched schema warm-up

- **WHEN** the maintenance, discovery, or combined deep sync prompt is built
- **THEN** it directs Claude to load all needed deferred tool schemas in one batched ToolSearch message

#### Scenario: Prompts bound fat results

- **WHEN** the discovery or deep sync prompt is built
- **THEN** it directs paging channel fetches with an explicit limit and bounded Reads, and forbids reading offloaded oversized results

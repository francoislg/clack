## MODIFIED Requirements

### Requirement: Startup Baseline Token Smoke Test

The system SHALL, at bot startup, launch a small asynchronous Claude query per role tier (`user`, `dev`, `admin`, `owner`) with the same MCP set, skill-plugin set, cascade, and user-prompt catalog blocks that tier would normally receive, log each query's initial input tokens, and log the CLI's per-category context usage report for that query.

#### Scenario: Startup logs baseline token count per role

- **WHEN** the bot starts up (after config is loaded and before Slack event handlers are registered)
- **THEN** an asynchronous task kicks off a minimal query (a single-turn prompt like `"ping"` that returns immediately) for each role tier: `user`, `dev`, `admin`, `owner`
- **AND** each query uses the same always-on MCP subset, cascade resolver output, integrations catalog, skill-packs catalog, and filtered skill-plugin set (`discoverEagerSkillPlugins`) that a real query for that role would receive
- **AND** the SkillsManager and McpServerManager are wired into the tool context so `list_skill_pack_skills`, `load_skill`, and `attach_integration` register into baseline exactly as they would for a real session
- **AND** each query is capped at `maxTurns: 1` and a short wall-clock timeout (e.g., 60s) so a slow MCP spawn never blocks the main event loop
- **AND** the first assistant turn's total input tokens (`input_tokens + cache_creation_input_tokens + cache_read_input_tokens`) are logged at `info` level per role in one summary line
- **AND** the smoke test runs fire-and-forget — failures log a warning but never block startup
- **AND** the logged counts provide continuous, in-production visibility into the baseline prompt size — a regression tripwire for changes that silently re-inflate the baseline (e.g., a new always-on MCP, a new eager skill plugin, a large topical file accidentally moved back to the baseline cascade)

#### Scenario: Startup logs the context usage report per role

- **WHEN** a role's smoke query yields its first assistant message
- **THEN** before stopping the query the system calls `getContextUsage({ detail: "summary" })` on it, through the `onQuery` callback `clackQuery` accepts
- **AND** logs one `info` line for that role (`baseline.context role=<tier> …`) with the report total, each non-zero `used` or `deferred` category, the ten largest MCP tools (deferred ones marked), the MCP instructions per server, and the attachments by type
- **AND** a failed or timed-out report logs a warning for that role and leaves the token summary line unchanged
- **AND** nothing is sent to Slack

#### Scenario: Lazy-tagged skill pack excluded from baseline

- **GIVEN** `config.skillPlugins.marketingskills.lazyLoad === true`
- **WHEN** the startup smoke test runs for any role
- **THEN** `marketingskills` is NOT passed to the SDK as a `--plugin-dir` entry for the smoke query
- **AND** its 32 skill frontmatter entries are NOT part of the measured baseline
- **AND** the `AVAILABLE SKILL PACKS` catalog block contributes a single-line entry (`- marketingskills — …`) in place of the 32 frontmatter entries

#### Scenario: Eager skill pack still contributes to baseline

- **GIVEN** `config.skillPlugins.devtools.lazyLoad === false` (or no registry entry — eager by default)
- **WHEN** the startup smoke test runs
- **THEN** `devtools` is passed as a `--plugin-dir` entry and its full skill frontmatter enters the measured baseline, matching a real session

# emoji-lore Specification

## Purpose
Covers the workspace emoji lore dictionary: its persisted store, the `describe_emoji` tool that records, corrects, or clears what a custom emoji means, the hint that flags unknown custom emojis when messages are read, and the compact index used to surface lore to Claude.
## Requirements
### Requirement: Emoji Lore Store

The system SHALL persist a workspace emoji lore dictionary at `data/state/emoji-lore.json`, keyed by emoji name (no colons), built on the resilient record store (`createRecordStore`) with a graceful (permissive) zod entry schema. All mutations SHALL be serialized through a module-level write chain so concurrent writes cannot lose updates.

#### Scenario: Entry carries the lore fields

- **WHEN** an entry is stored
- **THEN** it carries `name: string` (the emoji name, doubling as the record key), `meaning: string` (what the emoji means / when it is used), `tags: string[]` (free-text search hooks), `examples: Array<{ text: string; link?: string }>` (at most 3), `source: "taught" | "observed"` (provenance), and `updatedAt: string` (ISO timestamp stamped by the store on every write)
- **AND** each example's `text` is a paraphrase of a usage situation (never a verbatim quote, never naming the reacting user), and `link` is an optional Slack permalink to a source message

#### Scenario: Missing store file reads as empty

- **WHEN** `data/state/emoji-lore.json` does not exist
- **THEN** the store loads as an empty record set without error

#### Scenario: Malformed entry is quarantined, not fatal

- **WHEN** the store file contains one entry that fails the entry schema
- **THEN** that entry is quarantined per the resilient record store contract
- **AND** all other entries load normally

#### Scenario: Upsert stamps updatedAt

- **WHEN** an entry is written for a name that already exists
- **THEN** the record is replaced (subject to the provenance conflict rule) and `updatedAt` is set from the injected clock

### Requirement: describe_emoji Tool

The system SHALL provide a `describe_emoji` MCP query tool, registered in query contexts for all roles, that upserts a lore entry. Args: `name` (required), `meaning` (required), `tags` (optional, default `[]`), `examples` (optional, max 3 — enforced by the schema), `source` (required: `"taught"` when a human stated the meaning, `"observed"` when inferred from usage).

#### Scenario: Description sets the example rules

- **WHEN** Claude reads the `describe_emoji` tool description
- **THEN** it instructs Claude to paraphrase examples, never quote messages verbatim, and never name the reacting user

#### Scenario: Taught lore is saved

- **WHEN** Claude calls `describe_emoji` with `name: "team_approved"`, a meaning, tags, and `source: "taught"`
- **THEN** the entry is persisted with `source: "taught"` and a fresh `updatedAt`
- **AND** the result confirms the save

#### Scenario: Observed write cannot overwrite taught lore

- **GIVEN** a stored entry for `crisis_cat` with `source: "taught"`
- **WHEN** Claude calls `describe_emoji` for `crisis_cat` with `source: "observed"` and a different meaning
- **THEN** the stored entry is unchanged
- **AND** the result returns the existing taught entry and instructs Claude to surface the discrepancy rather than overwrite

#### Scenario: Taught write replaces observed lore

- **GIVEN** a stored entry for `crisis_cat` with `source: "observed"`
- **WHEN** Claude calls `describe_emoji` for `crisis_cat` with `source: "taught"`
- **THEN** the new entry replaces the old one

#### Scenario: Taught write replaces taught lore

- **GIVEN** a stored entry for `crisis_cat` with `source: "taught"`
- **WHEN** Claude calls `describe_emoji` for `crisis_cat` with `source: "taught"` and a different meaning
- **THEN** the new entry replaces the old one (a human correcting a human is always applied)

#### Scenario: Observed write replaces observed lore

- **GIVEN** a stored entry for `crisis_cat` with `source: "observed"`
- **WHEN** Claude calls `describe_emoji` for `crisis_cat` with `source: "observed"` and a refined meaning
- **THEN** the new entry replaces the old one (observation refines observation)

#### Scenario: Example cap enforced

- **WHEN** Claude calls `describe_emoji` with 4 examples
- **THEN** the tool input fails schema validation (max 3)

#### Scenario: Unknown emoji saves with warning

- **WHEN** Claude calls `describe_emoji` for a name absent from the `EmojiCache`
- **THEN** the entry is saved
- **AND** the result includes a warning that the emoji was not found in the workspace emoji list
- **AND** the entry is still saved because the `EmojiCache` may be up to 1h stale

### Requirement: Unknown-Emoji Lore Hint on Message Reading

The `fetch_channel_messages` and `fetch_slack_message` tools SHALL scan fetched messages for custom-emoji usage and check the seen names against the lore store. When at least one seen custom emoji has no lore entry, the tool result SHALL carry a single compact `lore_hint` string listing the unknown names (capped at 5, with an overflow count) and inviting Claude to capture their meaning via `describe_emoji` with `source: "observed"`.

#### Scenario: Hint is optional and conditional

- **WHEN** a `lore_hint` is emitted
- **THEN** it is phrased as optional, inviting capture only if the surrounding conversation reveals the meaning
- **AND** it is absent when every seen custom emoji already has lore or when no custom emojis are present

#### Scenario: Hint ignores contradictory usage of known lore

- **GIVEN** a seen custom emoji already has lore but is used differently in the fetched messages
- **WHEN** the tool builds its result
- **THEN** the hint does not attempt to detect the contradiction; that judgment is reserved for the casual-talk engagement run's observe-and-distill clause

#### Scenario: Hint on unknown custom emoji

- **GIVEN** the lore store has no entry for `crisis_cat`
- **WHEN** `fetch_channel_messages` returns a message with a `crisis_cat` reaction
- **THEN** the tool result carries a `lore_hint` naming `crisis_cat` and suggesting `describe_emoji` (`source: "observed"`)

#### Scenario: Unknown emoji found in message text

- **GIVEN** the lore store has no entry for `ship_it_squirrel` and that emoji exists in the `EmojiCache`
- **WHEN** a fetched message's TEXT contains `:ship_it_squirrel:` and the message has no reactions
- **THEN** the `lore_hint` names `ship_it_squirrel`

#### Scenario: Timestamps yield no candidate names

- **WHEN** a fetched message's text contains `19:48:30` or `2026-07-20T19:48:30.383Z`
- **THEN** extraction yields no names from that text
- **AND** no `EmojiCache` lookup is performed for `48`, `30`, or any other timestamp fragment

#### Scenario: Purely numeric tokens are rejected

- **WHEN** a fetched message's text begins with `:50:` (no preceding character)
- **THEN** extraction yields no name, because an all-digit token is never an emoji name

#### Scenario: Emoji adjacent to text still extracts

- **WHEN** a fetched message's text is `nice :wavey: work` or `:wavey: !`
- **THEN** extraction yields `wavey`

#### Scenario: No hint when lore is known

- **GIVEN** the lore store has an entry for every custom emoji appearing in the fetched messages
- **WHEN** `fetch_channel_messages` returns those messages
- **THEN** the result carries no `lore_hint`

#### Scenario: Standard emojis never trigger the hint

- **WHEN** fetched messages contain only standard Unicode emoji shortcodes (absent from the `EmojiCache`)
- **THEN** the result carries no `lore_hint`

#### Scenario: Unknown names capped

- **GIVEN** 8 distinct custom emojis with no lore appear in the fetched messages
- **THEN** the `lore_hint` names at most 5 of them and states how many more were omitted

### Requirement: Custom-Emoji Name Extraction

Custom-emoji extraction SHALL: (1) collect names from each message's `reactions[].emoji` field; (2) scan message text for `:name:` tokens, where a token qualifies only if BOTH the character immediately before the opening colon and the character immediately after the closing colon are non-digits (or absent at a string boundary), AND the name is not composed entirely of digits; (3) deduplicate; (4) retain only names present in the `EmojiCache`.

#### Scenario: Text rules pre-filter timestamp fragments

- **WHEN** message text contains clock times or ISO timestamps (`19:48:30`)
- **THEN** the two text rules keep them from matching, since they would otherwise be the single largest source of candidate names in real message data
- **AND** the `EmojiCache` intersection remains the authoritative filter for what is a custom emoji, with the text rules a pre-filter that keeps timestamp fragments from ever reaching it

### Requirement: Compact Lore Index Rendering

The lore module SHALL expose a compact index form of the store for prompt-adjacent consumption: an array of `{ name, meaning, tags }` objects — `examples`, `source`, and `updatedAt` excluded. The `find_emoji` tool surfaces it via `lore_only: true` (see the `find-emoji-tool` delta); example links remain store-only audit context reachable through a normal (non-`lore_only`) lookup.

#### Scenario: Compact form excludes examples and links

- **WHEN** the compact index is rendered for an entry carrying examples with permalinks
- **THEN** the rendered object has exactly the keys `name`, `meaning`, `tags`
- **AND** no example text, permalink, `source`, or `updatedAt` appears

### Requirement: Lore Deletion via describe_emoji

The `describe_emoji` tool SHALL accept an optional `clear: boolean`. When `clear` is `true`, the tool deletes the lore entry for `name` and ignores `meaning`, `tags`, `examples`, and `source`. When `clear` is absent or `false`, the tool behaves as an upsert and `meaning` is required. A clear SHALL be exempt from the taught-wins provenance rule — it may delete a `taught` entry.

#### Scenario: Description scopes clearing to human requests

- **WHEN** Claude reads the `describe_emoji` tool description
- **THEN** it scopes clearing to human-initiated requests rather than autonomous observation

#### Scenario: Clear removes an entry

- **GIVEN** a stored entry for `crisis_cat`
- **WHEN** Claude calls `describe_emoji` with `name: "crisis_cat"` and `clear: true`
- **THEN** the entry is removed from the store
- **AND** the result reports success

#### Scenario: Clear deletes taught lore

- **GIVEN** a stored entry for `crisis_cat` with `source: "taught"`
- **WHEN** Claude calls `describe_emoji` with `clear: true`
- **THEN** the entry is removed (the provenance guard does not apply to deletion)
- **AND** this holds because the taught-wins rule guards against a machine inference silently OVERWRITING a human's stated meaning, while a deletion is explicit and targeted and is the only recourse for lore that is wrong rather than stale

#### Scenario: Clearing an absent entry succeeds

- **GIVEN** the store has no entry for `never_existed`
- **WHEN** Claude calls `describe_emoji` with `name: "never_existed"` and `clear: true`
- **THEN** the result reports success and no error is raised, since the caller's intent is already satisfied

#### Scenario: Clear ignores the write fields

- **WHEN** Claude calls `describe_emoji` with `clear: true` and also supplies `meaning` and `tags`
- **THEN** the entry is deleted and no upsert is performed

#### Scenario: Non-clear call requires meaning

- **WHEN** Claude calls `describe_emoji` without `clear` and without `meaning`
- **THEN** the tool returns an error result naming `meaning` as required
- **AND** no store mutation occurs
- **AND** `meaning` is optional in the declared schema, with the pairing enforced by the handler

#### Scenario: Clear normalizes the name

- **GIVEN** a stored entry keyed `ship_it`
- **WHEN** Claude calls `describe_emoji` with `name: ":Ship_It:"` and `clear: true`
- **THEN** the `ship_it` entry is removed


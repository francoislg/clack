# user-update-tool Specification

## Purpose
Covers the `update_user` MCP tool, which edits a user's registry record (display name, GitHub username, alternate names) through a typed schema, and the per-field permission rules that decide who may change each field.
## Requirements
### Requirement: update_user MCP Tool

The system SHALL provide an `update_user` MCP tool that mutates fields on a user's registry record, targeted by `user_id`, using an explicit, typed argument schema. The tool SHALL NOT accept a free-form data bag; its writable surface is fixed by a zod schema that is the single source of truth. A rejected write SHALL apply no changes.

#### Scenario: Success and rejection results

- **WHEN** an `update_user` call succeeds
- **THEN** the tool returns the updated record's resolved identity (including the resulting `other_names`)
- **AND** when a write is rejected, the tool returns an error result naming the offending field

#### Scenario: Writable fields

- **WHEN** Claude calls `update_user`
- **THEN** it can set or clear `display_name` (root identity) with omit-to-keep / explicit-null-to-clear semantics, and set or clear `github.username` with the same semantics
- **AND** it can add and/or remove entries in `other_names` via `add_other_names` / `remove_other_names` string arrays

#### Scenario: Omitted field is kept

- **WHEN** Claude calls `update_user` with `{ user_id, github: { username: "octo" } }` and no `display_name` or other-names keys
- **THEN** the user's `github.username` is set to `"octo"`
- **AND** the existing `display_name` and `other_names` are left unchanged

#### Scenario: Explicit null clears a field

- **WHEN** Claude calls `update_user` with `{ user_id, github: null }`
- **THEN** the user's `github` field is removed from the record
- **AND** other fields are left unchanged

#### Scenario: Add and remove alternate names

- **WHEN** Claude calls `update_user` with `{ user_id, add_other_names: ["Liz"] }`
- **THEN** `"Liz"` is added to that user's `other_names` (normalized and case-insensitively deduplicated)
- **AND** a subsequent call with `{ user_id, remove_other_names: ["liz"] }` removes it case-insensitively
- **AND** `display_name`, `github`, and plugin namespaces are left unchanged by either call

#### Scenario: Plugin namespace data is not writable

- **WHEN** Claude attempts to write plugin namespace data through `update_user`
- **THEN** the tool schema offers no argument that targets `plugins.<name>`
- **AND** existing plugin namespaces on the record are preserved across the update

#### Scenario: Unknown user_id follows the registry's placeholder behavior

- **WHEN** `update_user` is called (with an authorized field) for a `user_id` that has no existing record
- **THEN** it delegates to the registry write-through, which creates a placeholder record carrying the applied field
- **AND** does not reject the call solely because the user was previously unknown

#### Scenario: Nothing-to-update call is rejected

- **WHEN** `update_user` is called with none of `display_name`, `github`, `add_other_names`, or `remove_other_names`
- **THEN** the tool returns an error indicating there is nothing to update
- **AND** makes no change to the record

#### Scenario: Writes go through the serialized registry chain

- **WHEN** `update_user` mutates a record
- **THEN** the write is funneled through the registry's serialized write chain so concurrent mutations do not lose updates
- **AND** the change is persisted to `data/state/users.json`

### Requirement: update_user Field-Level Permission Gating

The system SHALL enforce per-field write permissions on `update_user`, resolved from the calling Slack user's identity and role: `display_name` SHALL be writable only by the user themselves or an admin-or-higher caller; `github.username` and the `other_names` operations SHALL be writable by ANY user; plugin namespace data SHALL NOT be writable by anyone. A call carrying any unauthorized field SHALL be rejected whole, applying NO field.

#### Scenario: Open fields can be corrected by whoever notices

- **WHEN** any user, of any role, edits `github.username` or uses the `other_names` operations (`add_other_names` / `remove_other_names`) on another user's record
- **THEN** the edit is allowed, so a wrong attribution or a helpful alias can be added or corrected by whoever notices

#### Scenario: User updates their own display name

- **WHEN** a non-admin user calls `update_user` to set `display_name` on their own `user_id`
- **THEN** the update is allowed

#### Scenario: Admin updates another user's display name

- **WHEN** an admin-or-higher caller sets `display_name` on a different user's `user_id`
- **THEN** the update is allowed

#### Scenario: Non-admin cannot change another user's display name

- **WHEN** a non-admin user calls `update_user` to set `display_name` on a different user's `user_id`
- **THEN** the tool rejects the `display_name` write with a clear permission error
- **AND** does not silently drop the field

#### Scenario: Anyone can set any user's github username

- **WHEN** any user (including a non-admin) calls `update_user` to set `github.username` on a different user's `user_id`
- **THEN** the update is allowed

#### Scenario: Anyone can add alternate names to any user

- **WHEN** any user (including a non-admin) calls `update_user` with `add_other_names` or `remove_other_names` for a different user's `user_id`
- **THEN** the update is allowed

#### Scenario: Multi-field call is rejected atomically when one field is unauthorized

- **WHEN** a non-admin caller calls `update_user` with both `display_name` (for a different user, unauthorized) and `add_other_names` (authorized) in one call
- **THEN** the entire call is rejected with a permission error naming `display_name`
- **AND** neither field is applied — the record is left unchanged


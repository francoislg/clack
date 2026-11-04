# Tasks

## 1. Modal state and submission

- [x] 1.1 Extend the permissions metadata zod schema in `src/slack/connectionPermissionsModal.ts` with optional `open` (feature id or null, default null) and `pending` (permission id → `{ useDefault: true }` or `{ value }`, default `{}`); verify in `connectionPermissionsModal.test.ts` that old `{ provider, opened }` metadata still parses and malformed `pending` entries are dropped
- [x] 1.2 Add a pure function that reads one feature's inputs from `state.values` into `pending` entries (reusing the submission reader) and a merge that resolves each permission as open-feature input → pending → unchanged; verify with unit tests covering each source and the "never shown, stays unchanged" case
- [x] 1.3 Change `parsePermissionsSubmission` to take the resolved per-row values so a missing input no longer means "use default"; report a hidden feature's validation error on the first input block, naming the feature (new `t()` key, EN + FR); verify the existing submission tests still pass and new tests cover a hidden-feature edit being saved and a hidden-feature error

## 2. Modal layout

- [x] 2.1 Rebuild `buildPermissionsModal` to take the open feature and pending edits: per feature a divider (not before the first), a header section with a Show / Hide button (`connection_permissions_toggle`, value = feature id), then either the inputs (initial values from pending, else stored) or a context summary of current values (pending, else stored, else default); the header text carries an italic "Customized" marker when any of the feature's permissions has a stored value, shown or not; move "DMs: always allowed" into the checkboxes' `hint`; add the Show, Hide, Customized and summary strings to `en.ts` / `fr.ts`; verify with unit tests on the built blocks and the i18n parity test
- [x] 2.2 Pick the initial open feature (first with a stored value, else none) and keep `private_metadata` under 3000 characters by dropping `pending` entries of non-open features with a logged warning; verify with unit tests for both rules

## 3. Toggle handler

- [x] 3.1 Register a `connection_permissions_toggle` block action in `src/slack/handlers/connectionPermissions.ts`: ack, read the metadata and the open feature's inputs from `body.view.state.values`, compute the next `open`, and call `views.update` with `view_id` and `hash`; log and ignore `hash_conflict`; verify in `connectionPermissions.test.ts` with the Slack client mock that switching, closing, and a hash conflict behave as specified
- [x] 3.2 Make the view submission handler merge `pending` with the submitted inputs before diffing against `opened`; verify handler tests for a save after switching features and for a feature never shown
- [x] 3.3 In the `ACTION_CONNECTIONS_PERMISSIONS` handler (same file), pass the initial open feature from 2.2 into `buildPermissionsModal` when calling `client.views.open`; verify a handler test that the opened view shows the first customized feature

## 4. Docs and verification

- [x] 4.1 Update the Manage permissions descriptions in `docs/plugin-connections.md` and `docs/user-connections.md` (one feature shown at a time, summaries, Show / Hide); `docs/user-connections.md` carries another session's uncommitted edits, so stage only this change's hunks; verify the docs read correctly
- [x] 4.2 Run `npm run check` and verify it passes
- [x] 4.3 Run `openspec validate connection-permission-containers --strict` and verify it passes

## Workflow follow-up

- Live-check on Slack once deployed: open Manage permissions for Google, switch features, edit a hidden feature, save, and confirm the stored values in `data/state/connection-permissions.json`. Archive with `/opsx:archive` in the same commit as the implementation.

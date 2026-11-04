# Proposal

## Why

The Manage permissions modal lists every feature of a provider one after another, each with a bold label and four inputs. With Google's four features that makes sixteen inputs and no visible boundary between features, so it is hard to tell which input belongs to which feature, or which features differ from their defaults. Slack's collapsible `container` block would fix this, but it is not supported in modals: Block Kit Builder renders it in messages and Home tabs and fails in a modal.

## What Changes

- The modal shows one feature's inputs at a time. Every feature gets a header row with its label and a Show / Hide button; a divider separates features.
- A feature that is not shown displays a one-line summary of its current values (for example "Where: DMs (default) · Minimum role: Everyone (default)"). Every feature with a stored value, shown or not, carries a "Customized" marker in its header.
- When the modal opens, the first customized feature is shown; with none customized, every feature is collapsed.
- Clicking Show on a feature hides the one that is open and redraws the modal with `views.update`. Edits made to the hidden feature are kept and reapplied when it is shown again, and saved on submit.
- Submitting saves the edits of every feature the admin changed, whether it is shown or not. A feature the admin never opened stays unchanged; a hidden feature is never read as "use default".
- The "DMs: always allowed" note becomes the hint of the place checkboxes instead of its own block.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `connection-permissions`: the Admin Manage permissions modal requirement changes from listing every feature's inputs to showing one feature at a time with summaries, and the saving requirement covers edits made to features that are no longer shown.

## Impact

- `src/slack/connectionPermissionsModal.ts`: modal build (header rows, summaries, one open feature), private metadata (open feature, pending edits), submission parsing over pending edits.
- `src/slack/handlers/connectionPermissions.ts`: a new block action for the Show / Hide button that reads the current view state and calls `views.update` with the view's `hash`; the submission handler merges pending edits.
- `src/i18n/strings/en.ts` / `fr.ts`: Show, Hide, customized marker, summary line.
- Tests next to both files; docs that describe the modal (`docs/plugin-connections.md`, `docs/user-connections.md`).
- No change to stored permission values, their schema, or how they are evaluated.

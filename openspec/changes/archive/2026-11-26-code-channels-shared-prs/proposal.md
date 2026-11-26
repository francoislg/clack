# Proposal

## Why

Clack is moving to one code channel per PR, shared between the devs who open them and the idler, which continues them overnight. Today the idler can already reach a dev's channel, because Clack opens every PR under the same GitHub identity. But that path has gaps:

- a plugin's request joins the dev's live run instead of waiting its turn;
- a plugin requester renders as a broken `<@plugin:idler>` mention;
- a forwarded run never reports its outcome back to the idler;
- `ensure_pr` rewrites a human's PR title and description;
- a channel opened on an existing PR has no PR link until its first push.

There is also no single place that lists what Clack has open.

## What Changes

- **Requester on each channel:** each code channel records its requester and whether it is private, both as optional registry fields.
- **Plugin requests in an open channel:**
  - A request from a plugin (`plugin:<name>`) forwarded into an open code channel never joins a live run. A live or busy worker answers it with a new `busy` outcome.
  - Otherwise it starts an update run and reports `started`, then how the run ended, to the plugin's change-outcome listener, as a change the plugin opened would.
- **No mentions for a plugin requester:** every code-channel message that names a requester renders a plugin requester as plain text (the plugin's name) and never @mentions anyone. The idler's updates in a channel tag no one.
- **Idler:**
  - It works a PR whose code channel a dev opened exactly as it works its own, through that channel's worker.
  - When a fire acts on a unit whose branch has an open code channel and starts no run there, it posts a one-line update in that channel. A run the idler starts already posts its own start message.
  - A new SDK member, `sdk.findOpenCodeChannel(repo, branch)`, backs an idler ledger tool that finds that channel.
  - It records a `change_busy` activity entry and retries the unit on a later fire instead of grooming it.
- **`ensure_pr` on an existing PR:** it updates the title and description only when Clack's own GitHub identity opened the PR. A PR a person opened keeps its text.
- **PR link at open:** a code channel opened for an existing branch (`continue_existing_pr`) looks up the branch's open PR at once. It stores the PR on the channel and on the change, so the PR link, `/record` and the completion monitor work before the first push.
- **Home Tab:** a new "Open code channels" section, for devs and above, lists every open code channel with its repo, branch and PR link. A private channel is listed only to its requester.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `code-channels`:
  - each channel records its requester and privacy;
  - a plugin request never joins a live run, and its forwarded runs report their outcomes;
  - a plugin requester renders without a mention;
  - a channel opened for an existing branch takes its open PR at once.
- `idler-plugin`:
  - the idler works dev-opened code channels as its own;
  - it posts quiet channel updates;
  - it handles the `change_busy` outcome;
  - it gains the code-channel lookup tool.
- `worker-tools`: `ensure_pr` keeps the title and description of a PR it did not open.
- `home-tab`: an "Open code channels" section.

## Impact

- **Core:**
  - `src/codeChannels/registry.ts`, `open.ts`, `start.ts`, `run.ts`, `commands.ts`, `contextActions.ts`
  - `src/changeOutcomeListeners.ts` (`busy` status)
  - `src/tools/worker/ensurePR.ts`
  - `src/slack/homeTab.ts`, plus a new `src/slack/codeChannelsHomeTab.ts`
  - i18n `en.ts`/`fr.ts`
- **SDK:** `src/plugins-sdk/sdk.ts` and `internal/factory.ts` (`findOpenCodeChannel`, the `busy` outcome status).
- **Idler:** `activity.ts`, `changeOutcomes.ts`, the ledger tool group, the `work.ts` prompt, and `docs/idler-plugin.md`.
- **Slack:** no new scopes or events; no manifest re-upload.

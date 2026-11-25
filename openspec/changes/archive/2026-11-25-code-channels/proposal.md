# Proposal

## Why

A change run lives in the thread that asked for it. Its progress, its PR and its follow-ups sit under that thread, and every follow-up goes through a proposal and a button. Slack code channels (`agents.conversations.*`) give each piece of agent work its own channel, with a status, a context bar and diff and plan views. That fits a different model: a dedicated channel where people talk to the change directly. A live test on our workspace showed that each of the calls it needs works with the `code_channels:manage` scope, and so does top-level streaming.

## What Changes

- With `codeChannels.enabled`, accepting a change opens one Slack code channel for its branch, and the branch's work happens there until the PR merges or closes. Idler (night-shift) changes get one too.
- **The channel is one worker.** The branch has a single worker session for the channel's lifetime. The worktree is re-acquired when an idle release detached it.
- **Clack in the channel triages each message.** Every human message in the channel, with no @mention, is a turn for Clack. It answers questions itself, progress included, from the channel, the diff and a progress read of the worker. It forwards change requests to the worker with a new `forward_to_worker` tool. If the worker is running, the request joins the live run without interrupting it. If the worker is idle, the request starts an update run.
- Only dev+ messages can be forwarded. Anyone below dev gets answers only.
- Merging and closing the PR still go through a confirm button.
- **No progress card.** The channel status (`processing`, `active`, `suspended`, `closed`) shows whether it's working. Worker milestones post top-level. Clack answers in a thread on the message it answers.
- The context bar shows the repo and the branch. Once the PR exists, it adds the PR link and two actions: **Rebase** and **Read reviews**. Each is forwarded to the worker. Views: a live diff against the base branch, the plan, and the PR.
- The channel's origin is the message the action happened on, and privacy follows the origin (`codeChannels.privacy`: `"origin"`, the default, or `"private"`). People join from the card Slack puts on the origin. Clack never invites anyone, so no invite scope is needed.
- The origin thread gets only the final outcome from Clack. Slack itself marks the origin message with the session and a channel card.
- When the channel can't be created, the change runs in its thread as it does without the feature.
- The manifest subscribes to `message.session`. `PluginChangeOutcome` gains `codeChannelId`, and the idler's morning summary links each change's channel.
- Slack's built-in code-channel features are used:
  - the Stop button stops the worker;
  - the summary message points at the latest run result, and the PR is the channel's agent resource;
  - agent slash commands `/progress`, `/rebase`, `/reviews`, `/merge` and `/close`;
  - the plan as a canvas people can comment on, whose comments reach the worker and which the worker can rewrite;
  - a plan-steps view with "Do next" and "Skip" buttons.

  The manifest requests `canvases:write` with code channels on.
- Out of scope: tester runs ("test this PR"), which keep running in their thread while their placement is decided.

## Capabilities

### New Capabilities

- `code-channels`: one Slack code channel per change branch, run as one worker. Covers creation and its fallback, origin and privacy, front-turn triage and forwarding, the worker's lifetime, status, context bar and actions, views, the origin-thread outcome, and archiving.

### Modified Capabilities

- `idler-plugin`: the morning summary links the code channel of each change it reports.

## Impact

- Config and manifest: `codeChannels.privacy` (fail-fast zod) and the `message.session` and `code_channel_action` events. `codeChannels.enabled`, `features.code_channels` and `code_channels:manage` already exist uncommitted on `main`.
- New module `src/codeChannels/`:
  - a registry (`data/state/code-channels.json`, graceful zod) and a Slack adapter;
  - channel creation, status and views;
  - the front-turn route and the `forward_to_worker`, `confirm_pr_action` and worker-progress tools;
  - the `code_channel_action` listener.
- Changes Workflow:
  - `changeAction.ts` and `autoExecute.ts` open the channel at Accept;
  - `execution.ts` / `workflow.ts` run the worker for a channel, with milestones top-level and no progress card;
  - `monitor.ts` archives the channel;
  - `changeThreadActions.ts`'s existing `clack_merge` / `clack_close` handlers run the confirmed merge or close, which a new `confirm_pr_action` tool stages; `src/slack/blocks.ts` exports the button-value encoder it uses;
  - `src/slack/agentSessionStatus.ts` gains channel-level status (no `thread_ts`).
- Plugin SDK: `PluginChangeOutcome.codeChannelId`. Idler: `changeOutcomes.ts` and the summary prompt.
- i18n: the kickoff message, the origin-thread outcome, refusal and fallback notices, and the confirm buttons (`en.ts`, `fr.ts`).
- Docs: a new `docs/code-channels.md`, plus `docs/changes-workflow.md`, `docs/tools.md` and `docs/idler-plugin.md`.

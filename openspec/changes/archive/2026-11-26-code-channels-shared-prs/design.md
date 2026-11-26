# Design

## Context

The parts this change builds on:

- **Opening and forwarding:**
  - `startInCodeChannel` (`src/codeChannels/start.ts`) opens a code channel for an accepted change. When the branch already has one, it forwards the request through `forwardToCodeChannelWorker` (`src/codeChannels/run.ts`). That function joins a live run (`handle.sendUpdate`), returns `busy` for a busy status, or starts an update run in the background.
  - Only the open path calls `notifyChangeOutcome`. The forward path never does, so a plugin never learns how a forwarded run ended.
- **Requester rendering:** `codeChannels.forwarded_request`, `run_started_command`, `record_started` and `done_started` all render `<@{user}>`, so a plugin requester shows as `<@plugin:idler>`.
- **The registry** (`codeChannelEntryZod`) keeps neither the requester nor the privacy. `openCodeChannel` computes `isPrivate` and throws it away.
- **`ensure_pr`** rewrites an existing PR's title and body (`src/tools/worker/ensurePR.ts:131`).
- **The PR link:** `setPrStage` (`src/codeChannels/views.ts`) sets the channel's agent resource and `prUrl`, but only after a run returns a PR.
- **The idler** is plugin code and may only reach core through `ClackSdk`. It learns of changes through `sdk.onChangeOutcome`. Its work prompt grooms a unit on `change_refused`, and won't re-stage while a staged change has no outcome yet.
- **The Home Tab** is close to Slack's 100-block ceiling, so new sections must stay small.

## Goals / Non-Goals

**Goals:**

- One code channel per PR, where the dev and the idler take turns safely.
- The idler hears every outcome of its forwarded requests.
- No mentions from plugin activity.
- A person's PR text is preserved.
- A Home Tab index of open channels.

**Non-Goals:**

- Inviting anyone to a channel.
- Changing who may forward a human request.
- Listing archived channels.
- Locking a branch against a dev while the idler's run is live: a dev's message still joins that run, as today.

## Decisions

1. **Registry fields `requesterId?` and `isPrivate?`**, written by `openCodeChannel`.
   - The reader stays permissive.
   - A missing `isPrivate` is backfilled once at boot from `conversations.info` for open channels, in the same pass that registers the commands again. A failed lookup leaves it missing, which reads as private.
   - The requester stays unknown for old channels.
   - Alternative considered: read privacy from Slack on every Home Tab render. Rejected, because it costs one call per channel per render.

2. **Plugin requests are identified by the `plugin:` prefix**, the convention `notifyChangeOutcome` already uses. The check `isPluginSystemActor` in `src/changes/workflow.ts` moves to the change-outcome listeners as `isPluginRequester(id)`, and `workflow.ts` imports it from there.
   - In `forwardToCodeChannelWorker`, a plugin requester never takes the `handle.sendUpdate` branch: a live handle returns `busy`.
   - `forwardToOpenChannel` maps the forward outcome to a plugin notification:
     - `busy` and `recording` become the new `busy` status;
     - `no_change` becomes `refused`;
     - `started_update` becomes `started` with the channel id.
   - A plugin request that starts no run posts nothing in the channel. A started update run posts only its own start message.
   - The update run's end reports `succeeded` (with the PR URL) or `failed`. `runCodeChannelFollowUp` returns the follow-up's result, and the forward's background task calls `notifyChangeOutcome` with it. `notifyChangeOutcome` only reaches plugin listeners, so human requesters are unaffected.

3. **Requester rendering**
   - A `requesterLabel(id)` returns `<@U…>` for a user and the plugin's name for `plugin:<name>`.
   - The six strings that name a requester (`kickoff`, `kickoff_no_link`, `forwarded_request`, `run_started_command`, `record_started`, `done_started`) take `{who}` in place of `<@{user}>`, in both `en.ts` and `fr.ts`.
   - A plugin's update run uses `"{who} asked for: {request}"`, with the plugin's name, as its start message.
   - The plugin name is the raw id suffix, for example `idler`. No new display-name registry.

4. **`ensure_pr` ownership**
   - Before `pulls.update`, compare the existing PR's author login with Clack's own GitHub identity. That identity is the `viewer { login }` query and `isFromClack` comparison that `read_pr_feedback` already uses (`src/tools/worker/readPrFeedback.ts`), extracted into a shared helper.
   - On a mismatch, or if the viewer login can't be fetched, skip the update and add `description_kept: true` and a note to the result. Leaving a PR alone is the safe failure.

5. **PR at open**
   - When the intent has `resumeRemoteBranch`, `startInCodeChannel` looks up the branch's open PR with the same `pulls.list({ head, state: "open" })` query `ensure_pr` uses, from a small helper in `src/codeChannels/`. This happens after the channel opens and before `runCodeChannelStart`.
   - On a hit, it calls `setPrStage`, and passes `prUrl` through `ChangePlan` so the active change starts with it.
   - A lookup error is logged and ignored.

6. **Idler**
   - **SDK and tool:** a new SDK member, `findOpenCodeChannel(repo, branch): Promise<{ channelId: string } | null>`, wired in `internal/factory.ts`, returns `null` with code channels off. A `find_code_channel` tool in the cron-only `idler:ledger` group exposes it.
   - **Busy outcome:** `PluginChangeOutcome.status` gains `busy`, which maps to the activity kind `change_busy`. That kind is kept out of `CHANGE_OUTCOME_KINDS` and the summary.
   - **Work prompt:** it says that `change_busy` means "try again on a later fire", never groom. It says to call `find_code_channel` for the selected unit's branch, and to post a one-line, mention-free update with `deliver_to` that channel, when the fire acts on the unit without staging a change.
   - Alternative considered: have core post the idler's updates. Rejected, because only the idler knows what it did on a review or triage fire.

7. **Home Tab**
   - A new `src/slack/codeChannelsHomeTab.ts` builds one `section` block: a header line, then one line per channel (`<#C…> · repo · branch · <PR|PR>`).
   - It is capped at 15 lines and 2,900 characters, with "and N more" past the cap.
   - It is shown to devs and above, after the Workers section.
   - Each channel is filtered by `isPrivate === false || requesterId === viewer`, so a channel with no recorded privacy is hidden.

## Risks / Trade-offs

- **Old channels:**
  - Until the boot backfill runs (or if it fails), an old channel reads as private and is hidden from the Home Tab.
  - Its requester is unknown, so even its creator can't see it. Accepted: old channels are few and archive soon.
- **Busy retries:** a busy dev channel makes the idler retry a unit every fire. This costs one cheap fire each time, and the breaker already bounds empty fires.
- **Dev joining the idler's run:** a dev's message while the idler's run is live joins that run. This is intended: the dev can steer it.
- **Viewer lookup:** the viewer lookup adds one GitHub call per `ensure_pr` on an existing PR. If it fails, `ensure_pr` leaves the PR's text alone. That is safe, but the description isn't refreshed on that run.
- **Plugin-opened private channels:** a code channel the idler opens records `plugin:idler` as its requester, so if it is private no one sees it on the Home Tab. The idler runs from a public channel, so its channels are public today.

## 1. Settle the change status and the channel's PR

- [x] 1.1 In `startChangeWorkflow`'s success-with-PR branch (`src/changes/workflow.ts`), set the change to `pr_created` before returning; unit tests in `workflow.test.ts` for a run on an existing PR without `ensure_pr` and for a run that opens the PR
- [x] 1.2 Confirm `runInChannel` (`src/codeChannels/run.ts`) sets the PR stage from the active change when a failed run already opened the PR, and `requestRecording` (`src/codeChannels/record.ts`) accepts the active change's PR; cover both in `run.test.ts` and `record.test.ts`

## 2. The open_code_channel tool

- [x] 2.1 Add a staged intent type for opening a channel (`src/tools/types.ts`) with its subject (`pr`, `branch` or `idea`), repo, branch, description and optional plan
- [x] 2.2 Add `src/tools/actions/openCodeChannel.ts`: validate the subject (open PR to head branch, remote branch exists, idea branch on the `clack/{type}/{name}` convention, protected branches refused), report an already-open channel instead of staging, stage the intent; unit tests for each refusal, the open-channel report and the staged intent
- [x] 2.3 Register the tool where `propose_change` is offered (`src/tools/server.ts`), only with `codeChannels.enabled` and for dev+ with write access; put both tool descriptions on the split (a task goes through `propose_change`, a place with no task through `open_code_channel`); keep `servedToolSchemas.integration.test.ts` passing and check the inline budget
- [x] 2.4 Render the staged intent as an Open channel button in `submit_response`, with EN and FR strings in `src/i18n/strings/`

## 3. Opening without a run

- [x] 3.1 Add `openCodeChannelOnly` to `src/codeChannels/start.ts`: share the find-or-open chain and PR lookup with `startInCodeChannel`, set the PR stage, plan canvas and an `active` status, and start no run; unit tests for the PR, branch and idea subjects and for a branch whose channel is already open
- [x] 3.2 Route the new intent in `src/slack/handlers/changeAction.ts` to `openCodeChannelOnly`, with the same role and repo checks as Accept; tests for the click and for a refused clicker
- [x] 3.3 Kickoff text for a channel without a session: what it is for, its branch and PR, and how to start work (EN and FR)

## 4. Starting work

- [x] 4.1 Add a `start` command and a Start work bar action in `src/codeChannels/commands.ts`: forward gate, launch claim, then `startFreshInCodeChannel` with the command text or the plan canvas, and a private prompt when neither exists; tests for each case, the refusal and two concurrent starts
- [x] 4.2 Choose the bar from session and PR state in `src/codeChannels/views.ts` and its callers (no session and no PR: Start work; no session with a PR: today's PR actions); tests in `views.test.ts` and `run.test.ts`
- [x] 4.3 `/progress` and `code_channel_progress` report "no work session" for a channel without one (`src/codeChannels/progressText.ts`); tests

## 5. Releasing a session

- [x] 5.1 Add a `release` command: dev+ with write access, refused while a run, recording or launch is live, refused on dirty tracked files or commits not on the remote branch (named in the refusal); otherwise complete the change, release the worker without archiving, set the no-session bar and post a line; unit tests for each outcome with the git and pool boundaries mocked
- [x] 5.2 Register `start` and `release` in the per-channel command set and in `reregisterOpenCodeChannelCommands`; update `commands.test.ts`

## 6. Monitor channels without a session

- [x] 6.1 In the completion monitor (`src/changes/monitor.ts`), check open code channels with a recorded PR and no live or persisted change (or a `completed` one), and archive them as `merged` or `closed` through the existing archive claim; tests for merged, closed, still open, and no PR

## 7. Docs and validation

- [x] 7.1 Update `docs/code-channels.md` (opening without work, Start work, `/start`, `/release`, the bar by state) and the code-channels line in `CLAUDE.md` if it changes
- [x] 7.2 Run `npm run check`
- [x] 7.3 Run `openspec validate open-code-channels-without-work --strict`

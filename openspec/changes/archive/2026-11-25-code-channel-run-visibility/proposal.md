# Proposal

## Why

The first real recording showed several gaps.
- **No live progress:** a code channel shows a run only through the channel status. The tool calls are recorded, and Clack shows them only when someone asks, through `code_channel_progress`.
- **Clips in the wrong place:** a recording's clips landed in the thread of the first work session's kickoff message, not where the change is discussed.
- **Feedback on one clip loses its context:** a reply under a clip reaches Clack without the clip's description.
- **A running recording reads as idle:** `/progress` reports "The worker is idle" during a recording.
- **A recording leaves no record:** nothing on disk points to a recording, so it can't be found again for debugging.

## What Changes

- **Run threads with the task card.**
  - Every worker run and recording in a code channel posts a top-level start message naming who asked and what for.
  - Its task card (the same card thread workers use) streams in that message's thread and stays current past Slack's stream limit.
  - Milestones and the end-of-run result stay top-level, as they are for runs. A request that joins a live run updates the same card.
- **Recording delivery switch.**
  - `codeChannels.recordingDelivery` is `"channel"` by default: the clips and the result post top-level, so each clip gets its own feedback thread.
  - With `"thread"`, they post in the recording's start-message thread.
  - Either way, a recording never posts into another run's thread.
- **Context for thread replies.** A reply in a code-channel thread carries the thread's parent message (its text and file titles) into the turn, so feedback under a clip comes with the clip's description.
- **Recording-aware progress.** While a recording runs, `/progress` and Clack's progress tool report the recording: its focus, how long it has run, and its recent steps.
- **Tester runs keep their own record.**
  - Every tester run, recording or not, saves a record under its branch's session folder. It holds:
    - its session ids;
    - who asked and the focus;
    - its status and times;
    - its clips;
    - its result.
  - It has a log of its own, apart from the change's.
  - `scripts/gce-fetch-session.sh` finds the record from a clip's or the start message's permalink.

- **Plan steps removed.** New code channels get no plan-steps view, because it carries no step state and shows "Do next" and "Skip" on finished steps. The plan canvas stays, and the worker is told to rewrite it when the plan it follows changes.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `code-channels`:
  - worker output in a code channel: a start message with the task card in its thread replaces "no live progress card";
  - every human message is a turn: a thread reply's turn carries the parent message;
  - plan canvas: the worker is told to keep it current;
  - interactive plan steps: removed.
- `code-channel-recording`:
  - recording delivery: the `recordingDelivery` switch and its `"channel"` default, never the kickoff thread;
  - progress shows a running recording.
- `tester-mode`: tester runs keep their own saved record and log.

## Impact

- `src/codeChannels/`:
  - `run.ts`: start message, streamer and sink together, delivery mode, requester threading;
  - `frontRoute.ts`: the parent-message context;
  - `commands.ts` and `progressText.ts`: progress during a recording;
  - `open.ts` and `planSteps.ts`: no plan-steps view.
- `src/streaming/createStreamer.ts`: a transport override.
- `src/slack/handlers/changeThreadActions.ts`: passes the clicking user to code-channel runs.
- `src/tools/codeChannel/codeChannelProgress.ts`.
- `src/tools/worker/reportStatus.ts` and `recordAndUpload.ts`: whether a post goes top-level comes from the run's context rather than from "is this a code channel"; `updatePlan.ts`: canvas only, with a description that asks for updates.
- `src/changes/`:
  - `types.ts`: a request flag for top-level delivery;
  - `execution.ts` and `workflow.ts`: the worker context and tester-run logging;
  - `activeState.ts` and `persistence.ts`: tester-run records and logs.
- `src/configSchemas.ts`: `codeChannels.recordingDelivery` (fail-fast).
- `scripts/gce-fetch-session.sh`.
- i18n strings (EN/FR) for the start messages and progress lines.
- Docs: `docs/code-channels.md`, `docs/changes-workflow.md`, `CLAUDE.md`.
- Slack: no new scope or event.

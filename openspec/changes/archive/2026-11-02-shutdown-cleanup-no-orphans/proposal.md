# Proposal

## Why

A deploy restarted Clack in the middle of a tester run. The run died with no word in its Slack thread, its MySQL and Redis service containers kept running with no owner, and the user's later stop emoji looked ignored because nothing was left to stop. The graceful drain waits only for a run's Claude handle and then exits. The workflow's own cleanup (service teardown, worker release, the result post) never gets to run, and a process that is killed outright runs no cleanup at all.

## What Changes

- **Shutdown waits for cleanup, not just for the run.** Every change or tester workflow registers its full lifecycle, through to its result post, as tracked shutdown work. After the in-flight runs settle, or after stragglers are stopped, the drain waits for that tracked work before teardown and exit. A slice of the grace budget is reserved for this, so the deploy's `docker stop -t` (equal to the grace budget) does not SIGKILL the process mid-cleanup.
- **A run stopped by shutdown says so.** When the drain stops a straggler change or tester run, its thread gets a localized "interrupted by a restart" result instead of a generic failure.
- **Boot reconciles what a hard kill left behind.**
  - Any `clack-svc-*` tester service container found at boot is removed, since no run is live at boot.
  - Every worker or tester session that restore marks `failed` (interrupted without a PR) gets a localized "interrupted by a restart" notice in its thread, posted once Slack connects.
- **A stop that finds nothing tells the user.** When a stop reaction or inline stop emoji finds no running query, worker or queued change in the thread, the person who sent it gets an ephemeral, localized "nothing was running here" notice. The thread is still disengaged.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `graceful-shutdown`: the drain also waits for tracked workflow cleanup (within a reserved slice of the grace budget), and a straggler stopped by shutdown reports "interrupted by a restart".
- `worker-session-restore`: a session marked failed at startup gets an "interrupted by a restart" notice in its thread.
- `tester-services`: boot removes every orphaned `clack-svc-*` container.
- `slack-reaction-trigger`: a stop reaction that finds no in-flight work posts an ephemeral notice to the reactor.
- `slack-message-trigger`: an inline stop emoji that finds no in-flight work posts an ephemeral notice to the sender, instead of no reply at all.

## Impact

- `src/shutdown.ts` (tracked shutdown work, cleanup reserve), `src/index.ts` (drain wiring)
- `src/slack/handlers/changeAction.ts`, `changeThreadActions.ts`, `spinoffSiblings.ts` (register workflow lifecycles), `src/changes/workflow.ts` (straggler-interruption result)
- `src/changes/restore.ts` (collect sessions marked failed), boot path in `src/index.ts` (post their notices after Slack connects)
- `src/tester/services.ts` (list and remove every `clack-svc-*` container), boot path
- `src/slack/stopPipeline.ts` and the stop call sites (reaction, classic/agent DM, assistant, mention, auto-respond)
- `src/i18n/strings/en.ts`, `fr.ts`: new keys
- No config, scope or manifest change. Deploy scripts unchanged.

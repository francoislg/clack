# Proposal

## Why

In a code channel, every human message runs a full Clack turn that must reply: the turn has no `skip_response` and the prompt says every message is addressed to Clack. When people talk to each other in the channel ("@colleague can you look at this?", "video should be coming soon", "ok, I'll check it after the release"), Clack answers each message and drowns the conversation.

## What Changes

- A message in a code channel that does not @mention Clack first goes through a pre-analysis classifier, the same gate auto-respond uses, which decides whether the message is meant for Clack. Only a "respond" verdict starts a turn.
- A message that @mentions Clack skips the classifier and is always a turn.
- While Clack is already answering in that thread, the classifier uses the active-run variant (append or skip).
- The classifier sees the recent thread or channel messages, the change's branch and description, and a code-channel context that treats messages aimed at another person as side-talk, whoever wrote them.
- A classifier failure lets the message through as a turn (fail open), unlike auto-respond threads.
- New boot config `codeChannels.attention`: `"always"` (no gate, every message is a turn), `"high"` or `"medium"` (the classifier's lean). Default `"medium"`.
- The thread's working indicator shows while the classifier runs.
- The verdict that led to a turn is recorded on the turn, as auto-respond does.
- The code-channel prompt no longer tells Claude that every message is addressed to it.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `code-channels`: the configuration requirement gains `attention`, and "Every human message is a turn for Clack" becomes a gated rule: a mention is always a turn, any other message is a turn only on a respond verdict (or with `attention: "always"`, or when the classifier fails).

## Impact

- `src/codeChannels/replyGate.ts` (new): the gate's logic.
- `src/codeChannels/frontRoute.ts`: calls the gate before `processMessage`.
- `src/claude/preAnalysis.ts`: the classifier reports a failure distinctly so code channels can fail open; auto-respond keeps failing closed.
- `src/slack/handlers/autoRespond.ts`: its history and mention-resolution helpers move to a shared module used by both callers.
- `src/configSchemas.ts`: `codeChannels.attention`.
- `src/claude/promptBuilder.ts`: the code-channel section.
- `docs/code-channels.md` and the code-channels paragraph of `CLAUDE.md`.
- One extra classifier call (the `claudeCode.preAnalysisModel` model) per unmentioned code-channel message when the gate is on.

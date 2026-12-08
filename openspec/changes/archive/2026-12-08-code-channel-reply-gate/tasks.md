# Tasks

## 1. Config

- [x] 1.1 Add `attention: "always" | "high" | "medium"` to `codeChannelsZod` (`src/configSchemas.ts`) with a fail-fast error naming `codeChannels.attention`, and a reader that defaults it to `"medium"`. Add the matching admin config-schema entry if `src/tools/admin/configSchema.ts` lists `codeChannels` fields. Verify: schema tests cover a valid value, an invalid value (error names `codeChannels.attention`) and the absent default.

## 2. Shared pre-analysis pieces

- [x] 2.1 Move `enrichForPreAnalysis`, `fetchEnrichedContext`, `resolveAnalysisText` and their types from `src/slack/handlers/autoRespond.ts` to `src/slack/preAnalysisEnrichment.ts`; update `autoRespond.ts` to import them directly (no re-export). Add `src/slack/preAnalysisEnrichment.test.ts` for mention resolution, bot authorship, fetch failure (`historyUnavailable`) and image-only text. Verify: `npm run test:related -- src/slack/preAnalysisEnrichment.ts src/slack/handlers/autoRespond.ts` passes.
- [x] 2.2 In `src/claude/preAnalysis.ts`, extract the body of `runPreAnalysis` into `classifyThreadMessage` returning `"respond" | "skip" | "stop" | "failed"`; `runPreAnalysis` maps `"failed"` to `"skip"`. Verify: `preAnalysis` tests assert `classifyThreadMessage` returns `"failed"` on a thrown, empty or unsuccessful classifier call, and `runPreAnalysis` still returns `"skip"` for them.

## 3. Reply gate

- [x] 3.1 Create `src/codeChannels/replyGate.ts` with injected deps (classifiers, active-run lookup, working hold, shared context, config, front-session read via `getSession(entry.frontSessionId)`, whose trigger text is the original request): mention or `attention: "always"` → turn with no verdict; live run in the thread → `runActiveRunPreAnalysis` (append → turn `active-run-append`, skip → null); otherwise `classifyThreadMessage` at the configured level with the code-channel context (repo, branch, original request when readable, side-talk rule) and thread or channel history → respond → turn `respond`, failed → turn `failed-open`, skip → null. Hold the working indicator during classification and release it on null; log each verdict with the message link. Add `src/codeChannels/replyGate.test.ts` covering each branch, the hold release on skip and on a thrown dependency, and that the context names repo and branch. Verify: `npm run test:related -- src/codeChannels/replyGate.ts` passes.
- [x] 3.2 Wire the gate into `handleCodeChannelMessage` (`src/codeChannels/frontRoute.ts`) after the access check and parent fetch: on null post nothing; on a turn pass `preAnalysis` to `processMessage` and release the hold once it returns. Extend `src/codeChannels/frontRoute.test.ts`: a skip verdict calls no `processMessage`, a turn verdict passes `preAnalysis`, a user without read access gets the refusal with no gate call. Verify: `npm run test:related -- src/codeChannels/frontRoute.ts` passes.

## 4. Prompt and docs

- [x] 4.1 Replace "Every message here is addressed to you." in `codeChannelSection` (`src/claude/promptBuilder.ts`) with a line saying the message reached Clack because it is meant for it (mentioned, or judged so). Update the `promptBuilder` test asserting the section. Verify: `npm run test:related -- src/claude/promptBuilder.ts` passes.
- [x] 4.2 Update `docs/code-channels.md` ("Clack triages every human message") and the code-channels line in `CLAUDE.md` ("Every human message there is a Clack turn") to describe the gate and `codeChannels.attention`. Verify: both files describe the gate in present tense.

## 5. Verification

- [x] 5.1 Run `npm run check`; it passes.
- [x] 5.2 Run `openspec validate code-channel-reply-gate --strict`; it passes.

## Workflow follow-up

- Live check after deploy: in an open code channel, a message addressed to a colleague gets no reply, a question about the change gets one, and an @mention always does.
- Archive with `/opsx:archive` in the same commit as the implementation.

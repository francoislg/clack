# Tasks

## 1. Sidecar output on the shared volume

- [x] 1.1 Add `"outputDir": "/recordings/screenshots"` at the top level of `docker/clack-playwright/config.json` (beside `browser`), and update the recordings comment in `docker-compose.tester.yml` to say screenshots land there too. Verify the file is valid JSON (`node -e 'JSON.parse(require("fs").readFileSync("docker/clack-playwright/config.json","utf8"))'`), and that `scripts/gce-deploy.sh` needs no change (it ships the same file and restarts the sidecar when the content changes).

## 2. Shared tester delivery helpers

- [x] 2.1 Extract the Slack destination rule (`channel_id` plus `thread_ts` unless `ctx.topLevel`) and the title slug / unique filename logic from `src/tools/worker/recordAndUpload.ts` into `src/tools/worker/testerDelivery.ts`, generalized over the file extension. Update `recordAndUpload.ts` to import them (no re-export). Add `testerDelivery.test.ts`, and keep `recordAndUpload.test.ts` green (`npm run test:related -- src/tools/worker/testerDelivery.ts`).

## 3. Run record entries

- [x] 3.1 Add optional `kind: "video" | "screenshots"` and `files: { fileId?; permalink? }[]` to `TesterRunClip` (`src/changes/persistence.ts`), and have `record_and_upload` record `kind: "video"`. Add a test that a record whose clips lack `kind` still reads back unchanged through `readTesterRunRecord` (the loose gate stays as it is).

## 4. upload_screenshots tool

- [x] 4.1 Create `src/tools/worker/uploadScreenshots.ts` per design D2: `title`, `description`, `files` (1–10, no duplicates); map the `/recordings/` sidecar prefix to a root-relative path, or take a path relative to `config.tester.recordingsDir`; containment and existence via `resolveInRoot` on the `recordings` root (`src/managedFiles/roots.ts`); extension allowlist (png/jpg/jpeg/webp); every file checked before any upload; per-run delivered set claimed before the first await and released on failure; one `filesUploadV2` call with `file_uploads` + `initial_comment` to the shared destination; `markUploaded` per file; `recordTesterRunClip` with `kind: "screenshots"`. Collaborators go through an injected deps object like `RecordAndUploadDeps`. Add `uploadScreenshots.test.ts` covering each `test-recording` "Screenshots are delivered" scenario (missing title/description, empty list, more than 10 files, same file twice in one call, outside volume, missing/non-image file, already delivered, upload failure releases the claim, ledger + record on success, thread vs top-level destination).
- [x] 4.2 Register it in `buildTesterTools` (`src/tools/server.ts`) and wherever `record_and_upload` is wired (`src/tools/types.ts`, `src/tools/context.ts`). Extend the existing tester toolbelt test to assert both delivery tools are present. Check `src/tools/servedToolSchemas.integration.test.ts` still passes.
- [x] 4.3 Add the `upload_screenshots` label to `data/default_configuration/tool_mapping/clack.json` (EN + FR, with `{title}`), and verify the tool-mapping tests pass.

## 5. Deliverable gate

- [x] 5.1 Count `upload_screenshots` as a deliverable in the gate in `src/changes/execution.ts`. Add a test where a run that only called `upload_screenshots` passes the gate, next to the existing gate tests.

## 6. Prompts and request tools

- [x] 6.1 Rework `TESTER_SYSTEM_PROMPT` steps 6–7 and the "Important" notes in `src/tester/prompt.ts` per design D3: per-flow medium (clip by default, screenshots when one state answers the question, both only when each adds something, the focus's explicit ask wins); a screenshot is taken without `filename`; deliver via `upload_screenshots` with the paths the screenshot tool reported. Update `buildTesterUserPrompt` and `buildTesterCorrectivePrompt` to name both tools. Update `src/tester/prompt.test.ts` assertions.
- [x] 6.2 Update `run_test`'s tool description and `test_focus` description (`src/tools/actions/runTest.ts`) to say the run delivers clips and/or screenshots, and to carry over the medium the requester asked to see. Update `request_recording`'s description, `text` description and `started` outcome message (`src/tools/codeChannel/requestRecording.ts`). Adjust their tests where they assert on these strings.
- [x] 6.3 Update `codeChannels.cmd_record_desc` in `src/i18n/strings/en.ts` and `fr.ts` to mention screenshots, and verify the i18n parity test passes. If the manifest's slash-command description comes from this key, regenerate per the manifest generator and note that the manifest needs a re-upload.

## 7. Docs and verification

- [x] 7.1 Update `docs/changes-workflow.md` (tester section) to describe screenshot delivery, the `screenshots/` folder in the recordings root and the per-flow medium choice. Check `docs/code-channels.md` for wording that says recordings post only videos, and update it.
- [x] 7.2 Run `npm run check` and verify it passes.
- [x] 7.3 Run `openspec validate tester-screenshots --strict` and verify it passes.

## Workflow follow-up

- Live check on the VM after a deploy (user's go, coordinator clear): ask for "a screenshot of the home page" on a test PR and confirm one message with the image arrives in the thread; ask for a recording and confirm a clip still arrives.
- Archive the change together with the implementation commit.

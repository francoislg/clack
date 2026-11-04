# Tasks

## 1. Consent-race cause

- [x] 1.1 Not confirmed: the affected user's grant has changed since, and RSVP now works in a new thread, so the grant can no longer show which cause they hit. Group 4 lands regardless, since the race is real in the code (design.md, [Unverified] line).

## 2. One server key per tool group

- [x] 2.1 In `src/claude/mcpServerManager.ts`:
  - Change `registerIntegrationServer(name, config)` to `registerIntegrationServer(publicName, serverKey, config)` and store the key.
  - Add a private `keyOf(name)` that falls back to `name`.
  - Translate the name with `keyOf` in the public `isRegistered`, `isInSessionStart` and `attach`, so `readStatus`, `settle`, `sendServers` (its `attached` / `sessionStart` config fallback), `callSetMcpServers` (server-set key and `errors` lookup), `reconnect`, `record` and `recordIfUnregistered` all run on the key (design D1).
  - Add tests in `src/claude/mcpServerManager.test.ts`:
    - a public name whose server key is in the session-start set reads as registered and in session start;
    - its status is read under the key;
    - an absent group is sent under the key and never under the public name;
    - a registered session-start group whose status reads `absent` resolves its config from the session-start set and is re-sent under the key, with no "no server config" error;
    - a `setMcpServers` error reported under the key comes back as a failure naming the public name.

  Done when `npx vitest run src/claude/mcpServerManager.test.ts` passes.
- [x] 2.2 In `src/tools/server.ts`, pass the server name at both registration sites:
  - plugin groups: `serverMcpName` in the plugin group loop;
  - core groups: `coreGroupServerName(group.key)` in `buildCoreGroupServers`.

  Update every other `registerIntegrationServer` caller and test mock the type-check surfaces. Done when `npm run typecheck` passes and `npx vitest run src/tools/server.test.ts` passes.
- [x] 2.3 Add a regression test in a new `src/tools/query/attachIntegration.groupKey.integration.test.ts`, using a real `McpServerManager` (the unit file deep-mocks the manager) with its SDK functions bound to `vi.fn` stubs:
  - Setup: a resumed session where `acme:calendar` is on `session.attachedIntegrations`, the manager's session start holds `acme_calendar`, and the status reads `connected`.
  - Assert that `attach_integration("acme:calendar")` returns a success, makes no `setMcpServers` or reconnect call, and never sends an `acme:calendar` key.
  - Also cover the fresh-session case: the attach is sent under `acme_calendar`, and `acme:calendar` is recorded on the session.

  Done when `npx vitest run src/tools/query/attachIntegration.groupKey.integration.test.ts` passes.

## 3. No reconnect for in-process servers

- [x] 3.1 In `McpServerManager.attachNow`, a `failed` status whose config has `type: "sdk"` returns a non-retryable `statusFailure` with the SDK's error and makes no `reconnect` call (design D2). External servers keep the reconnect.
  - Add `mcpServerManager.test.ts` cases for both kinds: SDK `failed` gives no reconnect and `retryable: false`; external `failed` still reconnects.
  - Add an `attachIntegration.test.ts` case: the failure text for a `failed` group tells Claude to stop and report the integration unavailable.

  Done when both test files pass.
- [x] 3.2 In `docs/tools.md`, at the On-demand group bullet, add one sentence: a group is sent to the SDK under its server name whether it loads at session start or through `attach_integration`, and a `failed` group is reported unavailable for the turn rather than reconnected. Done when the sentence is in place and matches the delta in `specs/lazy-mcp-loading/spec.md`.

## 4. Connect modal shows the latest consent link

- [x] 4.1 In `src/slack/handlers/connections.ts`:
  - Run the `ACTION_CONNECTIONS_FEATURES_INPUT` handler's work (load state, `withConsentLink`, `updateModal`) through a per-`${userId}:${providerKey}` serializer: a module-level map holding one `createWriteChain()` (`src/state/writeChain.ts`) per key while that key has events in flight, created on first use and removed once its last event settles, so each event finishes before the next starts.
  - Stop passing `view.hash` to `updateModal`.
  - Remove the now-unused `hash` parameter from `updateModal` (design D3).
  - Add tests in `src/slack/handlers/connections.test.ts`, using `createSlackAppMock` / `createBlockActionArgs`, with `startConnect` mocked at its module boundary:
    - two overlapping box events produce `startConnect` calls in order;
    - the second `views.update` runs after the first resolves;
    - neither update carries `hash`;
    - the last update carries the consent URL from the last `startConnect` call;
    - when the first event's `views.update` rejects, the second event still runs and updates the modal.

  Done when `npx vitest run src/slack/handlers/connections.test.ts` passes.

## 5. Verification

- [x] 5.1 Run `npm run check` and verify it passes: type-checks, lint, format, full test suite.
- [x] 5.2 Run `openspec validate fix-group-attach-and-consent-link --strict` and verify it passes.

## Workflow follow-up

- After deploy, have the user re-run the failing flow in a resumed DM thread: attach `google:calendar`, then accept an invitation. Confirm that the attach reports the group as already loaded and that `respond_to_event` is available.
- Archive the change together with the implementation commit.

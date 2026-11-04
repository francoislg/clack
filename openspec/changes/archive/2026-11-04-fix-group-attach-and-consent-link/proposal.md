# Proposal

## Why

Two bugs block a user who re-ticks a connection feature and then asks Clack to use it:

- **Re-attach on a resumed turn.** In that session, `attach_integration("google:calendar")` fails, and its retry is one that can never work. Claude then tells the user the integration is broken.
- **Consent link race in the connect modal.** The modal can keep showing a consent link that no longer completes.

Bug fixes normally skip a proposal. This change is planned in OpenSpec because the requested behavior contradicts the current `lazy-mcp-loading` scenarios, which say a `failed` server is reconnected with `reconnectMcpServer`.

## What Changes

- **One server key per tool group.** A core or plugin on-demand group is sent to the SDK under the same key in every case:
  - when it loads at session start (a resumed attachment, or a pre-attached topic);
  - when it attaches mid-turn.

  The key is the group's server name (`<plugin>_<group>`, `clack_<group>`). `attach_integration` resolves the public name (`google:calendar`) to that key. A group already loaded at session start then counts as registered, and is never sent a second time under another key. Today the second send fails with "Already connected to a transport".
- **No reconnect for in-process servers.** A `failed` in-process (SDK-type) server is not passed to `reconnectMcpServer`, which always throws for SDK servers. The failure is reported as not retryable. External servers keep the reconnect.
- **The consent link always completes.** Each consent link replaces the earlier ones, because only the latest connect state completes.
  - The feature-checkbox handler of the connect modal runs one event at a time per user and provider.
  - Its modal update no longer passes the view hash, so the modal always shows the link for the latest connect state.
  - Today a `hash_conflict` can leave the modal showing a superseded link, which fails as an unknown state, or never completes through the relay.
- **Unverified:** whether the consent race is what the affected user actually hit. The user's grant has changed since, so it can't be checked. The fix stands on its own either way.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `lazy-mcp-loading`:
  - tool groups attach under their server name;
  - a `failed` in-process server fails without retry instead of being reconnected.
- `home-tab`: a new "Connect modal box changes in order" requirement handles box changes one at a time, so the modal always shows the consent link built for its latest box change.

## Impact

- `src/claude/mcpServerManager.ts`: a key for each public name, used for registration, status reads, `setMcpServers` and the reconnect. In-process servers skip the reconnect.
- `src/tools/server.ts`: passes the server name when it registers groups (plugin and core).
- `src/slack/handlers/connections.ts`: the feature-checkbox handler is serialized and no longer sends the view hash.
- `docs/tools.md`: one sentence on group server keys and failed in-process servers.
- Tests:
  - `src/claude/mcpServerManager.test.ts`;
  - `src/tools/server.test.ts`;
  - `src/tools/query/attachIntegration.test.ts`;
  - `src/tools/query/attachIntegration.groupKey.integration.test.ts` (new);
  - shared test helpers `src/tools/query/attachIntegration.testHelpers.ts` and `src/claude/testMcpSdkStubs.ts` (new);
  - `src/slack/handlers/connections.test.ts`.
- No config, manifest, scope or state-format change.

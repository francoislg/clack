# Tasks

## 1. Record how a channel ended

- [x] 1.1 In `src/codeChannels/registry.ts`, make the archive record its outcome.
  - Add `archivedOutcome: z.string().optional()` to `codeChannelEntryZod`.
  - `claimCodeChannelArchive(channelId, outcome)` writes `archivedAt` and `archivedOutcome` in one `patchOpenEntry` patch.
  - Add `listArchivedCodeChannels()`, which returns every entry with `archivedAt`.
  - Extend `registry.test.ts`:
    - the claim stores both fields;
    - an entry without `archivedOutcome` parses;
    - an archived listing excludes open entries.
- [x] 1.2 In `src/codeChannels/archive.ts`, pass `outcome` to `claimCodeChannelArchive`. Extend its test: each of `merged`/`closed`/`discarded`/`done` is passed through.

## 2. GitHub PR lookup

- [x] 2.1 Rename `listOpenPrsForBranch` in `src/github.ts` to `listBranchPrs(octokit, owner, repo, branch, state: "open" | "all")`, passing `state` to `pulls.list`.
  - Update its callers (`src/tools/worker/ensurePR.ts`, `src/codeChannels/existingPr.ts`) to pass `"open"`, and update their tests' mocks.
  - Test it with a mocked Octokit: `state` and `head: owner:branch` reach `pulls.list`.
- [x] 2.2 In `src/changes/pr.ts`, export `prStateOf({ merged, state })`, returning `"MERGED" | "CLOSED" | "OPEN"`, and use it in `getPRStatus`. Test it.
- [x] 2.3 Add `src/codeChannels/closedPr.ts`.
  - `readClosedChannelPr(entry, config, deps)` returns `{ url, number, title, state: "merged"|"closed"|"open", mergedAt, closedAt } | null | "unknown"`.
  - With `entry.prUrl` set, `parsePrUrl` resolves it and `pulls.get` reads it.
  - Otherwise it takes the newest PR from `listBranchPrs(…, "all")` created before `entry.archivedAt`.
  - `state` is `prStateOf` lowercased.
  - It returns `null` when there is no PR, and `"unknown"` when the repository is unconfigured, the recorded URL doesn't parse, or the lookup throws (logged).
  - Unit tests mock `getOctokit` and `listBranchPrs`. Cover:
    - the recorded PR read through `pulls.get`;
    - the fallback PR picked from `listBranchPrs`;
    - a newer PR on the same branch, created after `archivedAt`, excluded;
    - no PR (`null`);
    - unconfigured repository, or a lookup that throws (`"unknown"`).

## 3. Visibility for archived channels

- [x] 3.1 Check whether `conversations.members` answers for an archived private channel.
  - Read Slack's API docs, then make one live call against an archived code channel on the dev workspace.
  - If it does not answer, stop and ask the user about falling back to owner and helpers (see design, Risks).
- [x] 3.2 Refactor `src/codeChannels/visible.ts`.
  - Split out `filterVisibleCodeChannels(ctx, client, entries, deps)`, which applies the read-threshold and membership rule to the entries it is given.
  - `visibleCodeChannels` becomes that filter over `listOpenCodeChannels()`.
  - Update `visible.test.ts` so the filter is tested on given entries, including an archived one.

## 4. The tool

- [x] 4.1 Add `src/tools/query/findClosedCodeChannels.ts`, `createFindClosedCodeChannelsTool(ctx, deps)`.
  - Input: `on`, `from`, `to` (`YYYY-MM-DD` zod regex), optional `repo` and `branch`.
  - Refuse a turn without a Slack user as requester, as `list_code_channels` does.
  - Validate the input: `on` xor `from`; `to` defaults to today in `backup.timezone`; `from <= to`; span ≤ 31 days.
  - Select entries:
    1. filter archived entries by local archive date (`dateKeysInTimezone(new Date(entry.archivedAt), timezone).ymd`, `src/dateKeys.ts`), `repo` and `branch`;
    2. sort by `archivedAt` descending;
    3. keep the first 50 visible ones via `filterVisibleCodeChannels`, and set `truncated` when more matched.
  - Enrich each with `readClosedChannelPr`, in parallel (at most 50 lookups).
  - Each result holds `repo`, `branch`, `channelId`, `owner`, `sessionId`, `openedAt`, `closedAt`, `outcome` (one of the four, else `unknown`) and `pr`.
  - The description tells Claude about monitor lag near midnight.
  - Add `findClosedCodeChannels.test.ts` with mocked deps, covering:
    - refusals and input errors (neither or both of `on` and `from`, `from > to`, a span over 31 days);
    - no match (an empty list, not an error);
    - the day boundary in a non-UTC timezone;
    - the repo and branch filters;
    - newest-first order and the 50 cap with `truncated`;
    - `unknown` outcome mapping (missing, or an unrecognized string);
    - PR `null` vs `"unknown"`;
    - hidden channels.
- [x] 4.2 Register the tool.
  - Wire it in `src/tools/server.ts` next to `list_code_channels`, under the same `codeChannels.enabled` gate.
  - Add the name to `src/tools/coreToolGroups.ts` (`clack:history` tools list and group description) and to `src/tools/toolNameValidator.ts`.
  - Add a label to `data/default_configuration/tool_mapping/clack.json` that names the day or range searched.
  - Update `src/tools/server.test.ts`: the tool is present only with code channels enabled.
  - Run `servedToolSchemas.integration.test.ts`.

## 5. Docs and verification

- [x] 5.1 Document the tool and the recorded outcome.
  - Tool: `docs/code-channels.md` ("Overview and cross-channel requests"), `docs/tools.md` and `data/default_configuration/user/topics/clack+history/history.md`.
  - Recorded outcome: `docs/code-channels.md`, in the archive section.
- [x] 5.2 Run `npm run check`.
- [x] 5.3 Run `openspec validate find-closed-code-channels --strict`.

# Design

## Context

- **What the registry keeps.** `data/state/code-channels.json` (`src/codeChannels/registry.ts`) never drops an entry. Archiving stamps `archivedAt` through `claimCodeChannelArchive`. The outcome is known at that moment, but only `archiveCodeChannel` (`src/codeChannels/archive.ts`) uses it, for the Slack summary text.
- **Who archives.** There are two callers:
  - the completion monitor (`src/changes/monitor.ts`, `merged`/`closed`), through `archiveCodeChannelForBranch`;
  - an in-channel follow-up (`src/codeChannels/run.ts`, `ARCHIVE_OUTCOMES`: `merge`, `close`, `discard`, `done`).
- **Where `prUrl` comes from.** `setPrStage` records it when a run produces a PR, or when the channel starts on a branch that already has one. A PR opened by hand later is never recorded.
- **Visibility.** `visibleCodeChannels` (`src/codeChannels/visible.ts`) applies the read-threshold and membership rule, but only to `listOpenCodeChannels()`.
- **Local day.** `backup.timezone` is the configured local timezone used for day boundaries (state backups, the managed-files sweep).

## Goals / Non-Goals

**Goals:**
- Answer "which code channels closed on day X / between X and Y, how did each end, and what PR did it land" with one tool call.
- Record the outcome at archive time from now on.

**Non-Goals:**
- Backfilling `archivedOutcome` into existing entries. The PR's GitHub state already tells merged from closed for those.
- Searching by PR merge time on GitHub. The day filter uses the local `archivedAt`.
- Showing who merged a PR (`merged_by` needs one more call per PR).
- Changing `list_code_channels`.

## Decisions

1. **A separate tool, not a `state` flag on `list_code_channels`.**
   - Worker state and freshness are meaningless for a closed channel, and the open-channel listing does live GitHub compares per channel.
   - A separate tool keeps each result shape honest and each description short.
   - Alternative rejected: `list_code_channels({ state: "archived" })` would need conditional fields and a description covering both modes.
2. **Filter by `archivedAt`, then enrich from GitHub.**
   - The day filter runs on local data and costs nothing.
   - GitHub is called only for the matches, at most 50, in parallel as the open listing does.
   - The PR's `mergedAt` is reported next to `closedAt`, so an external merge picked up by the monitor later is visible as such.
3. **`archivedOutcome` is set inside the same write-chain patch as `archivedAt`.** `claimCodeChannelArchive(channelId, outcome)` writes both fields in one patch, so a claimed archive always carries its outcome. The schema field is `z.string().optional()`: the graceful reader takes no enum. The tool maps any value outside the four outcomes to `unknown`.
4. **PR resolution when no PR URL was recorded.**
   - `src/github.ts`'s existing branch lookup `listOpenPrsForBranch` becomes `listBranchPrs(octokit, owner, repo, branch, state)`. Its callers (`ensurePR.ts`, `existingPr.ts`) pass `"open"`, and the tool passes `"all"`. There is one lookup, not two.
   - The tool keeps the newest PR created before `archivedAt`, so a branch reused by a later channel doesn't attach the later PR.
   - The lookup reads one page of the branch's newest PRs (`BRANCH_PRS_PAGE_SIZE`, 100). When the page is full and none was created before `archivedAt`, the PR reads as unknown rather than none.
   - With a recorded URL, `parsePrUrl` (`src/changes/pr.ts`) resolves it, and `pulls.get` reads that PR.
   - Both paths map to one `{ url, number, title, state, mergedAt, closedAt }` shape.
     - `state` comes from `prStateOf`, the merged/closed/open mapping that `getPRStatus` uses, now exported from `src/changes/pr.ts`.
     - `getPRStatus` itself isn't reused: it turns a failure into `null`, which the tool must keep apart from "no PR".
5. **Visibility is shared, not duplicated.**
   - `visibleCodeChannels` takes the entries to filter (or a loader dependency), so open and archived lookups share the read-threshold and membership rule.
   - The tool passes the archived entries matching the range, already filtered by `repo`/`branch`, before any Slack call. Only candidates pay for the membership check.
   - A failed access check counts as not visible, as today.
6. **Day parsing.**
   - `on`/`from`/`to` are `YYYY-MM-DD` strings validated by zod regex.
   - An entry's local archive day is `dateKeysInTimezone(new Date(entry.archivedAt), backup.timezone).ymd` (`src/dateKeys.ts`, the helper the state backup and cron scheduler use).
     - That string is compared to the `YYYY-MM-DD` range bounds.
     - This needs no offset arithmetic and handles DST.
     - "Today" for the `to` default uses the same helper.
   - `to` defaults to today. `from > to`, a span over 31 days, or neither `on` nor `from` is a tool error.
7. **Session link.** The result returns `frontSessionId` as `sessionId`, so Claude can chain to `find_session_transcript` for what was said in the channel's session.

## Risks / Trade-offs

- **[External merges near midnight are archived on the next day]**
  - The monitor polls every `monitoringIntervalMinutes`, 15 by default, so a merge at 23:55 can be archived after midnight.
  - Mitigation: each result reports the PR's `mergedAt`, and the tool description tells Claude to widen the range by a day when it needs merges near a day boundary.
- **[Membership of archived private channels]**
  - Slack's docs don't say whether `conversations.members` answers for an archived channel.
  - A live check against archived private code channels confirms it does: `conversations.info` returns them with `is_archived: true`, and `conversations.members` lists their members.
  - If Slack ever stops answering, those channels are hidden (fail closed).
- **[GitHub rate use]** A wide range on a busy repo can trigger up to 50 PR reads, about what one `list_code_channels` call costs today.

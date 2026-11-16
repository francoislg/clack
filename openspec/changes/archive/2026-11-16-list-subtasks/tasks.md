# Tasks

## 1. Sub-task data

- [x] 1.1 `src/slack/lists.ts`: optional `parent_record_id` on `itemSchema` → `ListItem.parentId`; `getItem` parses `subtasks[]` and returns them; `createItem` takes an optional `parentId` sent as `parent_item_id`. Verify: `lists.test.ts` covers a flat page with a sub-task, `items.info` with `subtasks`, and the create body with and without the parent.
- [x] 1.2 `read_list` renders `parent_item_id` on sub-task rows only; `get_list_item` adds `parent_item_id` and `subtasks` (cells keyed by column name). Verify: `readList.test.ts` and `getListItem.test.ts` cover the spec's "Sub-task hierarchy in reads" scenarios.
- [x] 1.3 `add_list_items` accepts an optional per-item `parent_item_id`, passed to `createItem`; limits and stop-on-failure unchanged. Verify: `addListItems.test.ts` covers a sub-task, a mixed call and a Slack refusal of the parent.

## 2. Links and mentions in text cells

- [x] 2.1 `src/slack/richText.ts`: `mrkdwnToRichText` and `richTextToMrkdwn` for `<url|label>`, `<url>`, `<@U…>`, `<#C…>`. Verify: `richText.test.ts` round-trips each token, mixed text and token-free text.
- [x] 2.2 `listCells.ts`: `coerceText` writes through `mrkdwnToRichText`; `fieldSchema` parses `rich_text` and text cells read through `richTextToMrkdwn`, falling back to plain `text`. Verify: `listCells.test.ts` covers the "Links and mentions in text cells" scenarios with `richText` mocked.

## 3. Item comments

- [x] 3.1 `src/slack/lists.ts`: optional `date_created` on `itemSchema` → `ListItem.dateCreated`, so `getItem` carries it for the root lookup. Verify: `lists.test.ts` asserts it is parsed.
- [x] 3.2 New `src/slack/listComments.ts`: `commentConversationId`, `findCommentRoot` (windowed history then a bounded scan), `readComments` (paged, root dropped), `postComment`; zod-parsed responses; one "comments cannot be reached" error mapping. Verify: `listComments.test.ts` with `createSlackClientMock()` covers window hit, fallback hit, no root, `channel_not_found`, paging and the post body.
- [x] 3.3 Move `get_list_item`'s item-id resolution into `listTools.ts` and use it from `get_list_item`. Verify: `getListItem.test.ts` still passes unchanged.
- [x] 3.4 New `src/tools/query/readListItemComments.ts` (`openList(…, "read")`, shared item-id resolution). Verify: its test covers the spec's "Reading item comments" scenarios with `listComments` mocked.
- [x] 3.5 New `src/tools/actions/commentOnListItem.ts` (`openList(…, "write")`, shared item-id resolution, empty refused, 4,000-character cap). Verify: its test covers the spec's "Posting item comments" scenarios with `listComments` mocked.
- [x] 3.6 Register both tools in `src/tools/server.ts` (read tool in `read` and `write` modes, comment tool at `writeRole` in `write` mode), add them to the `clack:slack-files` roster and description (`coreToolGroups.ts`), `toolNameValidator.ts` and the `lists` description in `admin/configSchema.ts`. Verify: the registration tests cover the modified "List tool registration by mode" scenarios; `servedToolSchemas.integration.test.ts` passes.
- [x] 3.7 `ChannelInfo.isFile` from `conversations.info` `is_file` (`src/slack/channelCache.ts`); `registerMentionHandler` (`src/slack/handlers/mention.ts`) returns before any reply or session when `getChannelInfo` reports `isFile`. Verify: `channelCache` test parses the flag; `mention` test asserts a mention in an `is_file` conversation calls neither `processMessage` nor `chat.postMessage`, and a regular one still calls `processMessage`.

## 4. Folded-in fix

- [x] 4.1 `loadSlackAuth` (`src/config.ts`) parses `slack.json` with a fail-fast zod schema and `zodErrorToResult`. Verify: `config` tests cover a valid file, a wrong token prefix and a missing key.

## 5. Docs and checks

- [x] 5.1 `docs/slack-files.md` (tool roster by mode, sub-tasks, comments, the undocumented comment conversation, text-cell tokens; `docs/tools.md` names no List tool, so it needs no change). Verify: it names the two new tools.
- [x] 5.2 `npm run check` passes.
- [ ] 5.3 Live check on the VM after deploy, on a test List: add a sub-task, comment on it with a tag, read the comments back, write and read a PR link in a text cell, and confirm an `@Clack` mention in an item comment gets no reply.

## Workflow follow-up

- Update the night-shift prompt (idler fetch instructions) with the "Clack's tasks" flow once deployed.
- Archive the change with its code.

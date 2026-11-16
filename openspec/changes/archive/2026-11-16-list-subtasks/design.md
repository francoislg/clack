# Design

## Context

The List tools sit on `src/slack/lists.ts` (zod-parsed `slackLists.*` calls behind the `ListApi` interface), `src/slack/listCells.ts` (cells to and from `{ column, value }`), and one file per tool in `src/tools/query/` and `src/tools/actions/`, gated by `openList(ctx, ref, "read" | "write")` in `src/tools/listTools.ts` (requester file-access check plus bot write access). Registration is in `src/tools/server.ts` (around `createGetListItemTool`), the roster is the `clack:slack-files` group in `src/tools/coreToolGroups.ts`, and tool names are also listed in `src/tools/toolNameValidator.ts` and the `lists` description in `src/tools/admin/configSchema.ts`.

Verified against a live List:

- `slackLists.items.create` takes `parent_item_id` and creates a sub-task. Sub-tasks accept every List column (same column ids), although `list_metadata.subtask_schema` names only the primary column.
- `slackLists.items.list` returns sub-tasks flat among top-level rows, each with `parent_record_id`. `slackLists.items.info` returns `subtasks[]` for an item and `parent_task` for a sub-task. `items.update` and `items.delete` work on sub-tasks by id.
- List file `F…` has a hidden private conversation `C…` with the same suffix (`is_file: true`, `is_thread_only: true`), and the bot is a member. Each record has a root message (user `USLACKBOT`, subtype `list_record_comment`, `slack_list: { list_id, list_record_id }`) posted 0.2–1.2 s after the record's `date_created`. The oldest record of the probed List had no root in a ±60 s window. Comments are thread replies to that root: `conversations.replies` reads them, `chat.postMessage` with `thread_ts` posts one, and `<@U…>` in the text notifies.
- `groups:history` and `chat:write` are already required, so no scope or manifest change.

## Goals / Non-Goals

**Goals:**

- Every List tool sees and can create the sub-task hierarchy.
- Read and post item comments as plain tools, so a prompt can drive any flow on top of them.
- Links and mentions survive a round trip through a text cell.

**Non-Goals:**

- No flow in code: the "Clack's tasks" sub-task, progress comments, PR-link comments and advice tags belong in the scheduled prompt (idler fetch instructions), changed after this ships.
- No editing or deleting of comments, no reactions on comments.
- No reaction to comment events: Clack does not watch item threads.
- No change to how `update_list_items` or `delete_list_items` treat sub-tasks; they already work by id.

## Decisions

### Sub-task data in `lists.ts`

`itemSchema` gains optional `parent_record_id` and `date_created`; `ListItem` gains `parentId?: string` and `dateCreated?: number`. `getItem` parses `subtasks` (array of items) next to `record` and returns them; `parent_task` is not needed because the record itself carries `parent_record_id`. `createItem` takes an optional `parentId` and sends it as `parent_item_id`. All new fields are optional, so an older response shape still parses.

`readList`'s `renderItem` and `getListItem` add `parent_item_id` only when set; `get_list_item` adds `subtasks` (each rendered like an item). Sub-task cells go through the same `fromFields` / `toCells`, which already match by column id.

### Comment conversation in one module

New `src/slack/listComments.ts` owns every undocumented assumption:

- `commentConversationId(listId)` = `"C" + listId.slice(1)`.
- `findCommentRoot(client, listId, item)`: `conversations.history` over `[date_created − 1, date_created + 60]` (inclusive), matching `slack_list.list_record_id`. On no match, a bounded scan of the whole history (pages of 200, capped at 5 pages) before giving up. The item's `date_created` comes from `items.info`, which the tools already call to resolve the item.
- `readComments(client, listId, rootTs, cursor?)`: `conversations.replies`, dropping the root, mapping each reply to `{ user, text, ts }`. Page size 100; the Slack cursor is passed through.
- `postComment(client, listId, rootTs, text)`: `chat.postMessage` with `thread_ts`, text unchanged, returns `ts`.

Every response is zod-parsed (graceful on unknown fields). `channel_not_found`, `not_in_channel`, a missing root or a malformed `slack_list` all map to one Claude-facing error, "this item's comments cannot be reached", plus the Slack code when there is one. Errors are English (via-Claude path).

Alternative considered: caching root ts per record. Rejected for now: the windowed lookup is one call, and a cache adds state to invalidate when items are deleted.

### Tools

- `read_list_item_comments` (query, `src/tools/query/readListItemComments.ts`): `{ list, item_id?, cursor? }`, `openList(…, "read")`, item id from argument or URL `record_id` (same resolution as `get_list_item`).
- `comment_on_list_item` (action, `src/tools/actions/commentOnListItem.ts`): `{ list, item_id?, text }`, same item-id resolution, `openList(…, "write")`, text trimmed-empty refused, max 4,000 characters (a progress comment never needs more, and a cap keeps a runaway prompt from posting a wall of text).

The item-id resolution of `get_list_item` (explicit id, else URL `record_id`, else `NO_ITEM_ID_MESSAGE` before any Slack call) moves into `listTools.ts` so all three tools share it.

### Mentions in comment conversations

`app_mention` in a List comment conversation would run `processMessage` there today: the handler has no guard. `ChannelInfo` (`src/slack/channelCache.ts`) gains `isFile` from `conversations.info` (`is_file`), and `registerMentionHandler` (`src/slack/handlers/mention.ts`) returns early when `getChannelInfo` reports it. The lookup is cached, so a regular mention costs nothing extra after the first. Answering inside item comments is a separate feature if wanted later.

Both join `clack:slack-files` (on-demand, not inline), the validator list and the config description; the group's description line names them.

### Text-cell tokens

`src/slack/richText.ts` gains `mrkdwnToRichText(text)` (splits on `<https?://…(|label)?>`, `<@U…>`, `<#C…(|name)?>` into `link`, `user`, `channel` elements; the rest stays `text`) and `richTextToMrkdwn(block)` (the reverse, other element types through their plain text). `coerceText` in `listCells.ts` uses the former; `fieldSchema` in `lists.ts` parses `rich_text` into `ListField.richText`, and a `text` reader in `listCells.ts` renders it through the latter, falling back to Slack's plain `text` when no rich_text is present. A value with no token produces the same single text element as today.

### Folded-in fix

`loadSlackAuth` (`src/config.ts`) parses `slack.json` with a fail-fast zod schema (`botToken` starting `xoxb-`, `appToken` starting `xapp-`, non-empty `signingSecret`; same error messages), throwing a formatted error through `zodErrorToResult`, in place of its hand-rolled guards.

## Risks / Trade-offs

- [The comment conversation is undocumented] → all of it lives in `listComments.ts`; any failure is a Claude-facing error and never touches the List. If Slack ships an official comments API, only that module changes.
- [A record whose root sits outside the window] → bounded full scan; an old, busy List can still miss, which is reported, not guessed.
- [Whether Slack delivers `app_mention` for a List comment conversation is unverified] → the guard costs nothing if it never fires; the live check in tasks 5.3 confirms it either way.
- [Text-cell tokens change what Clack writes] → a literal `<@U…>` in a text cell becomes a real mention; that is the point, and plain text is unchanged.

# Proposal

## Why

Slack Lists nest sub-tasks under items and keep a comment thread on every item, but Clack's List tools see neither. `read_list` returns sub-tasks as ordinary top-level rows (it drops `parent_record_id`), so a prompt that should act only on top-level items cannot tell them apart. Clack also cannot add a sub-task, read an item's comments or post one. A scheduled prompt that tracks its own work on a List (a "Clack's tasks" sub-task per item, progress comments, a PR link, a question that tags the item's author) needs all of these; the flow itself stays in that prompt, the tools only have to support it.

## What Changes

- `read_list` marks each sub-task row with its `parent_item_id`.
- `get_list_item` returns the item's `parent_item_id` when it is a sub-task, and its sub-tasks with their cells.
- `add_list_items` takes an optional `parent_item_id` per item and creates that item as a sub-task of it. Sub-task cells resolve against the List's own columns.
- New read tool `read_list_item_comments`: the comment thread of one item or sub-task (author, text, timestamp), oldest first.
- New write tool `comment_on_list_item`: posts a comment, as Clack, on one item or sub-task. Text is Slack mrkdwn, so `<@U…>` tags a person and notifies them.
- An `@Clack` mention inside an item comment starts no session: the mention handler skips List comment conversations.
- Text cells written by the List tools turn `<url|label>`, `<url>`, `<@U…>` and `<#C…>` into real link, user and channel elements, and read back in the same form, so a PR link or a mention in a cell is clickable.
- Item comments go through an undocumented Slack behavior, verified against a live List: the List file `F…` has a hidden thread-only conversation `C…` (same suffix) where each item has a root message carrying `slack_list.list_record_id`, and comments are replies to it. That knowledge lives in one module.

## Capabilities

### New Capabilities

(none)

### Modified Capabilities

- `slack-lists`: tool registration gains the two comment tools; reading shows the sub-task hierarchy; adding can create sub-tasks; cell translation writes and reads links and mentions in text cells; new requirements for reading and posting item comments, and for ignoring mentions inside them.

## Impact

- Code: `src/slack/lists.ts` (parse `parent_record_id`, `date_created`, `subtasks`, rich_text cells; `parent_item_id` on create), new `src/slack/listComments.ts`, the existing `src/slack/listCells.ts` and `src/slack/richText.ts` (mrkdwn tokens to and from rich_text), `src/tools/query/readList.ts`, `src/tools/query/getListItem.ts`, `src/tools/actions/addListItems.ts`, two new tool files, `src/tools/server.ts` registration, `src/tools/coreToolGroups.ts` (`clack:slack-files` roster), `src/tools/toolNameValidator.ts`, `src/tools/admin/configSchema.ts` (`lists` description), `src/slack/channelCache.ts` and `src/slack/handlers/mention.ts` (ignore mentions in List comment conversations), `docs/slack-files.md`.
- Slack scopes: none added. Reading the hidden conversation uses `groups:history`, posting uses `chat:write`, both already required.
- Behavior risk: the comment conversation is undocumented and may change; every comment failure returns a Claude-facing error and never touches the List itself.
- Unrelated fix folded in: `loadSlackAuth` (`src/config.ts`) validates `slack.json` with a fail-fast zod schema instead of hand-rolled guards.

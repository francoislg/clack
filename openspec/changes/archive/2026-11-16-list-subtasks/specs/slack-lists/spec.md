## MODIFIED Requirements

### Requirement: List tool registration by mode

List tools SHALL be registered on the core group `clack:slack-files` and appear in a turn once that group is loaded. In `read` mode the server SHALL register `read_list`, `get_list_item` and `read_list_item_comments` for every role with a Slack client. In `write` mode it SHALL also register `add_list_items`, `update_list_items`, `delete_list_items`, `create_list` and `comment_on_list_item` at `lists.writeRole`. `off` and `read` modes SHALL register no List write tool.

#### Scenario: Read mode

- **WHEN** `lists.mode` is `"read"` and an owner runs a query session that has loaded `clack:slack-files`
- **THEN** `read_list`, `get_list_item` and `read_list_item_comments` are available
- **AND** no List write tool is

#### Scenario: Write mode below threshold

- **WHEN** `lists.mode` is `"write"`, `writeRole` is `"dev"` and a member runs a query session that has loaded `clack:slack-files`
- **THEN** `read_list`, `get_list_item` and `read_list_item_comments` are available
- **AND** no List write tool is

#### Scenario: Write mode at threshold

- **WHEN** `lists.mode` is `"write"` and a dev runs a query session that has loaded `clack:slack-files`
- **THEN** all eight List tools are available

#### Scenario: Off

- **WHEN** `lists.mode` is `"off"`
- **THEN** no List tool is registered

#### Scenario: No List-wide destructive or access tool

- **WHEN** the List tools are registered in any mode
- **THEN** no tool deletes a List, renames it, changes its columns, or changes List access other than the share described for `create_list`

#### Scenario: Tools absent until the group loads

- **WHEN** `lists.mode` is not `"off"` and a turn has not loaded `clack:slack-files` (attached through `attach_integration("clack:slack-files")`, pre-attached, or resumed)
- **THEN** no List tool is in the turn's tool list
- **AND** a turn whose current message or thread context references a Slack List starts with `clack:slack-files` loaded, so `read_list` is present without an attach

## ADDED Requirements

### Requirement: Sub-task hierarchy in reads

`read_list` SHALL mark every sub-task row with the id of its parent item as `parent_item_id`; a top-level row SHALL carry no `parent_item_id`. `get_list_item` SHALL return `parent_item_id` when the item is a sub-task, and SHALL return the item's sub-tasks, each with its id and cells in the same rendering as the item.

#### Scenario: Sub-task row in a page

- **WHEN** a List holds item `Rec1` with sub-task `Rec2` and `read_list` returns a page holding both
- **THEN** the row for `Rec2` carries `parent_item_id: "Rec1"`
- **AND** the row for `Rec1` carries no `parent_item_id`

#### Scenario: Get an item with sub-tasks

- **WHEN** `get_list_item` reads `Rec1`
- **THEN** the result carries its cells and a `subtasks` list holding `Rec2` with its cells keyed by column name

#### Scenario: Get a sub-task

- **WHEN** `get_list_item` reads `Rec2`
- **THEN** the result carries `parent_item_id: "Rec1"`

#### Scenario: Get an item with no sub-tasks

- **WHEN** `get_list_item` reads an item that has no sub-task
- **THEN** the result carries an empty `subtasks` list

#### Scenario: Sub-task cells use the List's columns

- **WHEN** a sub-task has values in the List's `Status` and `Assignee` columns
- **THEN** they are rendered under those column names, like a top-level item's cells

### Requirement: Adding sub-tasks

Each item passed to `add_list_items` SHALL accept an optional `parent_item_id`; an item that carries one SHALL be created as a sub-task of that item. Its cells SHALL be translated against the List's columns like any other item, and the 20-item limit and the stop-on-failure rule SHALL apply to the call as a whole.

#### Scenario: Add a sub-task

- **WHEN** a dev adds one item with `parent_item_id: "Rec1"` and a title
- **THEN** a sub-task of `Rec1` is created and the result carries its id

#### Scenario: Mixed call

- **WHEN** one call adds a top-level item and a sub-task of an existing item
- **THEN** both are created, the second under its parent

#### Scenario: Sub-task cells beyond the title

- **WHEN** a sub-task is added with `Status` and `Assignee` cells
- **THEN** those cells are written on the sub-task

#### Scenario: Parent rejected by Slack

- **WHEN** Slack refuses the creation because the parent id is not an item of that List
- **THEN** the result names the failed item and Slack's error, and the remaining items are not attempted

### Requirement: Links and mentions in text cells

When a List tool writes a text cell, a link `<url|label>` or `<url>`, a user mention `<@U…>` and a channel mention `<#C…>` in the value SHALL be written as link, user and channel elements; the rest SHALL stay plain text. When a List tool reads a text cell, those elements SHALL be rendered back in the same token form.

#### Scenario: PR link in a cell

- **WHEN** `Details` is set to `"PR: <https://github.com/acme/app/pull/12|#12>"`
- **THEN** the cell sent to Slack holds the text `PR: ` and a link element to that URL labelled `#12`

#### Scenario: Mention in a cell

- **WHEN** `Details` is set to `"Asked <@U0123>"`
- **THEN** the cell sent to Slack holds a user element for `U0123`

#### Scenario: Channel mention in a cell

- **WHEN** `Details` is set to `"See <#C0123|updates>"`
- **THEN** the cell sent to Slack holds a channel element for `C0123`

#### Scenario: Read back

- **WHEN** a text cell holds a link element, a user element and a channel element
- **THEN** `read_list` and `get_list_item` render it as `<url|label>`, `<@U…>` and `<#C…>` tokens

#### Scenario: Plain text

- **WHEN** a value holds no token
- **THEN** the cell sent to Slack is the plain text, unchanged

### Requirement: Reading item comments

`read_list_item_comments` SHALL return the comment thread of one item or sub-task, oldest first: each comment's author user id, its text and its timestamp. It SHALL take the item id from its argument or from the URL's `record_id`, SHALL run the requester file-access check before any Slack call, and SHALL leave out the placeholder message Slack keeps as the thread's root.

#### Scenario: Read comments

- **WHEN** an item has two comments, one of them by Clack
- **THEN** the tool returns both, oldest first, each with its author, text and timestamp

#### Scenario: No comments

- **WHEN** an item has no comment
- **THEN** the tool returns an empty list

#### Scenario: More comments than a page

- **WHEN** an item has more comments than the page size
- **THEN** the result carries a cursor that returns the next page

#### Scenario: No item id

- **WHEN** the tool is given a List reference with no item id and no `record_id`
- **THEN** it returns an error and makes no Slack call

#### Scenario: Requester cannot see the List

- **WHEN** the requester fails the file-access check
- **THEN** the tool returns the file-access-denied message and makes no Slack call

#### Scenario: Comment thread unreachable

- **WHEN** the List's comment conversation or the item's thread cannot be found or read
- **THEN** the tool returns an error saying the item's comments cannot be reached

### Requirement: Posting item comments

`comment_on_list_item` SHALL post one comment, as Clack, in the comment thread of one item or sub-task and return the comment's timestamp. The text SHALL be Slack mrkdwn sent unchanged, so `<@U…>` notifies that person. It SHALL take the item id like `read_list_item_comments`, run the requester file-access and bot write-access checks before any Slack call, refuse empty text or text over 4,000 characters, and never change the List's items.

#### Scenario: Progress comment

- **WHEN** a dev asks Clack to comment `Started work` on a sub-task
- **THEN** one comment with that text is posted in the sub-task's thread and the result carries its timestamp

#### Scenario: Tag a person

- **WHEN** the comment text starts with `<@U0123>`
- **THEN** the comment is posted with the mention intact, notifying `U0123`

#### Scenario: Requester cannot see the List

- **WHEN** the requester fails the file-access check
- **THEN** `comment_on_list_item` returns the file-access-denied message and makes no Slack call

#### Scenario: No item id

- **WHEN** the tool is given a List reference with no item id and no `record_id`
- **THEN** it returns an error and makes no Slack call

#### Scenario: Bot has read-only access

- **WHEN** the access check reports the bot's access as `read`
- **THEN** the tool returns an error saying Clack can only read that List and posts nothing

#### Scenario: Comment thread unreachable

- **WHEN** the List's comment conversation or the item's thread cannot be found
- **THEN** the tool returns an error saying the item's comments cannot be reached and posts nothing

#### Scenario: Empty text

- **WHEN** the comment text is empty or only whitespace
- **THEN** the tool refuses it without a Slack call

#### Scenario: Text too long

- **WHEN** the comment text is over 4,000 characters
- **THEN** the tool refuses it without a Slack call

### Requirement: Mentions inside item comments

An `@Clack` mention posted in a List's comment conversation SHALL NOT start a session or post a reply. Clack SHALL recognize that conversation from Slack's conversation info (`is_file`), looked up through the shared channel cache.

#### Scenario: Mention in an item comment

- **WHEN** a user mentions Clack in the comment thread of a List item
- **THEN** no session starts and Clack posts nothing

#### Scenario: Mention in a regular channel

- **WHEN** a user mentions Clack in a channel whose conversation info has no `is_file`
- **THEN** the mention starts or continues a session as any channel mention does

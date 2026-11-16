# slack-lists Specification

## Purpose

Read, add to, update, delete items of, and create Slack Lists on a requester's behalf, behind `config.lists.mode`, with requester access checked before every List call.

## Requirements

### Requirement: Lists config gate

The config SHALL accept an optional top-level `lists` block `{ mode, writeRole? }` where `mode` is one of `"off"`, `"read"`, `"write"` and `writeRole` is one of `"member"`, `"dev"`, `"admin"`, `"owner"` (default `"dev"`). The block SHALL be validated fail-fast: a wrong-typed value, an unknown mode or role, or an unknown key SHALL stop config loading with an error naming the key. An absent block SHALL behave as `mode: "off"`.

#### Scenario: Absent block

- **WHEN** the config has no `lists` key
- **THEN** no List tool is registered and no List scope is required

#### Scenario: Invalid mode

- **WHEN** `lists.mode` is `"edit"`
- **THEN** config loading fails with an error naming `lists.mode` and listing the supported values

#### Scenario: Invalid role

- **WHEN** `lists.writeRole` is `"guest"`
- **THEN** config loading fails with an error naming `lists.writeRole` and listing the supported roles

#### Scenario: Unknown key

- **WHEN** the `lists` block contains `enabled: true`
- **THEN** config loading fails with an error naming the unknown key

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

### Requirement: List reference parsing

Every List tool acting on an existing List SHALL accept a List file id or a Slack List URL and SHALL resolve it to the List file id; a URL carrying a `record_id` SHALL also yield that item id. A Slack reference of another kind SHALL return an error naming its kind and its reader tool. A value that is no Slack reference SHALL be refused without a Slack call.

#### Scenario: Other reference kinds

- **WHEN** the list argument is a canvas, an image, another file, or a message permalink
- **THEN** the tool returns an error naming its kind and its reader tool, e.g. "is a Slack canvas: use read_canvas"

#### Scenario: File id kind lookup

- **WHEN** the list argument is a file id
- **THEN** the tool learns its kind through a lookup that runs the requester access check

#### Scenario: List URL

- **WHEN** the list argument is `https://acme.slack.com/lists/T0123/F0456ABC`
- **THEN** the tool acts on `F0456ABC`

#### Scenario: Item URL

- **WHEN** `get_list_item` is given `https://acme.slack.com/lists/T0123/F0456ABC?record_id=Rec789` and no item id
- **THEN** it reads item `Rec789` of List `F0456ABC`

#### Scenario: Not a List reference

- **WHEN** the list argument is a message permalink
- **THEN** the tool returns an error saying it is a Slack message and naming `fetch_slack_message`
- **AND** makes no Slack call

#### Scenario: No Slack reference

- **WHEN** the list argument is a value that is no Slack reference, such as `hello world`
- **THEN** the tool refuses it with an error and makes no Slack call

#### Scenario: Canvas id passed to read_list

- **WHEN** `read_list` is given the file id of a Slack canvas the requester can see
- **THEN** it returns an error saying the id is a Slack canvas and to use `read_canvas`
- **AND** `slackLists.items.list` is not called

### Requirement: Requester access before every List call

Every List tool acting on an existing List SHALL run the requester file-access check before any List API call and SHALL refuse with the file-access-denied message when it denies. Every write tool SHALL also refuse without calling a List API when the check reports the bot's access as `read`.

#### Scenario: Requester cannot see the List

- **WHEN** a member asks Clack to read a List shared only to a private channel they are not in
- **THEN** `read_list` returns the file-access-denied message
- **AND** `slackLists.items.list` is not called

#### Scenario: Write denied to a requester who cannot see the List

- **WHEN** a dev asks Clack to add an item to a List shared only to a private channel they are not in
- **THEN** `add_list_items` returns the file-access-denied message
- **AND** `slackLists.items.create` is not called

#### Scenario: Bot has read-only access

- **WHEN** the access check allows the requester and reports the bot's access as `read`
- **THEN** `add_list_items` returns an error saying Clack can only read that List
- **AND** `slackLists.items.create` is not called

### Requirement: Reading a List

`read_list` SHALL return the List's title, its columns (name, type, and option labels for select columns) and one page of items, each with its id and its cells keyed by column name, select cells rendered as option labels. `get_list_item` SHALL return one item in the same rendering, taking the item id from its argument or from the URL's `record_id`; with neither it SHALL return an error without a Slack call.

#### Scenario: Read

- **WHEN** the requester may see a List with a `Status` select column and an `Owner` user column
- **THEN** `read_list` returns both columns with the `Status` option labels
- **AND** each item shows `Status` as a label and `Owner` as user ids

#### Scenario: Page size and contents

- **WHEN** `read_list` returns a page
- **THEN** the page size defaults to 50 and is capped at 100
- **AND** the page holds the List's active items, or its archived items when the caller asks for them

#### Scenario: More items

- **WHEN** the List holds more items than the page size
- **THEN** the result carries a cursor that returns the next page

#### Scenario: Unmodelled cell type

- **WHEN** an item has a cell in a `vote` column
- **THEN** the cell is rendered from Slack's plain-text value

#### Scenario: Archived items

- **WHEN** `read_list` is called with `archived: true`
- **THEN** the page holds the List's archived items and no active item

#### Scenario: Oversized result

- **WHEN** a page of items serializes to more than 100,000 characters
- **THEN** the result is cut at an item boundary with a note saying so, telling Claude to page with a smaller limit

#### Scenario: Get one item

- **WHEN** `get_list_item` is given a List id and an item id
- **THEN** it returns that item's cells keyed by column name

#### Scenario: No item id given

- **WHEN** `get_list_item` is given a List reference with no item id and no `record_id`
- **THEN** the tool returns an error and makes no Slack call

### Requirement: Cell translation

Write tools SHALL take cells as `{ column, value }` pairs and SHALL resolve each against the List's schema, matching a column by name, case-insensitively, then by key, and coercing the value to the column's cell type. An unknown column, an ambiguous column, an unknown select option, a value that cannot be coerced, or a column type that cannot be written SHALL be a problem; with any problem the tool SHALL write nothing and return every problem.

#### Scenario: Coercion by cell type

- **WHEN** a value is coerced to its column's cell type
- **THEN** it accepts plain text for text columns, option label or value for select columns, `YYYY-MM-DD` for date columns, user ids or user mentions for user columns, channel ids or channel mentions for channel columns, numbers, booleans, ratings within the column's maximum, emails, phone numbers and link URLs

#### Scenario: Select by label

- **WHEN** `Status` is set to `"Done"` and the column has an option labelled `Done`
- **THEN** the cell sent to Slack carries that option's value

#### Scenario: User mention

- **WHEN** `Owner` is set to `"<@U0123>"`
- **THEN** the cell sent to Slack is a user cell with `U0123`

#### Scenario: Unknown column

- **WHEN** a pair names a column the List does not have
- **THEN** the tool returns an error listing the List's column names
- **AND** no item is created or updated

#### Scenario: Ambiguous column

- **WHEN** a pair names a column that matches two columns of the List
- **THEN** the tool returns an error listing the List's column names
- **AND** no item is created or updated

#### Scenario: Unknown option

- **WHEN** `Status` is set to `"Shipped"` and no such option exists
- **THEN** the tool returns an error listing the column's option labels

#### Scenario: Read-only column type

- **WHEN** a pair targets an attachment column
- **THEN** the tool returns an error naming the column and its type

#### Scenario: Several problems

- **WHEN** one call has an unknown column and an invalid date
- **THEN** the error names both and nothing is written

### Requirement: Adding items

`add_list_items` SHALL create up to 20 items per call, one Slack call per item, after translating every item. A Slack failure SHALL stop the remaining creations, and the result SHALL name the items created and the item that failed.

#### Scenario: Add

- **WHEN** a dev adds two valid items
- **THEN** two items are created and the result carries their ids

#### Scenario: Failure mid-batch

- **WHEN** the second of three creations fails
- **THEN** the third is not attempted
- **AND** the result names the first item's id and the failure of the second

#### Scenario: Too many items

- **WHEN** a call carries 21 items
- **THEN** it is refused without a Slack call

### Requirement: Updating items

`update_list_items` SHALL set cells on existing items from `{ item_id, fields }` entries in one Slack call. A call totalling more than 100 cells SHALL be refused without a Slack call.

#### Scenario: Update

- **WHEN** a dev sets `Status` on two items
- **THEN** one `slackLists.items.update` call carries both cells

#### Scenario: Too many cells

- **WHEN** a call totals 101 cells
- **THEN** it is refused without a Slack call

### Requirement: Deleting items with confirmation

`delete_list_items` SHALL NOT delete anything itself. After the requester file-access check and the bot-access check, it SHALL stage a deletion of up to 50 items of one List, shown to the user as a confirm button, and SHALL return each item's title so the response names what will be deleted. The deletion SHALL run only when a user clicks the button and SHALL never be auto-executed.

#### Scenario: Click gate

- **WHEN** a user clicks the confirm button
- **THEN** the deletion runs only when the clicking user meets `lists.writeRole` and passes the requester file-access check

#### Scenario: Staged

- **WHEN** a dev asks Clack to delete three items
- **THEN** the tool returns the three items' titles and the response carries a confirm button
- **AND** `slackLists.items.deleteMultiple` has not been called

#### Scenario: Unknown item

- **WHEN** one of the item ids is not in the List
- **THEN** the tool returns an error naming that id
- **AND** nothing is staged (an item id not in the List is refused without staging)

#### Scenario: Marked for automatic execution

- **WHEN** the response marks the deletion action as automatic
- **THEN** the confirm button is still shown and nothing is deleted before a click

#### Scenario: Confirmed

- **WHEN** that dev clicks the button
- **THEN** the three items are deleted

#### Scenario: Clicked by someone below the threshold

- **WHEN** a member clicks the button and `writeRole` is `"dev"`
- **THEN** nothing is deleted and the member is told they cannot confirm it

#### Scenario: Clicked by someone who cannot see the List

- **WHEN** a dev clicks the button and fails the requester file-access check
- **THEN** nothing is deleted and the dev is told they cannot access that List

#### Scenario: Too many items to delete

- **WHEN** a call names 51 items
- **THEN** it is refused and nothing is staged

#### Scenario: Bot cannot write while staging

- **WHEN** the access check reports the bot's access as `read`
- **THEN** `delete_list_items` returns an error saying Clack can only read that List
- **AND** nothing is staged

### Requirement: Creating a List

`create_list` SHALL create a List from a name, an optional description, column definitions and an optional todo mode; the first column SHALL be a text column and the primary column, column types SHALL be limited to the writable types, and column names SHALL be unique, case-insensitively. It SHALL record a session access grant for the List and return its id and permalink. It SHALL NOT transfer ownership or grant access to individual users.

#### Scenario: Shared with the session channel

- **WHEN** the session channel is not a DM or group DM
- **THEN** the tool shares the List with that channel at write access
- **AND** a failed share does not fail the tool; the result carries a warning instead

#### Scenario: Created in a channel thread

- **WHEN** a dev asks for a List in a channel thread
- **THEN** the List is created, shared to that channel at write access, granted to the session
- **AND** the result carries its id and permalink

#### Scenario: Created in a DM

- **WHEN** a dev asks for a List in a DM
- **THEN** the List is created and granted to the session
- **AND** no share is attempted

#### Scenario: Share fails

- **WHEN** the channel share returns an error
- **THEN** the result carries the List id, its permalink and a warning naming the failure

#### Scenario: First column is not text

- **WHEN** the first column is a select column
- **THEN** the tool returns an error and creates nothing

#### Scenario: Duplicate column names

- **WHEN** two columns are named `Status` and `status`
- **THEN** the tool returns an error and creates nothing

#### Scenario: Created in a group DM

- **WHEN** a dev asks for a List in a group DM
- **THEN** the List is created and granted to the session
- **AND** no share is attempted

### Requirement: List error reporting

List tools SHALL translate Slack errors into Claude-facing messages that name the remedy: a missing scope SHALL say the manifest must be re-uploaded and the app reinstalled; a plan error SHALL say Lists need a paid plan; not-found, access, invalid-argument and rate-limit errors SHALL each have their own message. Any other error SHALL be reported with Slack's error code.

#### Scenario: Free plan

- **WHEN** a List call fails with a paid-plan-required error
- **THEN** the tool error says Lists need a paid Slack plan

#### Scenario: Unmapped error

- **WHEN** a List call fails with `internal_error`
- **THEN** the tool error names the List operation and `internal_error`

#### Scenario: Stale token

- **WHEN** a List call fails with `missing_scope`
- **THEN** the tool error says the Slack app manifest must be re-uploaded and the app reinstalled

#### Scenario: Rate limited

- **WHEN** a List call fails with `ratelimited`
- **THEN** the tool error says to retry later with fewer items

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

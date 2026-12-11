# google-doc-reading Specification

## Purpose
How the google plugin's `read_drive_file` tool turns a Google Doc into readable parts: reading every tab through the Google Docs API, rendering each tab as Markdown, returning a small Doc whole or a large one as an outline, and selecting and paging a tab or a section.

## Requirements

### Requirement: Doc retrieval
`read_drive_file` SHALL read a Google Doc's name and type through Drive file metadata and its content, every tab included, through the Google Docs API, both via `sdk.connections.fetch`. It SHALL NOT use Drive's export for a Doc. Each call SHALL read the Doc afresh; nothing is cached between calls.

#### Scenario: Multi-tab Doc
- **WHEN** `read_drive_file` reads a Doc with three tabs
- **THEN** the content of all three tabs is available to the outline and to part selection

#### Scenario: Docs API not enabled
- **WHEN** the Docs API answers 403 because it is not enabled for the OAuth client's Cloud project
- **THEN** the tool returns that the Google Docs API is not enabled for this deployment, not "not found or you don't have access"

#### Scenario: No access through the Docs API
- **WHEN** the Docs API answers 403 for another reason, or 404
- **THEN** the tool returns "not found or you don't have access"

### Requirement: Markdown per tab
Each tab's content SHALL be rendered as Markdown: Title, Subtitle and Heading 1–6 paragraphs as headings, bold, italic and links inline, bulleted and numbered lists with their nesting, tables as Markdown tables, horizontal rules as `---`, and images as an `[image]` placeholder (with alt text when present). Nested tabs SHALL be separate tabs named by their path (`Parent / Child`). An element with no rendering SHALL be omitted without failing the call.

#### Scenario: Headings and lists
- **WHEN** a tab holds a Heading 2, a paragraph with a link, and a two-level bulleted list
- **THEN** the Markdown holds a `##` heading, the link as `[text](url)`, and the list with its second level indented

#### Scenario: Table
- **WHEN** a tab holds a 3x2 table
- **THEN** the Markdown holds a table with a header row and two body rows, cell text kept on one line

#### Scenario: Nested tab
- **WHEN** a tab "Specs" has a child tab "API"
- **THEN** the child is a tab of its own named "Specs / API"

#### Scenario: Unsupported element
- **WHEN** a tab holds an equation between two paragraphs
- **THEN** both paragraphs are rendered and the equation is left out

### Requirement: Whole small Doc
When no `tab`, `section` or `offset` is given and the Markdown of every tab together fits one page (50,000 characters), `read_drive_file` SHALL return all of a Doc, each tab under a heading naming it when the Doc has more than one tab.

#### Scenario: Short single-tab Doc
- **WHEN** a 4,000-character single-tab Doc is read with only `file`
- **THEN** the result holds its whole Markdown and no outline

#### Scenario: Short multi-tab Doc
- **WHEN** a Doc with two short tabs is read with only `file`
- **THEN** the result holds both tabs' Markdown, each under a heading with the tab's name

### Requirement: Outline for a large Doc
When no part is selected and the Doc exceeds one page, `read_drive_file` SHALL return an outline (each tab with its id, title and size in characters, and each tab's headings with level and section size) plus the first page of the first tab, and SHALL say how to select a tab or a section. The outline SHALL list at most 300 headings, with a note when it is cut.

#### Scenario: Large Doc first read
- **WHEN** a Doc whose tabs total 180,000 characters is read with only `file`
- **THEN** the result holds the outline, the first page of the first tab, and a `nextOffset` for that tab

#### Scenario: Very many headings
- **WHEN** a large Doc's tabs hold 1,200 headings together
- **THEN** the outline lists the first 300 and notes that the rest were left out

### Requirement: Part selection
`tab` SHALL select a tab by exact title, path, or tab id (case-insensitive on titles). A Docs link with a `tab=` parameter SHALL select that tab when `tab` is absent. `section` SHALL select one heading's content with its subsections, up to the next heading of the same or higher level, within the selected tab or across all tabs when none is selected. Exact heading matches SHALL win over prefix matches.

#### Scenario: Tab from the link
- **WHEN** `read_drive_file` is given a link ending in `?tab=t.abc123` and no `tab` argument
- **THEN** the tab with id `t.abc123` is read

#### Scenario: Section with subsections
- **WHEN** `section` is "Rollout" and that Heading 2 is followed by two Heading 3s and then another Heading 2
- **THEN** the result holds the "Rollout" heading, both Heading 3 parts, and nothing from the next Heading 2

#### Scenario: Prefix match
- **WHEN** `section` is "Roll" and no heading is exactly "Roll" but one is "Rollout plan"
- **THEN** the "Rollout plan" part is returned

#### Scenario: Ambiguous tab
- **WHEN** `tab` is a title that two nested tabs share
- **THEN** the tool refuses and lists each match with its path and id

#### Scenario: Unknown part
- **WHEN** `tab` or `section` matches nothing
- **THEN** the tool refuses and lists the available tabs, or the headings of the selected tab

#### Scenario: Ambiguous section
- **WHEN** `section` matches headings in two places
- **THEN** the tool refuses and lists each match with its tab, so the call can add `tab`

#### Scenario: Duplicate headings in one tab
- **WHEN** `tab` is given and two of its headings are both "Overview"
- **THEN** the tool refuses and lists each match with its character offset in the tab, so the call can read the tab from that `offset`

### Requirement: Paging a long part
A selected part (or the first tab of an outline) longer than one page SHALL be returned one page at a time, cut at a line boundary (or at the page size when one line is longer than a page), with `nextOffset` while content remains. `offset` SHALL resume the same part at that character position; an `offset` past the end SHALL be refused with the part's length.

#### Scenario: Next page
- **WHEN** a 120,000-character tab is read with `tab` and then with `tab` and the returned `nextOffset`
- **THEN** the second result starts where the first ended, and the third page is the last one, with no `nextOffset`

#### Scenario: Offset past the end
- **WHEN** `offset` is larger than the selected part's length
- **THEN** the tool refuses and states the part's length

#### Scenario: Line longer than a page
- **WHEN** a part is one 70,000-character line
- **THEN** the first page holds its first 50,000 characters and `nextOffset` is 50,000

### Requirement: Shortcut to a Doc
When the file `read_drive_file` is given is a Drive shortcut whose target is a Google Doc, `read_drive_file` SHALL read the target through the same metadata call (`shortcutDetails`) as if its id had been given. The shared resource recorded for the read SHALL be the id the call was given. Shortcuts to other types follow `google-drive-file-reading`.

#### Scenario: Shortcut found by search
- **WHEN** `read_drive_file` is given the id of a shortcut to a Google Doc
- **THEN** it returns the target Doc, or its outline and first page, as Markdown

#### Scenario: Shortcut to another file type
- **WHEN** the shortcut's target is not a Google Doc
- **THEN** the Doc reading does not apply, and the target is read by its own type

### Requirement: Docs are read without pending suggestions

`read_drive_file` SHALL read a Doc as it reads with every pending suggestion rejected, so no suggested insertion, deletion or suggester appears in its output.

#### Scenario: Doc with a pending suggestion

- **WHEN** a Doc holds a paragraph with another user's unaccepted suggested insertion
- **THEN** `read_drive_file` returns the paragraph without the suggested text

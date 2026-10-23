## ADDED Requirements

### Requirement: Shortcut to a Doc
When the file `read_doc` is given is a Drive shortcut, `read_doc` SHALL read its target through the same metadata call (`shortcutDetails`) and, when the target is a Google Doc, read that Doc as if its id had been given. The shared resource recorded for the read SHALL be the id the call was given.

#### Scenario: Shortcut found by search
- **WHEN** `read_doc` is given the id of a shortcut to a Google Doc
- **THEN** it returns the target Doc, or its outline and first page, as Markdown

#### Scenario: Shortcut to another file type
- **WHEN** the shortcut's target is not a Google Doc
- **THEN** the tool returns that only Google Docs are supported, naming the target's type

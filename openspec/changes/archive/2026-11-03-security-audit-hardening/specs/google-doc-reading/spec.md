## ADDED Requirements

### Requirement: Docs are read without pending suggestions

`read_doc` SHALL read a Doc as it reads with every pending suggestion rejected, so no suggested insertion, deletion or suggester appears in its output.

#### Scenario: Doc with a pending suggestion

- **WHEN** a Doc holds a paragraph with another user's unaccepted suggested insertion
- **THEN** `read_doc` returns the paragraph without the suggested text

## ADDED Requirements

### Requirement: post_questions checks the composed message against Slack's block limit

Before posting any item, `post_questions` SHALL count each item's message as it will be posted (authored blocks plus the answer buttons, worth line and inline hint it adds, with each container counted as one block plus its children) and SHALL refuse the whole call, posting nothing and changing no record, when any item exceeds Slack's 50-block message limit. The error SHALL name the item and its count.

#### Scenario: Added blocks push an item over the limit

- **GIVEN** an item whose authored blocks number 49 and whose question is worth 3 points
- **WHEN** `post_questions` is called with it
- **THEN** the call returns an error naming that item and a count of 51 against the 50-block limit
- **AND** no Slack message is posted and no question record changes

#### Scenario: Item within the limit posts

- **GIVEN** an item whose posted message counts 12 blocks
- **WHEN** `post_questions` is called with it
- **THEN** the item is posted

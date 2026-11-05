## MODIFIED Requirements

### Requirement: Static reveal edit of the original question message

The static reveal edit of a question's original Slack message SHALL be performed by the `refresh_question_cards` tool (`trivia-card-projection`): each projection SHALL edit the message exactly once (`chat.update`) into a final, static state rebuilt deterministically from the question's stored `postedBlocks`. The rebuilt message SHALL preserve the original card body and remove the answer-actions block.

#### Scenario: Answer compute does not edit the card

- **WHEN** the answer-compute tool runs
- **THEN** it does not perform the reveal edit; only `refresh_question_cards` does

#### Scenario: Re-projection reconciles the card

- **GIVEN** a question card already edited at reveal
- **WHEN** `answers.json` changes and `refresh_question_cards` re-projects the question
- **THEN** the card is reconciled to the new state, the edit being a re-runnable snapshot of current file state

#### Scenario: Original card body is preserved

- **WHEN** a question message is edited at reveal
- **THEN** the blocks above the answer-actions block (header, warm-up, card, image, closer) are unchanged from `postedBlocks`

#### Scenario: Rebuild is from postedBlocks, not current Slack state

- **WHEN** the reveal edit runs
- **THEN** the new block array is derived from the stored `postedBlocks` plus the appended static results footer and single "See your answer" button
- **AND** any live "Answered: …" roster footer or divider previously appended by live-phase edits is not carried over
- **AND** the message's current Slack state is never used, so repeated edits cannot accumulate stale blocks

#### Scenario: Legacy question without postedBlocks skips the edit

- **WHEN** a processed question has no stored `postedBlocks`
- **THEN** the reveal edit is skipped, a warning is logged, and `refresh_question_cards` reports the question as skipped
- **AND** reveal processing otherwise completes normally

#### Scenario: Message update failure is non-fatal

- **WHEN** the `chat.update` for the reveal edit fails (e.g. `invalid_blocks`, message deleted, rate limit)
- **THEN** the failure is logged with the question id, the Slack error and Slack's detail messages when present
- **AND** `refresh_question_cards` reports the question in `errors`, not in `edited`
- **AND** the reveal payload, leaderboard, and season status still return successfully

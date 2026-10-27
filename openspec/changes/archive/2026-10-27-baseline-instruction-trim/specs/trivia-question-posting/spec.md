## MODIFIED Requirements

### Requirement: Question-thread creationContext guides replies by question state

The question thread's `creationContext` SHALL instruct Clack, on each human reply in the thread, to re-read the ORIGINAL question message before responding and to answer according to whether that message still shows the question as pending or shows the revealed answer. It SHALL embed the follow-ups section defined by `trivia-verdict-contests`, which governs a revealed question.

#### Scenario: Pending question leans toward clarification

- **GIVEN** the original message still shows the question as PENDING (it has not yet been edited to reveal the answer)
- **WHEN** a human replies in the thread
- **THEN** the `creationContext` directs Clack to lean toward answering a clarification request with the extra precision the asker needs
- **AND** to treat a PUBLIC request for more detail on a pending question as public information shared with the whole game — NOT cheating

#### Scenario: Revealed question stops answer help but discusses contests

- **GIVEN** the original message shows the revealed answer
- **WHEN** a human replies in the thread
- **THEN** the `creationContext` directs Clack to stop giving clarification help aimed at answering the question
- **AND** to keep discussing and evaluating the revealed verdict when a player contests it, per the follow-ups section it embeds

#### Scenario: Follow-ups section is embedded

- **WHEN** `post_questions` engages a posted question's thread
- **THEN** the `creationContext` it registers contains the follow-ups section text

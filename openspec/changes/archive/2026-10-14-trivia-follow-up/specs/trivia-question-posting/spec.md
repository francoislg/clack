## MODIFIED Requirements

### Requirement: Posted Question Threads Engage Clarification Replies

When `post_questions` posts a question message, it SHALL engage that message's thread via `sdk.engageThread` with a non-`"off"` attention level and a pending-aware clarification `creationContext`. Posting SHALL remain functional when no engagement is desired: an attention level of `"off"` (or a deployment that does not opt in) leaves posting behavior unchanged.

#### Scenario: Posting a question seeds an engaged thread

- **WHEN** `post_questions` posts a question whose message timestamp is `1700000000.000500` in channel `C1`
- **THEN** it calls `sdk.engageThread("C1", "1700000000.000500", { attentionLevel: <non-off>, creationContext: <clarification context> })`

#### Scenario: Pending-question clarification is answered

- **GIVEN** a posted question thread that is still pending (the original message does not yet show the answer)
- **WHEN** a player replies "do you mean by area or by population?" in that thread
- **THEN** Clack answers the clarification with the needed precision
- **AND** does not flag it as cheating

#### Scenario: Answered question thread stops helping

- **GIVEN** the original question message now shows the revealed answer
- **WHEN** a player replies asking for more detail
- **THEN** Clack does not continue providing answer-revealing help (per the re-read-original-message instruction; the time-decay backstop also applies)

#### Scenario: Revealed verdict can be contested in the thread

- **GIVEN** the original question message now shows the revealed answer
- **WHEN** a player replies contesting the verdict on their answer
- **THEN** Clack evaluates the contest on its merits per the follow-ups section of `trivia-check` instead of declining to discuss it

#### Scenario: Thread context embeds the shared contest guidance

- **WHEN** `post_questions` builds the `creationContext`
- **THEN** it refers to the follow-ups section of the `trivia-check` instruction for contests and questions about other players' answers
- **AND** it does not embed that section's text

### Requirement: Question-thread creationContext guides replies by question state

The question thread's `creationContext` SHALL instruct Clack, on each human reply in the thread, to re-read the ORIGINAL question message before responding and to answer according to whether that message still shows the question as pending or shows the revealed answer. For a revealed question, it SHALL refer Clack to the follow-ups section of the `trivia-check` instruction.

#### Scenario: Pending question leans toward clarification

- **GIVEN** the original message still shows the question as PENDING (it has not yet been edited to reveal the answer)
- **WHEN** a human replies in the thread
- **THEN** the `creationContext` directs Clack to lean toward answering a clarification request with the extra precision the asker needs
- **AND** to treat a PUBLIC request for more detail on a pending question as public information shared with the whole game — NOT cheating

#### Scenario: Revealed question stops answer help but discusses contests

- **GIVEN** the original message shows the revealed answer
- **WHEN** a human replies in the thread
- **THEN** the `creationContext` directs Clack to stop giving clarification help aimed at answering the question
- **AND** to keep discussing and evaluating the revealed verdict when a player contests it, per the follow-ups section of `trivia-check`

### Requirement: Question-thread creationContext matches the cheating-detection carve-out

The `creationContext` SHALL match the `trivia-cheating-detection` carve-out: both describe the same boundary (clarification of a pending question is allowed; fishing for the answer is cheating) using the same examples, so they cannot drift. As it also reaches the thread's pre-analysis judge, the gate SHALL see the same pending-vs-revealed boundary when deciding whether to engage a reply.

#### Scenario: Pre-analysis judge sees the pending-vs-revealed boundary

- **WHEN** the thread's pre-analysis judge decides whether to engage a reply on a posted question thread
- **THEN** it receives the `creationContext` with the same pending-vs-revealed boundary and examples as the `trivia-cheating-detection` carve-out

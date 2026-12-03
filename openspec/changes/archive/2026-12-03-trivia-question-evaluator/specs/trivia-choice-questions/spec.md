# Spec Delta

## MODIFIED Requirements

### Requirement: Choice-path distractor plausibility gate

The choice-path prompt SHALL include a REQUIRED distractor plausibility gate: Claude rates each option (correct + every distractor) 1–10 on "how plausible does this sound as the correct answer to someone who doesn't know the topic" (NOT "how true is it"), reading the statement and every option together, so that an annotation, pattern or contrast between options that points at one of them counts against the set. If any gate condition fails, the prompt SHALL instruct Claude to rewrite **only the failing distractor(s)**, never the correct answer.

#### Scenario: Gate conditions

- **WHEN** the choice-path prompt describes the distractor plausibility gate
- **THEN** the gate has four conditions: (a) correct answer plausibility ≥ 5; (b) highest distractor plausibility ≥ 4; (c) `correct − highest_distractor ≤ 4` (the gap is small); (d) every distractor plausibility ≥ 2

#### Scenario: Retry budget exhausted

- **WHEN** the gate still fails after 3 distractor-rewrite passes (the retry budget)
- **THEN** the prompt instructs Claude to abandon the question and re-roll from `get_ideas`

#### Scenario: Options are rated as a set

- **WHEN** the choice-path prompt describes how to rate the options
- **THEN** it tells Claude to rate them with the statement and every option in view, as a player who doesn't know the topic
- **AND** it names annotations that encode the tested property (a parenthetical, a clarifier) as a reason the correct option rates higher than the rest

# Spec Delta

## ADDED Requirements

### Requirement: remember updates sections of what

The `remember` tool SHALL accept an optional `sections` argument (an array of `{ name, body }`) and an optional `removeSections` argument (an array of names). They SHALL change only the named `## <name>` sections of the entry's `what`, leaving every other part of `what` unchanged. They SHALL be available for every memory id.

#### Scenario: Named section is replaced, the rest is kept

- **GIVEN** an entry whose `what` holds a preamble line and the sections "Services", "Prerequisites" and "Quirks"
- **WHEN** `remember` is called for that id with `sections: [{ name: "Quirks", body: "- port 4123 is taken by the api" }]`
- **THEN** the "Quirks" section's body is the given body
- **AND** the preamble, "Services" and "Prerequisites" are byte-for-byte unchanged and stay in their order

#### Scenario: Unknown name appends a section

- **GIVEN** an entry with the sections "Services" and "Quirks"
- **WHEN** `remember` is called with `sections: [{ name: "Doc sources", body: "- README.md" }]`
- **THEN** a "## Doc sources" section holding that body is appended after "Quirks"

#### Scenario: Several sections in one call

- **GIVEN** an entry with the sections "Services" and "Quirks"
- **WHEN** `remember` is called with `sections: [{ name: "Quirks", body: "- port 4123" }, { name: "Doc sources", body: "- README.md" }]`
- **THEN** "Quirks" is replaced in place and "Doc sources" is appended after it
- **AND** "Services" is unchanged

#### Scenario: Same name twice in sections

- **WHEN** `sections` names "Quirks" twice in one call
- **THEN** the stored "Quirks" section holds the last body given

#### Scenario: Same name in removeSections and sections

- **GIVEN** an entry with the sections "Services" and "Quirks"
- **WHEN** `remember` is called with `removeSections: ["Quirks"]` and `sections: [{ name: "Quirks", body: "- new" }]`
- **THEN** removals apply first, so "Quirks" is removed and then appended after "Services" with the given body
- **AND** the result reports "Quirks" as `removed` and then `appended`

#### Scenario: Section is removed

- **GIVEN** an entry with the sections "Services" and "Quirks"
- **WHEN** `remember` is called with `removeSections: ["Quirks"]`
- **THEN** the "Quirks" heading and its body are gone and "Services" is unchanged

#### Scenario: Other fields keep omit-to-keep semantics

- **WHEN** `remember` is called with `sections` and without `why`, `staleAfter`, `nextSteps`, `references` or `linkedMemories`
- **THEN** those fields keep their prior values

#### Scenario: Section update on a missing entry creates it

- **GIVEN** no entry exists for the id
- **WHEN** `remember` is called with `sections` naming "Services" and "Quirks"
- **THEN** an entry is created whose `what` holds those two sections in the order given

#### Scenario: removeSections alone on a missing entry

- **GIVEN** no entry exists for the id
- **WHEN** `remember` is called with only `removeSections: ["Quirks"]`
- **THEN** the write succeeds, the entry is created with an empty `what`, and the result carries a `warning` naming "Quirks" as not found

#### Scenario: Not limited to setup memories

- **GIVEN** an entry `note:release-checklist` whose `what` holds the sections "Steps" and "Owners"
- **WHEN** `remember` is called for that id with `sections: [{ name: "Owners", body: "- release captain" }]`
- **THEN** "Owners" holds the given body and "Steps" is unchanged

### Requirement: Section boundaries in what

A section of `what` SHALL start at a line `## <name>` that sits outside a fenced code block, and SHALL run up to the next such line or the end of `what`. Text before the first section heading SHALL be the preamble, which no section update touches. Section names SHALL match after trimming and ignoring case.

#### Scenario: Subsections stay inside their section

- **GIVEN** a "Services" section that contains `### web` and `### api` subsections
- **WHEN** "Quirks" is replaced
- **THEN** both subsections stay in "Services" unchanged
- **AND** replacing "Services" replaces both subsections with the given body

#### Scenario: Heading inside a code fence is not a boundary

- **GIVEN** a "Quirks" section holding a fenced code block that contains a line `## not a heading`
- **WHEN** "Quirks" is located
- **THEN** that line is part of the "Quirks" body and does not start a section

#### Scenario: Name matching ignores case and padding

- **GIVEN** an entry with a section `## Doc sources`
- **WHEN** `remember` is called with `sections: [{ name: " doc Sources ", body: "..." }]`
- **THEN** the existing section is replaced and no new section is appended
- **AND** the replaced section keeps its existing heading text

#### Scenario: Duplicate headings in the stored what

- **GIVEN** a `what` holding two `## Quirks` sections
- **WHEN** "Quirks" is replaced
- **THEN** the first one is replaced and the second one is left as it is

### Requirement: Section update validation

The `remember` tool SHALL return an error result without writing anything when a call combines `what` with `sections` or `removeSections`, or when a section body contains a top-level `## ` heading line outside a fenced code block other than a single leading `## <name>` line matching the section's own name. That leading line SHALL be removed before the body is stored.

#### Scenario: what and sections together

- **WHEN** `remember` is called with both `what` and `sections`
- **THEN** the result is an error naming the conflict and the stored entry is unchanged

#### Scenario: Body with a nested top-level heading

- **WHEN** a `sections` body contains a line `## Ports` outside a code fence
- **THEN** the result is an error telling the caller to send that part as its own section or use `###`, and nothing is written

#### Scenario: Blank or multi-line section name

- **WHEN** a `sections` name or a `removeSections` name is blank after trimming or contains a line break
- **THEN** the result is an error naming the invalid name, and nothing is written

#### Scenario: Body repeating its own heading

- **WHEN** `remember` is called with `sections: [{ name: "Quirks", body: "## Quirks\n- port 4123" }]`
- **THEN** the stored section has a single `## Quirks` heading followed by `- port 4123`

### Requirement: Section update result

When a `remember` call carries `sections` or `removeSections`, the tool result SHALL include a `sections` list holding each named section with its action: `replaced`, `appended` or `removed`. A name in `removeSections` that the entry does not hold SHALL leave the entry unchanged for that name and add a `warning` naming it. The write SHALL succeed.

#### Scenario: Result lists each action

- **WHEN** a call replaces "Quirks", appends "Doc sources" and removes "Legacy"
- **THEN** the result's `sections` list holds `Quirks: replaced`, `Doc sources: appended` and `Legacy: removed`

#### Scenario: Same name twice in removeSections

- **WHEN** `removeSections` names "Legacy" twice and the entry holds a "Legacy" section
- **THEN** the section is removed once, reported once as `removed`, and no `warning` names it

#### Scenario: Removing a missing section

- **GIVEN** an entry with no "Legacy" section
- **WHEN** `remember` is called with `removeSections: ["Legacy"]`
- **THEN** the write succeeds, `what` is unchanged, and the result carries a `warning` naming "Legacy" as not found

### Requirement: Concurrent section updates merge per section

The system SHALL apply a section update against the entry as stored at write time, within the memory store's serialized writes, so two section updates to the same entry that name different sections both persist.

#### Scenario: Two runs update different sections

- **GIVEN** an entry with the sections "Services" and "Quirks"
- **WHEN** one call replaces "Services" and a concurrent call replaces "Quirks"
- **THEN** the stored `what` holds both new bodies

#### Scenario: Two runs update the same section

- **GIVEN** an entry with a "Quirks" section
- **WHEN** two concurrent calls both replace "Quirks" with different bodies
- **THEN** the stored "Quirks" section holds exactly one call's complete body, the one written last, never a mix of the two

## MODIFIED Requirements

### Requirement: Replaced-entry feedback on remember

When a `remember` call overwrites an existing entry's `what` (the argument was explicitly provided and a prior entry existed), the tool result SHALL include a `replaced: { previousWhatLength, newWhatLength }` field alongside the existing `{ ok, id, updatedAt }`. When the overwrite is a drastic shrink, the result SHALL additionally carry a `warning` string. The feedback SHALL be advisory: the write always succeeds.

#### Scenario: Feedback is generic

- **WHEN** `remember` overwrites any entry's `what`
- **THEN** the feedback is computed for every id, with no special-casing of setup-memory id patterns

#### Scenario: Feedback computed in the tool layer

- **WHEN** `remember` computes the feedback
- **THEN** `rememberCore` exposes the previous entry to the tool layer
- **AND** the threshold constants and warning phrasing live in the tool

#### Scenario: Overwrite echoes replaced lengths

- **GIVEN** an entry whose `what` is 3,000 characters
- **WHEN** `remember` is called with the same id and a new 2,800-character `what`
- **THEN** the result includes `replaced: { previousWhatLength: 3000, newWhatLength: 2800 }` and no `warning`

#### Scenario: Drastic shrink warns

- **GIVEN** an entry whose `what` is 3,000 characters
- **WHEN** `remember` is called with the same id and a 90-character `what`
- **THEN** the write succeeds, and the result carries `replaced` plus a `warning` that a full-bodied entry may have been unintentionally summarized
- **AND** replace semantics are unchanged: the new `what` is stored as given
- **AND** a drastic shrink is defined as previous `what` longer than 500 characters AND new `what` shorter than 25% of the previous length
- **AND** the `warning` tells the caller it may have unintentionally replaced a full-bodied entry with a summary and to re-issue the full content if so

#### Scenario: Small entries never warn

- **GIVEN** an entry whose `what` is a 120-character one-liner
- **WHEN** `remember` overwrites it with a 20-character `what`
- **THEN** the result includes `replaced` but no `warning`, the previous length being under the 500-character floor

#### Scenario: Boundary values do not warn

- **GIVEN** an entry whose `what` is exactly 500 characters
- **WHEN** `remember` overwrites it with a 100-character `what`
- **THEN** no `warning` is emitted, 500 not being strictly greater than the floor
- **GIVEN** an entry whose `what` is 1,000 characters
- **WHEN** `remember` overwrites it with a 250-character `what` (exactly 25%)
- **THEN** no `warning` is emitted, the new length not being strictly below a quarter of the previous

#### Scenario: First create and omitted what produce no feedback

- **WHEN** `remember` is called with a new id, or with an existing id but no `what` argument
- **THEN** the result contains no `replaced` field and no `warning` (omit-keeps-prior produces no `replaced` block)

#### Scenario: Section updates produce no shrink feedback

- **GIVEN** an entry whose `what` is 3,000 characters
- **WHEN** `remember` removes a 2,500-character section through `removeSections`
- **THEN** the result contains no `replaced` field and no shrink `warning`, the per-section `sections` list being the feedback for that call

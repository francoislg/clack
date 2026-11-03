## ADDED Requirements

### Requirement: Gmail labels name no mail content
Task-card labels of Gmail tools SHALL not include queries, senders, subjects, message ids or thread ids.

#### Scenario: Search in a public thread
- **WHEN** a requester searches their mail from a sender in a channel thread
- **THEN** the task card reads "Searching Gmail" without the query or sender

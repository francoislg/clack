## ADDED Requirements

### Requirement: Worker text leaving the process is scrubbed

Text a worker or tester tool sends out of the process on Claude's behalf SHALL be scrubbed of known credential values first: `report_status` messages, `ensure_pr` titles and bodies, and review or comment text the worker tools post.

#### Scenario: Status message quoting a token

- **WHEN** a worker calls `report_status` with a message containing a registered credential value
- **THEN** the Slack message shows `[redacted]` in its place

#### Scenario: PR body quoting a token

- **WHEN** a worker calls `ensure_pr` with a body containing a registered credential value
- **THEN** the PR created on GitHub carries `[redacted]` in its place

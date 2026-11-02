## ADDED Requirements

### Requirement: Interrupted Sessions Are Announced in Their Thread

When startup restoration marks a mid-execution session without a PR as `failed`, the system SHALL post a localized notice in that session's thread, once Slack is connected, saying the run was interrupted by a restart and can be requested again. Each session SHALL be announced once, at the transition to `failed`. A failed post SHALL be logged and SHALL NOT block startup.

#### Scenario: Tester run killed by a deploy

- **GIVEN** a persisted tester session with status `executing`, valid `channel` and `threadTs`, and no `prUrl`
- **WHEN** the system starts up
- **THEN** the session is marked `failed` on disk
- **AND** after Slack connects, the thread receives the localized "interrupted by a restart" notice

#### Scenario: Change run killed by a deploy

- **GIVEN** a persisted change session with status `executing` and no `prUrl`
- **WHEN** the system starts up
- **THEN** the session is marked `failed`, its worktree is preserved, and its thread receives the same notice

#### Scenario: Already-failed sessions are not announced again

- **GIVEN** a persisted session whose status is already `failed`
- **WHEN** the system starts up
- **THEN** no notice is posted for it

#### Scenario: Sessions without Slack references

- **GIVEN** a session marked failed that lacks `channel` or `threadTs`
- **WHEN** the system starts up
- **THEN** no notice is posted and no error is logged

#### Scenario: Notice post fails

- **WHEN** posting the notice fails (channel archived, bot removed, Slack error)
- **THEN** the failure is logged as a warning
- **AND** startup and the other notices continue

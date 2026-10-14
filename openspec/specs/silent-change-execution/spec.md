# silent-change-execution Specification

## Purpose

Support suppressing Slack output for change executions triggered by cron jobs, allowing autonomous work to happen silently while GitHub side-effects remain fully visible.

## Requirements

### Requirement: Silent cron-triggered change execution

A cron job specification SHALL support a `silent` flag. A silent fire SHALL suppress ALL Slack output for that run, regardless of whether the run posts a plain answer or executes a change. The flag SHALL only gate the Slack `chat.postMessage` calls: suppression SHALL NOT disable change auto-execution, and the run SHALL retain a real destination channel.

#### Scenario: Suppressed outputs

- **WHEN** a silent fire runs
- **THEN** the `submit_response` delivery message, the worker `report_status` posts, and any change-lifecycle status posts on that path are suppressed

#### Scenario: Silent auto-executed change runs end-to-end

- **GIVEN** a silent cron fire that triggers an auto-executed change action (`submit_response` with `{ type: "change", auto: true }`)
- **WHEN** the change runs
- **THEN** the system executes it end-to-end — acquiring a worktree, committing, pushing, and opening/continuing a pull request — while keeping that output suppressed

#### Scenario: GitHub-side effects are unaffected

- **WHEN** a silent change run pushes a branch, creates a PR, or posts PR/review comments
- **THEN** those GitHub-side effects happen as usual — "silent" means Slack-silent only

#### Scenario: Silent change executes and posts nothing

- **GIVEN** a cron spec marked `silent` whose fire auto-executes a change action against a real channel
- **WHEN** the change runs
- **THEN** the change is executed (commits made and/or a pull request created)
- **AND** no `submit_response` message, `report_status`, or lifecycle status is posted to Slack

#### Scenario: report_status is a no-op under silent execution

- **WHEN** the worker calls `report_status` during a silent change run
- **THEN** the call succeeds without posting any Slack message

#### Scenario: Non-silent execution is unchanged

- **GIVEN** a cron spec without the `silent` flag
- **WHEN** its fire auto-executes a change action
- **THEN** the `submit_response` delivery and `report_status` posts appear in the channel exactly as before

#### Scenario: Silent run is not treated as channelless

- **GIVEN** a silent cron spec with a real destination channel
- **WHEN** the fire stages a change action with `auto: true`
- **THEN** the change auto-executes (it is not treated as a channelless dispatch, which would suppress execution)

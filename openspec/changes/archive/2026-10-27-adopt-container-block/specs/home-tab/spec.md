## ADDED Requirements

### Requirement: Workers Section Groups Lines Into Per-Repo Containers

The Home Tab Workers section SHALL render one full-width collapsible container per repo, in both pool modes. The container title SHALL be the repo name and its subtitle the repo's non-zero counts, each fragment using a Unicode emoji, never a `:shortcode:`, so the subtitle stays within 150 characters. Each worker, queued request or active change SHALL be one child of its repo's container.

#### Scenario: Reusable pool with two repos

- **GIVEN** the reusable pool has workers in repos `api` and `web`
- **WHEN** a dev opens the Home Tab
- **THEN** the Workers section shows one container titled `api` and one titled `web`
- **AND** each container's children are that repo's worker lines followed by its queued requests
- **AND** the section header and the active tester-runs line stay above the containers

#### Scenario: Disposable mode groups active changes by repo

- **GIVEN** the reusable pool is disabled and there are active changes in repos `api` and `web`
- **WHEN** a dev opens the Home Tab
- **THEN** each repo's active changes render as the children of a container titled with that repo
- **AND** the subtitle shows the repo's non-zero active and failed change counts

#### Scenario: Subtitle lists only non-zero counts

- **GIVEN** repo `web` has 1 idle worker and nothing else
- **WHEN** the Home Tab renders
- **THEN** the `web` container subtitle shows the idle count only, never zero counts

#### Scenario: Every count non-zero stays within the limit

- **GIVEN** repo `api` has three-digit idle, busy, initializing, quarantined, failed and queued counts
- **WHEN** the Home Tab renders in English or French
- **THEN** the `api` subtitle shows all six counts and is at most 150 characters

#### Scenario: No workers

- **GIVEN** there are no workers and no active changes
- **WHEN** the Home Tab renders
- **THEN** the Workers section shows its existing empty-state text and no container

### Requirement: Workers Containers Expand When Attention Is Needed

A repo's Workers container SHALL render expanded when the repo has a quarantined or failed worker, or a failed active change in disposable mode, and collapsed otherwise. The quarantined worker's "Discard & restore" button SHALL stay available inside the container, admin-gated as before.

#### Scenario: Quarantined worker expands its repo

- **GIVEN** repo `api` has a quarantined worker and repo `web` has only idle workers
- **WHEN** an admin opens the Home Tab
- **THEN** the `api` container is expanded and shows the "Discard & restore" button next to the quarantined worker
- **AND** the `web` container is collapsed

#### Scenario: Failed worker expands its repo

- **GIVEN** repo `api` has a failed worker and no quarantined worker
- **WHEN** the Home Tab renders
- **THEN** the `api` container is expanded and shows no "Discard & restore" button

#### Scenario: Failed active change expands its repo in disposable mode

- **GIVEN** the reusable pool is disabled and repo `api` has a failed active change
- **WHEN** the Home Tab renders
- **THEN** the `api` container is expanded

#### Scenario: Busy workers alone stay collapsed

- **GIVEN** repo `api` has busy and idle workers only
- **WHEN** the Home Tab renders
- **THEN** the `api` container is collapsed and its subtitle shows the busy and idle counts

### Requirement: Workers Container Overflow Opens A Modal

When a repo has more than 10 lines, its container SHALL show 9 lines, quarantined and failed lines first, then a final child with the hidden-line count and a "View all" button. The button SHALL open a modal listing the repo's lines from the live state at click time, up to Slack's 100-block modal limit, with the same per-line buttons as the container.

#### Scenario: Repo with 14 lines

- **GIVEN** repo `api` has 10 workers and 4 queued requests
- **WHEN** the Home Tab renders
- **THEN** the `api` container holds 10 children: 9 lines and a final child saying 5 more with a "View all" button

#### Scenario: Urgent lines are shown first

- **GIVEN** repo `api` overflows and has a quarantined worker
- **WHEN** the Home Tab renders
- **THEN** the quarantined worker's line, with its "Discard & restore" button, is among the 9 visible lines

#### Scenario: More urgent lines than visible slots

- **GIVEN** repo `api` has 11 quarantined workers
- **WHEN** the Home Tab renders
- **THEN** the container shows 9 quarantined lines and a final child saying 2 more with a "View all" button
- **AND** the modal lists all 11, each with its "Discard & restore" button

#### Scenario: View all opens the full list

- **WHEN** a dev clicks "View all" on the `api` container
- **THEN** a modal opens listing every worker, queued request or active change for `api`, read from the state at click time
- **AND** the modal's title, button and count text are localized through `t()`

#### Scenario: Modal stops at the block limit

- **GIVEN** repo `api` has more lines than fit in a 100-block modal
- **WHEN** a dev clicks "View all"
- **THEN** the modal shows as many lines as fit and ends with a localized line saying how many more are not shown

#### Scenario: View all refuses a viewer below dev

- **GIVEN** a user whose role is below dev, for instance one downgraded after the Home Tab rendered
- **WHEN** they click "View all"
- **THEN** the click is refused and no modal opens

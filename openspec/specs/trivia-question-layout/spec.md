# trivia-question-layout Specification

## Purpose
Defines how a posted trivia question's blocks become a Slack message: the workspace `questionLayout` setting ("card" or "container"), the per-question stamp that keeps each question in the layout it was posted with, and how every card state (live, locked, revealed, invalidated) renders in each layout.

## Requirements

### Requirement: Workspace questionLayout setting

The trivia workspace config SHALL accept `questionLayout: "card" | "container"`, defaulting to `"card"` when absent. It SHALL have no game, season, phase or slot tier. `set_workspace_config` SHALL set it (null clears), and `list_games` SHALL surface it in `workspaceDefaults` when set. An invalid value SHALL fail config parsing with a field-named error.

#### Scenario: Absent setting reads as card

- **GIVEN** a workspace trivia config with no `questionLayout`
- **WHEN** a question is posted
- **THEN** it is posted in card layout

#### Scenario: Admin switches the workspace to container

- **WHEN** an admin calls `set_workspace_config` with `questionLayout: "container"`
- **THEN** the workspace config stores `questionLayout: "container"`
- **AND** `list_games` reports it in `workspaceDefaults`

#### Scenario: Invalid value is rejected

- **WHEN** the workspace config sets `questionLayout: "grid"`
- **THEN** config parsing reports an error naming the `questionLayout` field

### Requirement: Questions carry the layout they were posted with

`post_questions` SHALL stamp the layout each question was posted in, storing `questionLayout: "container"` only when the posted message rendered as a container, and storing nothing for card layout (including a container-layout post that fell back to card). Every later repaint of the question SHALL render in the stamped layout, whatever the setting is at that time; a question with no stamp SHALL render as a card.

#### Scenario: Flipping the setting keeps live cards as cards

- **GIVEN** a question posted while the setting is `"card"`
- **AND** the setting is then changed to `"container"`
- **WHEN** a player answers that question, and later when it is revealed
- **THEN** each repaint renders it in card layout

#### Scenario: A container question stays a container

- **GIVEN** a question posted while the setting is `"container"`
- **AND** the setting is then changed to `"card"`
- **WHEN** the question is locked and later revealed
- **THEN** each repaint renders it in container layout

### Requirement: Card layout is unchanged

In card layout, every card state (posted, live roster, locked, revealed, invalidated) SHALL render exactly the blocks it renders without this setting.

#### Scenario: Card question posts as today

- **GIVEN** the setting is absent
- **WHEN** a question with a worth line, an inline hint and answer buttons is posted
- **THEN** the posted blocks are identical to the blocks posted when the setting did not exist

### Requirement: Container layout groups the question in one container

In container layout, the authored `card` block SHALL be replaced by one `container` block. Blocks before the card SHALL stay above it as top-level blocks. The container SHALL take the card's title as its title, rendering `:emoji:` tokens as emoji, and the card's subtitle as its subtitle. Its children SHALL be the card's body as a mrkdwn `section`, then every block that follows the card in the question's stored blocks. The container SHALL NOT be collapsible and SHALL use Slack's default width.

#### Scenario: Posted container question

- **GIVEN** a container-layout question authored as header, warm-up section, card (title "🔮 Enigmas", body the statement), closer context
- **WHEN** it is posted
- **THEN** the message holds the header, the warm-up section, then a container titled "🔮 Enigmas"
- **AND** the container's children are the statement section, the closer context, then the answer-buttons actions block
- **AND** the container is not collapsible and sets no width

#### Scenario: Topical subtitle becomes the container subtitle

- **GIVEN** a container-layout topical question whose card has the subtitle "Current News"
- **WHEN** it is posted
- **THEN** the container's subtitle is "Current News"

#### Scenario: Image, worth line and inline hint go inside

- **GIVEN** a container-layout image question worth 3 points with an inline hint
- **WHEN** it is posted
- **THEN** the container's children are the statement section, the image, the closer, the worth line, the inline hint and the answer buttons, in that order

### Requirement: Container layout keeps live and locked additions inside

In container layout, the live answered roster, the lock notice and the locked roster SHALL be added as the container's last children, in the order card layout adds them after the card. Removing the answer buttons on lock SHALL remove them from the container.

#### Scenario: Player answers a container question

- **GIVEN** a posted container-layout question
- **WHEN** a player answers it
- **THEN** the repainted message's container ends with the answer buttons, the roster divider and the roster

#### Scenario: Container question is locked

- **GIVEN** a posted container-layout question whose `revealResponses` is `"yes"`
- **WHEN** it is locked
- **THEN** the container has no answer buttons and ends with the lock notice, the roster divider and the roster

### Requirement: Container layout places reveal results below the container

In container layout, the revealed repaint SHALL keep the container with the question's children minus the answer buttons. The results footer, the stored reveal narrative and the post-game buttons SHALL follow the container as top-level blocks, in the order card layout uses. The invalidated repaint SHALL likewise place its invalidated notice below the container.

#### Scenario: Revealed container question

- **GIVEN** a container-layout question with a stored reveal narrative and the "See your answer" button enabled
- **WHEN** `refresh_question_cards` repaints it as revealed
- **THEN** the container holds the statement section and the closer, with no answer buttons
- **AND** below the container come the results footer, the narrative blocks, then the post-game buttons

#### Scenario: Invalidated container question

- **GIVEN** an invalidated container-layout question
- **WHEN** it is repainted
- **THEN** the container holds the question without answer buttons and the invalidated notice follows the container

### Requirement: Container layout falls back to card when it can't apply

A container SHALL hold at most 10 children. When a container-layout card state would put more than 10 blocks in the container, or the question's stored blocks hold no titled `card` block, that render SHALL use card layout instead and log a warning naming the question.

#### Scenario: Question without a card block

- **GIVEN** a container-layout question whose authored blocks hold no card block
- **WHEN** it is posted
- **THEN** the message renders in card layout
- **AND** a warning names the question id

#### Scenario: Over-full container falls back to card

- **GIVEN** a container-layout question whose container children would number 11
- **WHEN** the question is repainted
- **THEN** the message renders in card layout
- **AND** a warning names the question id

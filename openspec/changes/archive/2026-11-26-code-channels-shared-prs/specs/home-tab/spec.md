## ADDED Requirements

### Requirement: Open code channels section

When code channels are enabled and at least one is open, the Home Tab SHALL show devs and above an "Open code channels" section. It SHALL list each open channel the viewer may see, newest first, as a channel link with its repo, branch and PR link. A private channel SHALL be listed only to its requester. The list SHALL fit in one block, naming how many more are open past its cap.

#### Scenario: Dev with open channels

- **WHEN** a dev opens the Home Tab while two public code channels are open
- **THEN** the section lists both, each with its channel link, repo, branch and PR link when it has one

#### Scenario: Private channel of another user

- **WHEN** a dev opens the Home Tab while a private code channel someone else requested is open
- **THEN** that channel is not listed

#### Scenario: Member or nothing open

- **WHEN** a member opens the Home Tab, or no code channel is open, or code channels are disabled
- **THEN** the section is not shown

#### Scenario: More channels than the cap

- **WHEN** more open channels are visible than the list holds
- **THEN** the list shows the newest ones and says how many more are open

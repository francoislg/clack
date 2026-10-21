## ADDED Requirements

### Requirement: Connected Accounts Section
When a connection provider is registered and connections are enabled, the Home Tab SHALL show every user a Connected accounts section listing each provider with the viewing user's status:
- not connected, with Connect;
- active, with the account, granted features, Disconnect, and Add features when an enabled feature isn't granted;
- expired, with Reconnect.

Every action SHALL act only on the acting user's (`body.user.id`) connection. Labels SHALL be localized.

#### Scenario: Unconnected user
- **WHEN** a user with no Google connection opens the Home Tab
- **THEN** Google is listed as not connected with a Connect button

#### Scenario: Disconnect
- **WHEN** a connected user clicks Disconnect
- **THEN** their connection is removed and the section shows not connected

#### Scenario: Actions use the clicking user
- **WHEN** users A and B are both connected and B clicks Disconnect
- **THEN** only B's connection is removed and A's stays active

### Requirement: Connect modal
Connect, Reconnect and Add features SHALL open a modal with one checkbox per enabled feature of that provider (granted ones pre-checked), a consent link built for the acting user, and an input for the redirected URL.

#### Scenario: Add features on an active connection
- **WHEN** a connected user whose grant lacks an enabled feature clicks Add features
- **THEN** the modal opens with the granted features pre-checked and the missing one selectable

#### Scenario: Reconnect an expired connection
- **WHEN** a user with an expired Google connection clicks Reconnect
- **THEN** a modal opens with Google's feature checkboxes, a consent link for that user, and the redirected-URL input

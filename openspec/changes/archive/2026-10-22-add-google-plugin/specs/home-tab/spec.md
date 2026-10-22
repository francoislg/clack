## MODIFIED Requirements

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

#### Scenario: Provider with no feature
- **WHEN** a provider's plugin registers it without any feature
- **THEN** users without a connection see no row for it (and no section when no other row remains), an active connection keeps Disconnect, and an expired one shows Disconnect instead of Reconnect

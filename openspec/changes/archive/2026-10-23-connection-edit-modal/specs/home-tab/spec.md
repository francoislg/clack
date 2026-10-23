## MODIFIED Requirements

### Requirement: Connected Accounts Section
When a connection provider is registered and connections are enabled, the Home Tab SHALL show every user a Connected accounts section listing each provider with the viewing user's status:
- not connected, with Connect;
- active, with the account, granted features, and Edit;
- expired, with Reconnect.

Every action SHALL act only on the acting user's (`body.user.id`) connection. Labels SHALL be localized.

#### Scenario: Unconnected user
- **WHEN** a user with no Google connection opens the Home Tab
- **THEN** Google is listed as not connected with a Connect button

#### Scenario: Disconnect
- **WHEN** a connected user clicks Edit, then Disconnect in the modal, and confirms
- **THEN** their connection is removed and the section shows not connected

#### Scenario: Actions use the clicking user
- **WHEN** users A and B are both connected and B disconnects from the Edit modal
- **THEN** only B's connection is removed and A's stays active

#### Scenario: Provider with no feature
- **WHEN** a provider's plugin registers it without any feature
- **THEN** users without a connection see no row for it (and no section when no other row remains), an active connection keeps Edit (its modal holding only Disconnect), and an expired one shows Edit instead of Reconnect

### Requirement: Connect modal
Connect, Reconnect and Edit SHALL open a modal with one checkbox per enabled feature of that provider (granted ones pre-checked). The ticked boxes SHALL be the connection's new feature set. The modal SHALL update when a box changes: a consent link and a redirected-URL input appear only when a ticked feature isn't granted (or the connection is new or expired), and a Save button without consent appears when the change only removes features.

#### Scenario: Add features on an active connection
- **WHEN** a connected user clicks Edit and ticks a feature they don't have
- **THEN** the modal shows the consent link button and the redirected-URL input

#### Scenario: Reconnect an expired connection
- **WHEN** a user with an expired Google connection clicks Reconnect
- **THEN** a modal opens with Google's feature checkboxes, a consent link for that user, and the redirected-URL input

#### Scenario: No change
- **WHEN** a connected user opens Edit and changes nothing
- **THEN** the modal offers no save, only Close and Disconnect

#### Scenario: Leaving the modal
- **WHEN** a user changes the boxes, or gets a consent link, then closes the modal without saving
- **THEN** their connection is unchanged

## ADDED Requirements

### Requirement: Removing features from the Edit modal
When the ticked set only removes granted features, saving SHALL update the grant's features without consent. While a removal is pending, the modal SHALL note that the provider keeps the permission until the user reconnects, and the saved confirmation SHALL repeat it. An empty selection SHALL offer no save and SHALL point to Disconnect.

#### Scenario: Remove a feature
- **WHEN** a user with Docs and Calendar unticks Calendar and saves
- **THEN** the grant lists only Docs, no consent page is involved, and the confirmation says Google keeps the Calendar permission until they reconnect

#### Scenario: Remove and add at once
- **WHEN** a user unticks one feature and ticks another
- **THEN** the modal shows the removal note and the consent link, and completing consent stores exactly the ticked features

#### Scenario: Nothing ticked
- **WHEN** a user unticks every feature
- **THEN** the modal offers no save and says to use Disconnect to remove the account

### Requirement: Disconnect in the Edit modal
The Edit modal SHALL hold a Disconnect button styled as dangerous, with a confirmation dialog naming the provider. Confirming SHALL disconnect the acting user's connection (revoking at the provider), replace the modal with a confirmation, and refresh the Home Tab. Dismissing the dialog SHALL change nothing.

#### Scenario: Confirmed disconnect
- **WHEN** a user clicks Disconnect in the Edit modal and confirms
- **THEN** the connection is revoked and deleted, the modal says it is disconnected, and the Home Tab shows not connected

#### Scenario: Dismissed confirmation
- **WHEN** a user clicks Disconnect and dismisses the confirmation
- **THEN** the connection stays active and the modal stays open

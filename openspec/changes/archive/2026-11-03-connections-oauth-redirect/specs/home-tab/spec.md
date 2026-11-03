## ADDED Requirements

### Requirement: Connect modal completes without a paste
For a provider that uses the relay, the connect modal SHALL say the connection finishes on its own after consent and SHALL keep the redirected-URL input as a fallback. When Clack claims the result, it SHALL update the modal if it is still open (the saved confirmation, or the error with a fresh consent button) and SHALL refresh the user's Home Tab either way.

#### Scenario: Modal open at completion
- **WHEN** a user opens the consent page from the modal, consents, and returns to Slack with the modal still open
- **THEN** the modal shows the saved confirmation without a paste and the Home Tab shows the account

#### Scenario: Return through the relay page
- **WHEN** the relay page sends the user back to Slack after consent
- **THEN** Slack opens on Clack's App Home, where the modal or the Home Tab already shows the result

#### Scenario: Modal closed before completion
- **WHEN** a user closes the modal after opening the consent page, then consents
- **THEN** the connection completes and the Home Tab shows the account

#### Scenario: Claimed error with the modal open
- **WHEN** the claimed result is an error or the code exchange fails
- **THEN** the modal shows the localized error and a consent page button carrying a new link

#### Scenario: Loopback provider
- **WHEN** a user opens the connect modal for a provider that does not use the relay
- **THEN** the modal asks for the redirected URL to be pasted, as without a relay

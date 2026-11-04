# Spec Delta

## ADDED Requirements

### Requirement: Connect modal box changes in order
The connect modal's box changes SHALL be handled one at a time for each user and provider, and each update SHALL replace the modal whatever its current version, so the modal ends on the last change and its consent link.

#### Scenario: Two quick box changes
- **WHEN** a user ticks one feature and then another before the modal has updated for the first
- **THEN** the modal ends up showing both boxes ticked and a consent page button built for both features
- **AND** completing consent through that button stores both features

#### Scenario: No stale link after a quick change
- **WHEN** a user changes the boxes twice in quick succession and then opens the consent page
- **THEN** the consent link the modal shows is the newest one built for that user and provider, and is not refused as an unknown link

#### Scenario: A box change that fails
- **WHEN** building the consent link for a box change fails, or the modal update for it fails
- **THEN** a failed link shows the modal's link-failed note, and a failed update leaves the modal as it was
- **AND** the user's next box change for that provider is still handled

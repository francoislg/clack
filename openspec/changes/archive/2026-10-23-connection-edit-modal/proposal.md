# Proposal

## Why

A connected account can only gain features: the Home Tab offers Add features and a one-click Disconnect, the modal adds the ticked features to the ones already granted, and there is no way to drop a feature short of disconnecting. With more Google features coming (Calendar read and edit), users need one place to change what Clack may do with their account, where leaving without saving changes nothing.

## What Changes

- An active connection's Home Tab row shows one **Edit** button instead of Add features and Disconnect. An expired connection keeps **Reconnect**.
- The modal's ticked features become the connection's exact feature set:
  - Only removals: saved without visiting the provider. Clack stops using the removed features immediately.
  - Any addition: consent for the ticked features, then the grant lists exactly the ticked features the provider granted.
  - Nothing ticked: no save is possible, and the modal points to Disconnect.
  - No change: no save.
- The modal updates as boxes are ticked. The consent link and the redirected-URL input appear only when a feature is being added.
- When a feature is being removed, the modal notes that the provider keeps the permission until the user reconnects (Disconnect, then connect again with fewer features). The confirmation after saving repeats it.
- **Disconnect** moves into the modal as a red button with a confirmation dialog. Closing the modal, or abandoning consent, never changes the connection.

## Capabilities

### New Capabilities
<!-- none -->

### Modified Capabilities
- `home-tab`: the Connected accounts section shows Edit for an active connection, and the connect modal becomes an edit modal with an exact feature set, removal notes and Disconnect.
- `user-connections`: completing consent stores exactly the ticked features (no union with the old set), and removing features updates the grant without consent.

## Impact

- `src/slack/homeTab.ts` (connection row buttons), `src/slack/handlers/connections.ts` (modal modes, feature-change action, save, Disconnect in modal), `src/connections/oauth.ts` (exact feature set on completion, requested scopes), `src/connections/store.ts` (feature-set update), `src/i18n/strings/{en,fr}.ts`.
- Docs: `docs/plugin-connections.md`, `docs/google-plugin.md`, `CLAUDE.md` (user connections).
- No change to the gate, stored grant shape, plugins, or the OAuth redirect.

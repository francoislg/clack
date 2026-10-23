# Design

## Context

- `src/slack/homeTab.ts` renders each provider row. An active grant shows Add features (when a feature is missing) and Disconnect. An expired grant shows Reconnect, or Disconnect for a provider with no feature.
- `src/slack/handlers/connections.ts` opens one modal for Connect, Reconnect and Add features. The modal has feature checkboxes (granted ones pre-ticked), a Get consent link button and a required redirected-URL input. Its submit runs `completeConnect`. Disconnect is a Home Tab button that revokes immediately, with no confirmation.
- `src/connections/oauth.ts`:
  - `startConnect` requests the base scopes, the selected features' scopes and the granted features' scopes.
  - `completeConnect` stores the old features plus the selected ones, filtered by granted scopes.
- Nothing is written before `completeConnect` succeeds, so closing the modal or abandoning consent already leaves the grant alone.

## Goals / Non-Goals

**Goals:**
- One Edit entry point where the ticked boxes are the result.
- Removing a feature needs no Google round trip.
- Disconnect is deliberate.

**Non-Goals:**
- Shrinking the grant at the provider when a feature is removed. Google can't drop one scope from a token; the user disconnects and reconnects for that.
- A one-click "remove and reconnect".
- Changes to the gate, stored grant shape, or plugins.

## Decisions

1. **Modal modes from the selection.** The checkbox input gets `dispatch_action: true`. Each change sends a block action, and `views.update` rebuilds the modal from three facts: the grant (none, active or expired), the granted features, and the ticked features.

   | Selection | Modal shows | Submit |
   |---|---|---|
   | grant none or expired | consent link + URL input | Finish |
   | ticked = granted | nothing to save | (no submit) |
   | ticked is empty, grant active | "use Disconnect" note | (no submit) |
   | ticked is a subset of granted | removal note | Save |
   | ticked has a feature not granted | consent link + URL input (+ removal note when also removing) | Finish |

   A change of selection drops any consent link already built: its pending state was for another feature set and simply expires. The URL input exists only in the Finish modes, so the submit handler tells Save from Finish by `private_metadata`. The metadata becomes a small JSON object `{ provider, mode }`, parsed with zod (graceful: anything invalid closes with a generic error).

2. **Disconnect inside the modal.** An `actions` block holds a `danger` button with a `confirm` dialog naming the provider. The handler revokes (`revokeConnection`), replaces the modal with a "disconnected" view, and refreshes the Home Tab. Slack shows the dialog, so a dismissal never reaches us.

3. **Home Tab row.** Active → Edit. Expired → Reconnect for a provider with features; Edit otherwise, opening a modal that holds only Disconnect. Not connected → Connect. Connect, Reconnect and Edit all open the same modal builder. The `add_features` and `disconnect` row actions are removed.

4. **Exact feature set on completion.** `completeConnect` keeps `entry.featureIds` whose scopes were all granted, with no union with the existing features. `startConnect` requests the base scopes plus the selected features' scopes only. Google still returns the previously granted scopes because of `include_granted_scopes`, and the stored `scopes` stays whatever the provider reports.

5. **Removal save.** A store function `setConnectionFeatures(userId, provider, features)` (beside `markConnectionExpired`, through the serialized record store) rewrites `features` only when the stored grant is active, returning false otherwise. The save handler:
   - re-reads the grant;
   - keeps only registered features of that provider, intersected with the granted ones;
   - writes them, then `forgetAccessToken`;
   - shows a saved confirmation listing the removed features and the reconnect note.

   A false return shows "reconnect" instead.

6. **Strings.** New `t()` keys in `en.ts`/`fr.ts`:
   - `connections.home.edit_button`
   - `connections.modal.edit_title`
   - `connections.modal.save`
   - `connections.modal.removal_note`
   - `connections.modal.no_change`
   - `connections.modal.empty_selection`
   - `connections.modal.disconnect_button`
   - `connections.modal.disconnect_confirm_title` / `_text` / `_confirm`
   - `connections.modal.saved`
   - `connections.modal.disconnected`
   - `connections.errors.not_active`

   The keys `connections.home.add_features_button` and `connections.home.disconnect_button` are removed.

## Risks / Trade-offs

- **Permission kept at the provider:** a removed feature's permission stays granted at the provider until the user reconnects. Clack stops using it at once (the gate reads `features`), and the modal says so.
- **More `views.update` calls:** each checkbox change sends one; the modal stays small.
- **Stale modal:** a modal opened before a grant expires can still submit a removal. Decision 5's active check refuses it.

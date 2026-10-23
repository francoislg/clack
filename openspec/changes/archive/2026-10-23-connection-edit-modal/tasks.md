## 1. Connections core

- [x] 1.1 `src/connections/oauth.ts`:
  - `startConnect` requests the base scopes plus the selected features' scopes only.
  - `completeConnect` stores exactly the selected features whose scopes were granted, with no union with the existing features.
  - Update `oauth.test.ts`: add, replace and declined-scope cases.
- [x] 1.2 `src/connections/store.ts`: add `setConnectionFeatures(userId, provider, features)`, which writes `features` only on an active grant and returns whether it wrote. Add tests in `store.test.ts`: active, expired, and missing grant.

## 2. Home Tab row

- [x] 2.1 `src/slack/homeTab.ts`:
  - Active rows show Edit (`ACTION_CONNECTIONS_EDIT`).
  - Expired rows show Reconnect, or Edit for a provider without features.
  - Remove the `ACTION_CONNECTIONS_ADD_FEATURES` and `ACTION_CONNECTIONS_DISCONNECT` row buttons.
  - Update `homeTab.test.ts` for each status.

## 3. Edit modal

- [x] 3.1 `src/slack/handlers/connections.ts`:
  - **Modal builder:** builds from `{ providerKey, grantStatus, grantedFeatureIds, selectedFeatureIds, consentUrl?, pastedUrl?, errorKey? }` following design Decision 1's mode table.
  - **Metadata:** `private_metadata` is JSON `{ provider, mode }`, parsed with zod.
  - **Checkboxes:** `dispatch_action: true`, plus a handler for `ACTION_CONNECTIONS_FEATURES_INPUT` that rebuilds the modal with `views.update` and drops any consent link.
  - **Open:** Connect, Reconnect and Edit open the same modal.
- [x] 3.2 Save path in the submit handler. `mode: "save"` runs design Decision 5: re-read the grant, intersect, `setConnectionFeatures`, `forgetAccessToken`, then show a saved confirmation (removed features + reconnect note), or `connections.errors.not_active`. `mode: "consent"` keeps today's `completeConnect` path.
- [x] 3.3 Disconnect in the modal: a `danger` button with a `confirm` dialog. Its action handler calls `revokeConnection`, shows the disconnected view, and refreshes the Home Tab.
- [x] 3.4 Tests in `src/slack/handlers/connections.test.ts`, with the Slack client and app from `createSlackClientMock` / `createSlackAppMock`, and `oauth` / `store` mocked at the boundary:
  - each mode of the table;
  - a checkbox change updating the modal and dropping the link;
  - save writing exactly the intersection;
  - save refused on an expired grant;
  - disconnect revoking only the acting user's connection;
  - closing changing nothing.

## 4. Strings

- [x] 4.1 Add the keys of design Decision 6 to `src/i18n/strings/en.ts` and `fr.ts` (the parity test passes, and no FR value is identical to EN), and remove the two unused Home Tab keys.

## 5. Docs

- [x] 5.1 Update the descriptions of the Home Tab connection flow (Edit, exact feature set, removal note, Disconnect in the modal) in `docs/plugin-connections.md`, `docs/google-plugin.md` (the Connect/Disconnect paragraphs) and `CLAUDE.md` (user connections: Flow and Removal bullets).

## 6. Verify

- [x] 6.1 `npm run check`
- [x] 6.2 `openspec validate connection-edit-modal --strict`

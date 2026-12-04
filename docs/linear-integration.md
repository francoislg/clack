# Linear Integration

Clack can integrate with Linear via the [Linear MCP server](https://mcp.linear.app), giving Claude access to Linear tools (create/update issues, search, comment, etc.) during query sessions. The server accepts an OAuth access token or a personal API key as `Authorization: Bearer <token>` ([Linear MCP docs](https://linear.app/docs/mcp)).

## Authentication Options

### Option A: OAuth2 application (bot identity, recommended)

Clack acts as its own app in Linear: what it creates and comments is attributed to the app, not to a person. The app token comes from the `client_credentials` grant ([Linear OAuth docs](https://linear.app/developers/oauth-2-0-authentication)). It is valid for 30 days and comes with no refresh token, so an `oauthClientCredentials` sidecar ([`docs/sidecars.md`](sidecars.md)) holds the client ID and secret, mints the token, renews it before it expires, and adds it to each request. Clack never sees the secret.

1. In Linear, under [linear.app/developers](https://linear.app/developers), create an **OAuth2 Application** (name `Clack`, with an icon), or open the existing one.
2. In the app settings, turn on **Client credentials tokens**. Without it, the token request fails with "Client does not support the client_credentials grant type".
3. An app token reaches every public team. To reach a private team, grant the app access to it on the app's details page.
4. Write the app's credentials to the sidecar's credential file, `<sidecar secrets dir>/linear/linear-app.json` (locally `./secure-sidecars/linear/linear-app.json`):

   ```json
   { "clientId": "…", "clientSecret": "…" }
   ```

5. Declare the sidecar in `data/sidecars.json`:

   ```json
   {
     "linear": {
       "kind": "oauthClientCredentials",
       "port": 8102,
       "upstream": "https://mcp.linear.app",
       "allow": ["* /mcp*"],
       "credential": "linear-app.json",
       "tokenUrl": "https://api.linear.app/oauth/token",
       "scope": "read,write"
     }
   }
   ```

   `scope` is a comma-separated list. Keep it the same everywhere the app requests tokens: a request with a different scope set replaces the app's existing credentials in the workspace.

6. Point `data/mcp.json` at the sidecar:

   ```json
   {
     "mcpServers": {
       "linear": {
         "type": "http",
         "url": "${CLACK_SIDECAR_URL_LINEAR}/mcp"
       }
     }
   }
   ```

7. Apply the sidecars (`npm run sidecars` locally; the deploy applies them on the VM) and restart Clack.

Rotating the client secret in Linear invalidates the app's tokens: update `linear-app.json` and apply the sidecars again.

### Option B: Personal API key

A personal API key never expires and needs no sidecar, but every action in Linear appears as the key's owner.

1. Log in as the account Clack should act as (a dedicated account, e.g. `clack@yourdomain.com`, keeps it apart from a person's work).
2. In **Settings → Security & access → Personal API keys**, create a key.
3. Add it to `secure/auth/.env` (the credentials directory, `CLACK_SECURE_DIR`):

   ```env
   LINEAR_API_TOKEN=lin_api_xxxxx
   ```

4. Set the server in `data/mcp.json`:

   ```json
   {
     "mcpServers": {
       "linear": {
         "type": "http",
         "url": "https://mcp.linear.app/mcp",
         "headers": {
           "Authorization": "Bearer ${LINEAR_API_TOKEN}"
         }
       }
     }
   }
   ```

   The `${LINEAR_API_TOKEN}` placeholder is resolved from `secure/auth/.env` by Clack's MCP config loader.

5. Restart Clack.

## Registry entry

`data/config.json` → `mcpServers.linear` sets when Claude attaches the server (`alwaysLoad`, `description`). Clack logs `Loaded MCP config: linear` at boot once the server is configured.

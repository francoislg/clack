# Per-user connections for plugins

A plugin can act with a user's own account at an external service (for example their documents) instead of a bot-wide credential. The plugin declares what it needs; core runs the OAuth flow, stores the credential, decides per turn whether the plugin's tools are available, and makes the API calls. A plugin never receives a token.

## Prerequisites

- `CLACK_SECRETS_KEY` in `<secure>/auth/.env`: 32 random bytes, base64 (`openssl rand -base64 32`). Without it, connections stay off and the owner gets one DM per boot.
- The provider's OAuth client id and secret in the plugin's own secrets file, `<secure>/plugins/<plugin>/.env`, under the key names the provider declares.
- An OAuth client whose redirect URI accepts `http://127.0.0.1`. The user's browser lands on that unreachable address after consent, and they paste the URL back into Clack.

## Declare a provider and its features

```ts
export const plugin = async (sdk) => {
  sdk.registerConnectionProvider({
    key: "acme",
    label: "Acme",
    authorizeUrl: "https://auth.example.com/authorize",
    tokenUrl: "https://auth.example.com/token",
    revokeUrl: "https://auth.example.com/revoke",
    clientIdKey: "ACME_CLIENT_ID",
    clientSecretKey: "ACME_CLIENT_SECRET",
    baseScopes: ["openid", "email"],
    authorizeParams: [["access_type", "offline"]],
    account: { emailClaim: "email", require: [{ claim: "email_verified", equals: true }] },
    apiHosts: ["api.example.com"],
  });
  sdk.registerConnectionFeature({
    provider: "acme",
    key: "docs",
    label: "Acme documents",
    scopes: ["docs.read"],
  });
};
```

- Endpoints must be https. A provider key belongs to the first plugin that registers it.
- A feature belongs to its plugin and is stored as `<plugin>:<key>`. A user approves features one by one in the Home Tab's Connected accounts section.
- `account.require` checks run on the id token's claims. A failed check revokes the token and refuses the connection.

## Register a tool that needs the connection

```ts
sdk.registerTool("member", readDocTool, "Reading an Acme document", {
  requires: { connection: { provider: "acme", feature: "docs" } },
});
```

Core registers the tool only for a turn whose requester has an active grant listing the feature, in a conversation the grant allows (direct messages only for now), with every scope the feature needs.
- In a DM without a usable grant, Claude gets a `connect_<provider>_<feature>` stub that tells it how the user can connect.
- Anywhere else, the tool is absent and the prompt says the feature works in a direct message with Clack.

The tool's result is recorded as `[redacted]` in sessions and transcripts. To keep it, declare `redact: { result: false }` on the tool definition.

## Call the API

The handler's second argument is the turn context core issued for this call. Pass it to `sdk.connections.fetch`:

```ts
const readDocTool = tool("read_doc", "…", { id: z.string() }, async (args, ctx) => {
  const res = await sdk.connections.fetch(ctx, "acme", `https://api.example.com/docs/${args.id}`);
  if (!res.ok) return { content: [{ type: "text", text: res.error }], isError: true };
  return { content: [{ type: "text", text: res.body }] };
});
```

Core refuses the request when the context is no longer live (the call returned), the grant isn't usable, the URL isn't https on one of the provider's `apiHosts`, or the request sets its own `authorization` header. Otherwise it attaches the requester's access token, refreshing it when needed. It doesn't follow redirects, and it returns the status, the body and the response headers minus `authorization`, `set-cookie` and `www-authenticate`.

## Link references

`sdk.registerRefKind({ key, pattern, reader, mustOpen })` makes Clack recognize the service's URLs in messages:
- `pattern` has exactly one capture group, the id;
- `reader` is one of the plugin's tools and receives the URL. Register that tool first: the check runs immediately, and an unknown reader is refused with a logged warning;
- `mustOpen: true` makes Claude open a URL named in the current message before answering.

A reference is listed only when its reader is available for the turn.

## Residual risk

Refresh tokens are encrypted at rest with `CLACK_SECRETS_KEY`, but someone with shell or project-owner access to the host can decrypt them. Plugins run in Clack's process and are reviewed first-party code, not a security boundary.

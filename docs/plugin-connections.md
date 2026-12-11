# Per-user connections for plugins

A plugin can act with a user's own account at an external service (for example their documents) instead of a bot-wide credential. The plugin declares what it needs; core runs the OAuth flow, stores the credential, decides per turn whether the plugin's tools are available, and makes the API calls. A plugin never receives a token.

## Prerequisites

- `CLACK_SECRETS_KEY` in `<secure>/auth/.env`: 32 random bytes, base64 (`openssl rand -base64 32`). Without it, connections stay off and the owner gets one DM per boot.
- The provider's OAuth client id, and its secret unless it is a public client, in the plugin's own secrets file, `<secure>/plugins/<plugin>/.env`, under the key names the provider declares.
- An OAuth client whose redirect URI accepts `http://127.0.0.1`, followed by the provider's `redirectPath` when it declares one. The user's browser lands on that unreachable address after consent, and they paste the URL back into Clack. With the OAuth relay, the redirect URI is the relay's callback instead (see [Use the OAuth relay](#use-the-oauth-relay)).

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
    account: {
      issuers: ["https://auth.example.com"],
      emailClaim: "email",
      require: [{ claim: "email_verified", equals: true }],
    },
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
- A feature belongs to its plugin and is stored as `<plugin>:<key>`. A user picks features in the Home Tab's Connected accounts section: Connect, Reconnect and Edit open one modal whose ticked boxes become the connection's features. Adding a feature goes through the provider's consent page; removing one saves at once, and the provider keeps that permission until the user disconnects and reconnects. Disconnect sits in the Edit modal behind a confirmation.
- `account.issuers` is required with `account`: the id token's `iss` must be one of them, its `aud` the client id (or an array containing it), and its `exp` in the future. `account.require` checks then run on the id token's claims. A failed check, or a missing id token, revokes the token and refuses the connection. A refresh that returns an id token is checked the same way, and a different or failing account expires the connection.
- `authorizeParams` can't name a field the flow sets (`client_id`, `redirect_uri`, `response_type`, `state`, `code_challenge`, `code_challenge_method`, `scope`).
- Revoke requests carry the client id, and the client secret when declared, along with the token.

### Public clients

A provider registered without `clientSecretKey` is a public client: its token, refresh and revoke requests carry `client_id` and no secret, and PKCE protects the code exchange. Without `account`, the connection needs no id token, stores no account identifier, and the Home Tab names the provider only.

```ts
sdk.registerConnectionProvider({
  key: "acme",
  label: "Acme",
  authorizeUrl: "https://auth.example.com/authorize",
  tokenUrl: "https://auth.example.com/token",
  revokeUrl: "https://auth.example.com/revoke",
  clientIdKey: "ACME_CLIENT_ID",
  baseScopes: ["offline_access"],
  redirectPath: "/callback",
  tokenParams: [["resource", "https://mcp.example.com"]],
  apiHosts: ["mcp.example.com"],
});
```

- `redirectPath` (starting with `/`) is appended to the loopback redirect in both the consent link and the code exchange.
- `tokenParams` are added to the code exchange and every refresh request, for example an RFC 8707 `resource`. They can't name a field the flow sets (`grant_type`, `code`, `code_verifier`, `redirect_uri`, `refresh_token`, `client_id`, `client_secret`).
- When a refresh rotates the refresh token, core uses the new one for the next refresh even if saving it failed, so a provider that revokes on replay keeps the grant.

### Use the OAuth relay

A deployment running the [OAuth relay](oauth-relay.md) can complete a provider's connects without a paste. For a provider to use it:

- The operator lists the provider's key in `connections.relay.providers` in `data/config.json`.
- The provider must accept `https://<relay-host>/callback` as an exact redirect URI on Clack's client. Clack sends it in both the consent link and the code exchange.
- `redirectPath` is ignored for a relay provider; it still applies when the provider isn't listed.

Nothing in plugin code changes: the same `registerConnectionProvider` declaration works with and without the relay.

## Permissions

Admins decide where and for whom each feature works. Every feature gets the same two core permissions; a plugin sets only their defaults and registers no permissions of its own.

- **Where**: the places the feature works, a list drawn from `dm` (DMs with Clack), `group` (group DMs), `channel` (channels and their threads) and `scheduled` (scheduled jobs). `dm` is always in the list. Its default is the feature's `defaultWhere`, else `dm`, `group` and `channel`.
- **Minimum role**: the lowest Clack role (`member`, `dev`, `admin` or `owner`) of the user whose grant the turn would use. Its default is the feature's `defaultMinRole`, else `member`.

```ts
sdk.registerConnectionFeature({
  provider: "acme",
  key: "docs",
  label: "Acme documents",
  scopes: ["docs.read"],
  defaultWhere: ["dm"],
  defaultMinRole: "dev",
});
```

- `dm` is added to a `defaultWhere` that omits it. A `defaultWhere` that isn't a list of those places (a string such as `"dm"` included), or a `defaultMinRole` that isn't a Clack role, refuses the registration with a logged error.
- The permissions are stored as `<plugin>:<feature>/where` and `<plugin>:<feature>/minRole`. Admins set values from the Home Tab → Connected accounts → Manage permissions: each feature has a header with a Show / Hide button, and the modal shows the inputs of only one feature at a time (DMs always allowed, checkboxes for Group DMs, Channels and Scheduled jobs, and a Minimum role select); the others show a one-line summary, and a feature with a stored value is marked Customized. The modal opens with every feature hidden, and edits made to a feature before it is hidden are kept and saved. Values live in `data/state/connection-permissions.json` and apply from the next turn; until a value is set, the default applies. A stored value of the wrong shape is ignored with a warning and the default applies.
- A turn that either permission denies gets the feature's `connect_<provider>_<feature>` stub, which explains why. Connection-bound MCP servers and thread-shared resources follow the same verdict.
- A plugin that needs a condition of its own checks it inside its tool handler and returns an error result.
- A feature bound to a connection-bound MCP server can be split into children with their own permissions; see [Gate parts of the server separately](#gate-parts-of-the-server-separately).
- Per-tool permissions are planned: stored entries may carry `toolOverrides`, which are ignored.

### Scheduled runs

A run of a user-created job (one with `createdBy`) can use a feature whose Where includes `scheduled`, with its owner's own grant, when the owner's role meets the Minimum role. The owner is the job creator, with their current role, on a scheduled fire, and the user who clicked, with their role, on a run-now. This holds whatever the job's destination; Group DMs and Channels are not consulted. The run's turn context names the owner as requester (conversation `none`), the run uses the owner's private conversation for its thread, and a resource it shares in the thread is recorded with the owner as grantor. An action staged with `sdk.connections.stageAction` from such a run is posted to the owner's DM with Clack, and only the owner can confirm it. When the owner's grant isn't usable, the prompt says why and no stub is registered. System and plugin-managed jobs have no creator and never use a connection.

## Register a tool that needs the connection

```ts
sdk.registerInlineTool("member", readDocTool, "Reading an Acme document", {
  requires: { connection: { provider: "acme", feature: "docs" } },
});
```

The `requires.connection` option works the same on `sdk.registerInlineTool` and on a group handle's `registerTool` (`sdk.registerToolGroup`). Register a feature used on few turns on a group, as the google plugin does with `google:calendar` and `google:gmail`; the group then loads, for a given requester, only the tools whose features that requester can use.

Core registers the tool for an addressed turn whose requester has an active grant listing the feature, with every scope the feature needs, in any conversation (DM, group DM, channel, thread). A turn is addressed when its requester wrote the message Clack answers: a DM, an @mention, a reaction, or a thread reply Clack takes up, whoever started the thread.

- In an addressed turn without a usable grant, Claude gets a `connect_<provider>_<feature>` stub that says why (not connected, expired, feature not granted, or a missing permission) and how the user can connect.
- Turns that aren't addressed (auto-respond on a message not aimed at Clack, channel-conversation replies, scheduled runs, investigation rounds, plugin turns, system runs) get none of the requester's connection tools. When they have a requester, the prompt says the feature works when the person asks Clack directly. A scheduled run of a user-created job is the exception described in "Scheduled runs".

A turn whose requester can use a connection feature runs in that requester's own Claude conversation for the thread, so their tool results never reach another user's turn.

The tool's result is recorded as `[redacted]` in sessions and transcripts; to keep it, declare `redact: { result: false }` on the tool definition. `find_session_transcript` shows the call's args and result only to its turn's requester.

### Share a resource in the thread

A tool that reads one specific resource can let the thread come back to it:

```ts
sdk.registerInlineTool("member", readDocTool, "Reading an Acme document", {
  requires: {
    connection: {
      provider: "acme",
      feature: "docs",
      shareInThread: { resourceArg: "id", resourceId: (value) => parseDocId(value) },
    },
  },
});
```

- `resourceArg` names the tool argument holding the reference; `resourceId` turns it into a stable id, or `null` when it names none.
- After a successful call with the requester's own grant, core records the resource on the session's access grants, with the requester as grantor.
- Later turns in the thread can re-read that resource, and only it, through the grantor's connection while the grantor's grant stays usable. A turn without the feature gets the tool in shared mode: its description lists the readable ids, and any other id is refused before the handler runs.
- A resource has one grantor. A newer reader replaces a grantor whose grant isn't usable. Until then, the stub, the prompt note and the shared-mode refusal name the resource and its grantor.
- Each assistant turn in the session records its connection decisions (whether it was addressed, the requester's status per feature, and the shared resources with their grantor and whether that grantor's connection was usable), with no token and no resource content.
- Searches and any tool without `shareInThread` are never shared. Plugins never read or write grants.

## Call the API

The handler's second argument is the turn context core issued for this call. Pass it to `sdk.connections.fetch`:

```ts
const readDriveFileTool = tool("read_drive_file", "…", { id: z.string() }, async (args, ctx) => {
  const res = await sdk.connections.fetch(ctx, "acme", `https://api.example.com/docs/${args.id}`);
  if (!res.ok) return { content: [{ type: "text", text: res.error }], isError: true };
  return { content: [{ type: "text", text: res.body }] };
});
```

Core refuses the request when the context is no longer live (the call returned), the grant isn't usable, the URL isn't https on one of the provider's `apiHosts`, or the request sets its own `authorization` header. Otherwise it attaches the access token of the call's grant (the requester's, or the grantor's for a shared resource), refreshing it when needed. It doesn't follow redirects, and it returns the status, the body and the response headers minus `authorization`, `set-cookie` and `www-authenticate`.

`sdk.connections.fetchBytes(ctx, provider, url, init?)` makes the same checks for a file download: the body comes back as a `Buffer`, the request may take up to 60 seconds, and the same 25 MB limit applies. To hand a fetched file to Claude, call `sdk.files.open(ctx, { name, mimeType, sourceId, version?, size?, load })`: core returns an image block, inline text, a PDF saved for the `Read` tool with its page count, or metadata only, by type. It saves the file in the requester's private download folder when the call used their own connection in their private conversation (named by `sourceId`, never by `name`), and in the session's shared folder otherwise. A copy with the same `sourceId` and `version` in that folder is reused, and `load` runs only when none exists.

### Pending actions

A tool that writes can ask the requester to confirm first. Register an executor per action key with `sdk.connections.registerAction(key, executor)`, and from the tool's handler call `sdk.connections.stageAction(ctx, { key, payload, summary })` instead of writing:

```ts
sdk.connections.registerAction("rename-doc", async (payload, ctx) => {
  const { id, title } = renamePayload.parse(payload);
  const res = await sdk.connections.fetch(ctx, "acme", `https://api.example.com/docs/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ title }),
  });
  return res.ok
    ? { ok: true, text: sdk.t("renamed") }
    : { ok: false, text: sdk.t("rename_failed") };
});

const renameDocTool = tool(
  "rename_doc",
  "…",
  { id: z.string(), title: z.string() },
  async (args, ctx) => {
    const staged = await sdk.connections.stageAction(ctx, {
      key: "rename-doc",
      payload: args,
      summary: sdk.t("rename_summary", { title: args.title }),
    });
    if (!staged.ok) return sdk.errorResult(staged.error);
    return sdk.textResult("The rename is waiting for the requester to confirm it in Slack.");
  },
);
```

Core posts the requester a prompt in the turn's conversation (a message in a DM, an ephemeral message elsewhere) with the `summary` (Slack mrkdwn, at most 2,900 characters) and Confirm/Cancel buttons. Only the requester can click them; anyone else gets an ephemeral notice and the action stays pending. On Confirm, core checks that the requester's grant still makes the feature usable, then runs the executor once with the `payload` and a fresh turn context that is live only while the executor runs, so `connections.fetch` works with it. The executor's `text` replaces the prompt. A staged action lives in memory only and expires 24 hours after staging, and a restart drops it. Reloading the plugin drops its executors: a click on an action staged before then reports that it is no longer available. `stageAction` is refused outside a connection-gated tool call, without a requester or a conversation, for a key with no executor, and for an empty or overlong summary.

An action can offer labelled choices instead of Confirm: pass `choices: [{ id, label, highlighted? }]` to `stageAction`. There are one to three choices, each `id` matching `^[a-z0-9_-]{1,32}$` and unique, each `label` 1 to 75 characters of the plugin's localized text, and at most one `highlighted` (shown as the primary button). The prompt shows one button per choice, then Cancel. Clicking a choice is the confirmation: the same requester and grant checks run, and the executor receives the choice's id as its third argument, `(payload, ctx, choice)`. Without choices, `choice` is `undefined`. A click carrying a choice the action wasn't staged with writes nothing: the clicker gets an ephemeral notice and the action stays pending. Invalid `choices` are refused before any prompt is posted.

## Connection-bound MCP servers

A remote MCP server that authorizes each user with their own token can be declared in `data/mcp.json` with no credential. Core attaches it with the requester's access token for one feature:

```json
{
  "mcpServers": {
    "acme": {
      "type": "http",
      "url": "https://mcp.acme.example/mcp",
      "connection": "acme-plugin:workspace",
      "headers": { "Authorization": "Bearer ${CLACK_CONNECTION_TOKEN}" }
    }
  }
}
```

and its registry entry in `data/config.json`:

```json
"mcpServers": { "acme": { "alwaysLoad": false, "description": "Acme workspace: issues and projects" } }
```

- `connection` is the feature id, `<plugin>:<feature key>`, where `<plugin>` is the name of the plugin that registers the feature. The URL must be https on one of the provider's `apiHosts`; otherwise the server is never attachable and a warning names it.
- `${CLACK_CONNECTION_TOKEN}` is allowed only in an entry with `connection`. Core replaces it with the requester's fresh access token each time it attaches the server, and only through the session's dynamic server set, never the command line.
- The server is listed in the integrations catalog and attachable through `attach_integration` only in an addressed turn whose requester's grant makes the feature usable. Other turns never get it; an addressed turn without a usable grant gets the feature's connect stub. `alwaysLoad: true` and pre-attached topics are ignored for it, with a warning.
- An attach is recorded on the requester's private conversation in the thread and redone with a fresh token at the start of each of their later addressed turns. During a turn, core re-attaches it one minute before the token expires.
- Its tool calls are recorded with `connection: true` and their results as `[redacted]`, unless the entry sets `"redactResults": false`. Transcripts show them to the requester only.

### Gate parts of the server separately

A feature bound to a server whose tools are grouped (each tool's `_meta` names its group) can declare `children`, and admins then set Where and Minimum role per group:

```ts
sdk.registerConnectionFeature({
  provider: "acme",
  key: "workspace",
  label: "Acme workspace",
  scopes: ["workspace.read"],
  children: {
    mcpMeta: { key: "group", label: "groupLabel", description: "groupDescription" },
    mcpQueryParam: "tools",
  },
});
```

- `mcpMeta` names the `_meta` fields holding each tool's group key, label and description; `mcpQueryParam` is the URL query parameter that selects groups (`?tools=issues,projects`), with no parameter meaning every group. A `children` without `mcpQueryParam`, or with an empty field name, refuses the registration with a logged error.
- Groups are discovered on each successful Connect (pasted code or relay) of a grant that includes the feature: core lists the bound server's tools with the new token and stores one child per distinct group key, with the first tool's label and description, in `data/state/connection-feature-children.json`. A tool whose group key is missing or doesn't match `^[a-z0-9-]+$` adds no child, with a warning. When the listing fails or finds no grouped tool, the earlier children are kept. A group the server adds later appears after the next Connect; a group it drops disappears then.
- Each child's permissions are stored as `<plugin>:<feature>#<group>/where` and `<plugin>:<feature>#<group>/minRole`. Until a value is set, a child uses its feature's effective value, so a change to the feature carries over to children without their own value. A feature with children is decided by its children alone, so a child can allow a place its feature's own value does not (for example Scheduled jobs for one group only).
- Manage permissions shows each child as its own section after its feature, with a "Same as <feature>" option that clears the child's stored value; a modal with more children than it can hold names the rest in one line.
- A turn whose feature is allowed attaches the server with only the groups allowed this turn in `mcpQueryParam`, or with no parameter when every group is. A feature with no usable group is denied, with the reason "No part of <feature label> is available to them here." Before the first discovery, the feature behaves as one without children.
- Children are permissions only: the Connect modal offers one checkbox per feature, never per child.

### Label its task cards

The plugin ships the task-card labels for the servers bound to its features with `sdk.registerConnectionToolMappings(featureKey, mapping)`:

```ts
sdk.registerConnectionToolMappings("admin", {
  default: "Checking Acme",
  group: "Checking Acme",
  tools: { org_health: "Reading health of organization {orgId}" },
});
```

with the server in `data/mcp.json`:

```json
{
  "mcpServers": {
    "acme-admin": {
      "type": "http",
      "url": "https://mcp.acme.example/mcp",
      "connection": "acme:admin",
      "headers": { "Authorization": "Bearer ${CLACK_CONNECTION_TOKEN}" }
    }
  }
}
```

- `mapping` uses the tool-mapping file format (`tools`, `default`, `hidden`, `conditionalHidden`, `group`, `maxDetails`, `groups`, `argOptions`; any label may be an `{ en, fr }` map). `default` is required and non-empty, and unknown keys are refused. A second mapping for the same feature is refused. An invalid mapping returns `{ ok: false, error }` naming the feature; the call never throws.
- The mapping labels every `data/mcp.json` server whose `connection` is `"<plugin>:<featureKey>"`, for the calling plugin's own features only, keyed under that server's name whatever it is. Another registry entry can reuse it with `config.mcpServers.<name>.toolMapping: { name, label }`.
- A `tool_mapping/<server>.json` file (shipped or operator) for the server's name replaces the plugin mapping whole; the two are never merged. When the bound server has the same name as the plugin's own SDK-tool server, the SDK-tool mappings are kept and a warning is logged.
- At boot, on every soft restart and on every `data/mcp.json` reload, each connection-bound server with no mapping (from its plugin or a file) is DMed to the owner, once per process, and again if it later loses its mapping. The notice only warns; the server stays usable.
- A plugin built against an older Clack guards the call:

```ts
if (typeof sdk.registerConnectionToolMappings === "function")
  sdk.registerConnectionToolMappings("admin", mapping);
```

## Link references

`sdk.registerRefKind({ key, pattern, reader, mustOpen })` makes Clack recognize the service's URLs in messages:

- `pattern` has exactly one capture group, the id;
- `reader` is one of the plugin's tools and receives the URL. Register that tool first: the check runs immediately, and an unknown reader is refused with a logged warning;
- `mustOpen: true` makes Claude open a URL named in the current message before answering.

A reference is listed only when its reader is available for the turn.

## Residual risk

Refresh tokens are encrypted at rest with `CLACK_SECRETS_KEY`, but someone with shell or project-owner access to the host can decrypt them. Plugins run in Clack's process and are reviewed first-party code, not a security boundary.

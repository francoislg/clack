import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { z } from "zod";
import {
  SIDECAR_NAME_PATTERN,
  googleIapEntryZod,
  headerEntryZod,
  oauthClientCredentialsEntryZod,
} from "../sidecars/schema.js";
import { buildCredentialHeader, type CredentialProviders } from "./credential.js";
import { createProxyHandler } from "./handler.js";
import { createIapSigner, serviceAccountKeyZod } from "./iapSigner.js";
import { createOAuthTokenSource, oauthClientCredentialZod } from "./oauthTokens.js";

const ENTRY_FILE = "/run/clack/entry.json";
const TOKEN_FILE = "/run/clack/token";
const SECRETS_DIR = "/run/clack/secrets";

const entryFileZod = z.object({
  name: z.string().regex(SIDECAR_NAME_PATTERN),
  entry: z.discriminatedUnion("kind", [
    googleIapEntryZod,
    headerEntryZod,
    oauthClientCredentialsEntryZod,
  ]),
});

const BEARER_PREFIX = "Bearer ";

export interface SidecarProxyDeps {
  readFile: (path: string) => string;
  env: NodeJS.ProcessEnv;
  log: (line: string) => void;
  listen: (handler: (req: IncomingMessage, res: ServerResponse) => void, port: number) => void;
  fetch: typeof fetch;
  now: () => number;
}

function parseJson(text: string, label: string): unknown {
  try {
    return JSON.parse(text);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`${label} is not valid JSON: ${reason}`, { cause: err });
  }
}

/**
 * Reads the mounted entry, token and secret, checks the credential can be built (a kind that
 * fetches its credential only parses its secret here, and fetches on first use), then listens on
 * the entry's port.
 */
export function startSidecarProxy(deps: SidecarProxyDeps): void {
  const parsed = entryFileZod.safeParse(parseJson(deps.readFile(ENTRY_FILE), ENTRY_FILE));
  if (!parsed.success) {
    throw new Error(`${ENTRY_FILE} is invalid:\n${z.prettifyError(parsed.error)}`);
  }
  const { name, entry } = parsed.data;
  const token = deps.readFile(TOKEN_FILE).trim();
  const secretPath = `${SECRETS_DIR}/${entry.credential}`;
  const secret = deps.readFile(secretPath);
  const upstream = new URL(entry.upstream);

  const providers: CredentialProviders = {};
  if (entry.kind === "googleIap") {
    const key = serviceAccountKeyZod.safeParse(parseJson(secret, secretPath));
    if (!key.success) {
      throw new Error(`${secretPath} is not a service-account key:\n${z.prettifyError(key.error)}`);
    }
    const signer = createIapSigner(key.data, entry.audience ?? `${upstream.origin}/*`);
    try {
      signer();
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new Error(`sidecar ${name}: cannot build the credential header: ${reason}`, {
        cause: err,
      });
    }
    providers.signer = signer;
  }
  if (entry.kind === "oauthClientCredentials") {
    const client = oauthClientCredentialZod.safeParse(parseJson(secret, secretPath));
    if (!client.success) {
      throw new Error(
        `${secretPath} must hold { "clientId", "clientSecret" }:\n${z.prettifyError(client.error)}`,
      );
    }
    providers.tokens = createOAuthTokenSource(
      { tokenUrl: entry.tokenUrl, scope: entry.scope, ...client.data },
      { fetch: deps.fetch, now: deps.now },
    );
  }

  const handler = createProxyHandler({
    name,
    entry,
    token,
    allowLoopback: deps.env.CLACK_SIDECAR_ALLOW_LOOPBACK === "1",
    credentialHeader: () => buildCredentialHeader(entry, secret, providers),
    credentialRejected: (value) => {
      if (providers.tokens !== undefined && value.startsWith(BEARER_PREFIX)) {
        providers.tokens.invalidate(value.slice(BEARER_PREFIX.length));
      }
    },
    request: upstream.protocol === "https:" ? httpsRequest : httpRequest,
    log: deps.log,
  });
  deps.listen(handler, entry.port);
}

import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { z } from "zod";
import { SIDECAR_NAME_PATTERN, googleIapEntryZod, headerEntryZod } from "../sidecars/schema.js";
import { buildCredentialHeader } from "./credential.js";
import { createProxyHandler } from "./handler.js";
import { createIapSigner, serviceAccountKeyZod } from "./iapSigner.js";

const ENTRY_FILE = "/run/clack/entry.json";
const TOKEN_FILE = "/run/clack/token";
const SECRETS_DIR = "/run/clack/secrets";

const entryFileZod = z.object({
  name: z.string().regex(SIDECAR_NAME_PATTERN),
  entry: z.discriminatedUnion("kind", [googleIapEntryZod, headerEntryZod]),
});

export interface SidecarProxyDeps {
  readFile: (path: string) => string;
  env: NodeJS.ProcessEnv;
  log: (line: string) => void;
  listen: (handler: (req: IncomingMessage, res: ServerResponse) => void, port: number) => void;
}

function parseJson(text: string, label: string): unknown {
  try {
    return JSON.parse(text);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`${label} is not valid JSON: ${reason}`, { cause: err });
  }
}

/** Reads the mounted entry, token and secret, builds the credential header once, then listens on the entry's port. */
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

  let signer: (() => string) | undefined;
  if (entry.kind === "googleIap") {
    const key = serviceAccountKeyZod.safeParse(parseJson(secret, secretPath));
    if (!key.success) {
      throw new Error(`${secretPath} is not a service-account key:\n${z.prettifyError(key.error)}`);
    }
    signer = createIapSigner(key.data, entry.audience ?? `${upstream.origin}/*`);
  }

  const credentialHeader = (): { name: string; value: string } =>
    buildCredentialHeader(entry, secret, signer);
  try {
    credentialHeader();
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`sidecar ${name}: cannot build the credential header: ${reason}`, {
      cause: err,
    });
  }

  const handler = createProxyHandler({
    name,
    entry,
    token,
    allowLoopback: deps.env.CLACK_SIDECAR_ALLOW_LOOPBACK === "1",
    credentialHeader,
    request: upstream.protocol === "https:" ? httpsRequest : httpRequest,
    log: deps.log,
  });
  deps.listen(handler, entry.port);
}

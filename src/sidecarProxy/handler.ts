import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse, request } from "node:http";
import type { GoogleIapEntry, HeaderEntry } from "../sidecars/schema.js";
import { hasAccess } from "./access.js";
import { matchesAllow } from "./allow.js";

export interface ProxyHandlerDeps {
  name: string;
  entry: GoogleIapEntry | HeaderEntry;
  token: string;
  allowLoopback: boolean;
  credentialHeader: () => { name: string; value: string };
  request: typeof request;
  log: (line: string) => void;
}

const TOKEN_HEADER = "x-clack-sidecar-token";
const DROPPED_HEADERS = new Set([
  "host",
  "connection",
  "proxy-connection",
  "keep-alive",
  "transfer-encoding",
  TOKEN_HEADER,
]);

/**
 * True when `path` is already in normal form: no dot segments (`..` or `.`, encoded or not) and no
 * encoded slash or backslash, so the upstream resolves the same path the allow list matched.
 */
function isNormalPath(path: string): boolean {
  if (/%2f|%5c/i.test(path)) return false;
  return new URL(path, "http://sidecar").pathname === path;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function sendText(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { "content-type": "text/plain" });
  res.end(body);
}

/** Request handler: checks access and the allow list, then forwards to the upstream with the credential set. */
export function createProxyHandler(
  deps: ProxyHandlerDeps,
): (req: IncomingMessage, res: ServerResponse) => void {
  const upstream = new URL(deps.entry.upstream);
  return (req, res) => {
    const method = req.method ?? "GET";
    const url = req.url ?? "/";
    const path = url.split("?")[0] ?? "/";
    if (method === "GET" && path === "/__healthz") {
      sendText(res, 200, "ok");
      return;
    }
    const tokenHeader = req.headers[TOKEN_HEADER];
    const access = hasAccess(
      {
        host: req.headers.host,
        tokenHeader: typeof tokenHeader === "string" ? tokenHeader : undefined,
      },
      { name: deps.name, token: deps.token, allowLoopback: deps.allowLoopback },
    );
    if (!access) {
      sendText(res, 401, "sidecar: access token required");
      return;
    }
    if (!isNormalPath(path)) {
      sendText(
        res,
        400,
        "sidecar: the request path must not contain dot segments or encoded slashes",
      );
      return;
    }
    if (!matchesAllow(deps.entry.allow, method, path)) {
      sendText(res, 405, `sidecar: ${method} ${path} is not allowed`);
      return;
    }

    let credential: { name: string; value: string };
    try {
      credential = deps.credentialHeader();
    } catch (err) {
      deps.log(`sidecar ${deps.name}: credential error: ${errorMessage(err)}`);
      sendText(res, 502, "sidecar: credential error");
      return;
    }
    const headers: OutgoingHttpHeaders = {};
    for (const [key, value] of Object.entries(req.headers)) {
      const lower = key.toLowerCase();
      if (DROPPED_HEADERS.has(lower) || lower === credential.name) continue;
      if (value !== undefined) headers[lower] = value;
    }
    headers[credential.name] = credential.value;

    const upstreamReq = deps.request(
      {
        protocol: upstream.protocol,
        hostname: upstream.hostname,
        port: upstream.port === "" ? undefined : upstream.port,
        method,
        path: url,
        headers,
      },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
        upstreamRes.pipe(res);
      },
    );
    upstreamReq.on("error", (err) => {
      deps.log(`sidecar ${deps.name}: upstream error: ${err.message}`);
      if (!res.headersSent) sendText(res, 502, "sidecar: upstream error");
      else res.end();
    });
    req.pipe(upstreamReq);
  };
}

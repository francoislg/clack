import type { IncomingMessage, ServerResponse } from "node:http";
import { SECURITY_HEADERS } from "./pages.js";
import type { RelayRequest, RelayResponse } from "./router.js";

const URL_BASE = "http://relay.invalid";
const BODY_ROUTES: ReadonlySet<string> = new Set(["/states", "/claim"]);

export interface RelayServerOptions {
  maxBodyBytes?: number;
  log?: (line: string) => void;
}

function parseUrl(target: string): URL | null {
  try {
    return new URL(target, URL_BASE);
  } catch {
    return null;
  }
}

function send(res: ServerResponse, response: RelayResponse): void {
  res.writeHead(response.status, response.headers);
  res.end(response.body);
}

type BodyResult = { body: string } | { failure: "too_large" | "aborted" };

function readBody(
  req: IncomingMessage,
  maxBodyBytes: number,
  done: (result: BodyResult) => void,
): void {
  const chunks: Buffer[] = [];
  let size = 0;
  let finished = false;
  const finish = (result: BodyResult): void => {
    if (finished) return;
    finished = true;
    done(result);
  };
  req.on("data", (chunk: Buffer) => {
    if (finished) return;
    size += chunk.length;
    if (size > maxBodyBytes) {
      finish({ failure: "too_large" });
      return;
    }
    chunks.push(chunk);
  });
  req.on("end", () => finish({ body: Buffer.concat(chunks).toString("utf8") }));
  req.on("error", () => finish({ failure: "aborted" }));
}

export function createRelayServerHandler(
  router: (req: RelayRequest) => RelayResponse,
  { maxBodyBytes = 4096, log = () => {} }: RelayServerOptions = {},
): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    const url = parseUrl(req.url ?? "/");
    if (url === null) {
      log("oauth-relay OTHER other 400 bad_url");
      send(res, { status: 400, headers: { ...SECURITY_HEADERS }, body: "" });
      return;
    }
    const method = req.method ?? "";
    const acceptLanguage = req.headers["accept-language"];
    const toRelayRequest = (body: string | null): RelayRequest => ({
      method,
      path: url.pathname,
      query: url.searchParams,
      headers: {
        ...(req.headers.authorization === undefined
          ? {}
          : { authorization: req.headers.authorization }),
        ...(acceptLanguage === undefined ? {} : { acceptLanguage }),
      },
      body,
    });

    if (method !== "POST") {
      send(res, router(toRelayRequest(null)));
      return;
    }
    readBody(req, maxBodyBytes, (result) => {
      if ("failure" in result) {
        const route = BODY_ROUTES.has(url.pathname) ? url.pathname : "other";
        log(`oauth-relay POST ${route} 400 ${result.failure}`);
        if (!res.headersSent && !res.destroyed) {
          res.setHeader("connection", "close");
          send(res, { status: 400, headers: { ...SECURITY_HEADERS }, body: "" });
        }
        req.destroy();
        return;
      }
      send(res, router(toRelayRequest(result.body)));
    });
  };
}

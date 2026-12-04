import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { once } from "node:events";
import {
  createServer,
  request,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
  type ServerResponse,
} from "node:http";
import type { HeaderEntry } from "../sidecars/schema.js";
import { createProxyHandler, type ProxyHandlerDeps } from "./handler.js";

const TOKEN = "tok123";

interface ReceivedRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

interface ProxyResponse {
  status: number;
  body: string;
}

async function listen(server: Server): Promise<number> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no TCP address");
  return address.port;
}

async function close(server: Server): Promise<void> {
  if (!server.listening) return;
  server.closeAllConnections();
  server.close();
  await once(server, "close");
}

async function readBody(stream: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString("utf8");
}

describe("sidecar proxy handler", () => {
  let upstream: Server;
  let proxy: Server;
  let upstreamPort: number;
  let proxyPort: number;
  let received: ReturnType<typeof vi.fn<(req: ReceivedRequest) => void>>;
  let log: ReturnType<typeof vi.fn<ProxyHandlerDeps["log"]>>;
  let credentialHeader: ReturnType<typeof vi.fn<ProxyHandlerDeps["credentialHeader"]>>;
  let credentialRejected: ReturnType<typeof vi.fn<ProxyHandlerDeps["credentialRejected"]>>;

  async function answerUpstream(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readBody(req);
    received({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body });
    const status = req.url === "/api/expired" ? 401 : 200;
    res.writeHead(status, { "content-type": "text/plain", "x-upstream": "yes" });
    res.end(`upstream ${req.method} ${req.url}`);
  }

  beforeEach(async () => {
    received = vi.fn<(req: ReceivedRequest) => void>();
    log = vi.fn<ProxyHandlerDeps["log"]>();
    credentialHeader = vi
      .fn<ProxyHandlerDeps["credentialHeader"]>()
      .mockResolvedValue({ name: "x-api-key", value: "the-secret" });
    credentialRejected = vi.fn<ProxyHandlerDeps["credentialRejected"]>();
    upstream = createServer((req, res) => {
      answerUpstream(req, res).catch((err: unknown) => {
        res.destroy(err instanceof Error ? err : new Error(String(err)));
      });
    });
    upstreamPort = await listen(upstream);
    const entry: HeaderEntry = {
      kind: "header",
      port: 0,
      upstream: `http://127.0.0.1:${upstreamPort}`,
      allow: ["GET *", "POST /api/dataset*"],
      credential: "api-key",
      header: "X-API-Key",
      format: "{secret}",
    };
    proxy = createServer(
      createProxyHandler({
        name: "metabase",
        entry,
        token: TOKEN,
        allowLoopback: false,
        credentialHeader,
        credentialRejected,
        request,
        log,
      }),
    );
    proxyPort = await listen(proxy);
  });

  afterEach(async () => {
    await close(proxy);
    await close(upstream);
  });

  async function send(
    method: string,
    path: string,
    headers: OutgoingHttpHeaders,
    body?: string,
  ): Promise<ProxyResponse> {
    const req = request({ host: "127.0.0.1", port: proxyPort, method, path, headers });
    const response = new Promise<IncomingMessage>((resolve, reject) => {
      req.once("response", resolve);
      req.once("error", reject);
    });
    req.end(body);
    const res = await response;
    return { status: res.statusCode ?? 0, body: await readBody(res) };
  }

  const aliasHost = `sc-metabase-${TOKEN}:8000`;

  it("answers healthz", async () => {
    expect(await send("GET", "/__healthz", {})).toEqual({ status: 200, body: "ok" });
    expect(received).not.toHaveBeenCalled();
  });

  it("refuses a request without the token", async () => {
    const res = await send("GET", "/api/user", { host: "clack-sidecar-metabase:8000" });
    expect(res).toEqual({ status: 401, body: "sidecar: access token required" });
    expect(received).not.toHaveBeenCalled();
  });

  it("refuses an IP host", async () => {
    const res = await send("GET", "/api/user", { host: `127.0.0.1:${proxyPort}` });
    expect(res.status).toBe(401);
    expect(received).not.toHaveBeenCalled();
  });

  it("forwards an allowed request from the alias host with the credential", async () => {
    const res = await send("GET", "/api/user?x=1", {
      host: aliasHost,
      "x-api-key": "client-supplied",
      "x-other": "kept",
    });
    expect(res).toEqual({ status: 200, body: "upstream GET /api/user?x=1" });
    expect(received).toHaveBeenCalledOnce();
    const seen = received.mock.calls[0]?.[0];
    expect(seen?.headers["x-api-key"]).toBe("the-secret");
    expect(seen?.headers["x-other"]).toBe("kept");
    expect(seen?.headers["x-clack-sidecar-token"]).toBeUndefined();
    expect(seen?.headers.host).toBe(`127.0.0.1:${upstreamPort}`);
  });

  it("forwards the request body", async () => {
    const res = await send("POST", "/api/dataset", { host: aliasHost }, '{"q":1}');
    expect(res.status).toBe(200);
    expect(received.mock.calls[0]?.[0].body).toBe('{"q":1}');
  });

  it("refuses a method the allow list does not cover", async () => {
    const res = await send("DELETE", "/api/card/1", { host: aliasHost });
    expect(res).toEqual({ status: 405, body: "sidecar: DELETE /api/card/1 is not allowed" });
    expect(received).not.toHaveBeenCalled();
  });

  it.each([
    "/api/dataset/../card/1",
    "/api/dataset/%2e%2e/card/1",
    "/api/dataset/./x",
    "/api/dataset%2Fx",
    "/api/dataset%5cx",
  ])("refuses the non-normal path %s before matching the allow list", async (path) => {
    const res = await send("POST", path, { host: aliasHost });
    expect(res).toEqual({
      status: 400,
      body: "sidecar: the request path must not contain dot segments or encoded slashes",
    });
    expect(received).not.toHaveBeenCalled();
  });

  it("accepts the token header", async () => {
    const res = await send("GET", "/api/user", {
      host: "172.18.0.4:8000",
      "x-clack-sidecar-token": TOKEN,
    });
    expect(res.status).toBe(200);
    expect(received.mock.calls[0]?.[0].headers["x-clack-sidecar-token"]).toBeUndefined();
  });

  it("answers 502 when the upstream is down", async () => {
    await close(upstream);
    const res = await send("GET", "/api/user", { host: aliasHost });
    expect(res).toEqual({ status: 502, body: "sidecar: upstream error" });
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/^sidecar metabase: upstream error:/));
  });

  it("answers 502 without forwarding when the credential header fails", async () => {
    credentialHeader.mockRejectedValue(new Error("bad key"));
    const res = await send("GET", "/api/user", { host: aliasHost });
    expect(res).toEqual({ status: 502, body: "sidecar: credential error" });
    expect(received).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith("sidecar metabase: credential error: bad key");
  });

  it("passes an upstream 401 through and reports the credential it rejected", async () => {
    const res = await send("GET", "/api/expired", { host: aliasHost });
    expect(res).toEqual({ status: 401, body: "upstream GET /api/expired" });
    expect(credentialRejected).toHaveBeenCalledWith("the-secret");
  });

  it("does not report the credential on a successful response", async () => {
    await send("GET", "/api/user", { host: aliasHost });
    expect(credentialRejected).not.toHaveBeenCalled();
  });
});

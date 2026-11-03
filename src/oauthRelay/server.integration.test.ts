import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { connect } from "node:net";
import { createPages } from "./pages.js";
import { createRouter } from "./router.js";
import { createRelayServerHandler } from "./server.js";
import { createRelayStore } from "./store.js";

const SECRET = "relay-secret-token";
const STATE = "S".repeat(43);

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

describe("oauth relay server", () => {
  let server: Server;
  let port: number;
  let base: string;
  let log: ReturnType<typeof vi.fn<(line: string) => void>>;

  beforeEach(async () => {
    log = vi.fn<(line: string) => void>();
    const router = createRouter({
      secretSha256: sha256(SECRET),
      store: createRelayStore({ now: Date.now }),
      pages: createPages({ teamId: "T123", appId: "A456" }),
      log: () => {},
    });
    server = createServer(createRelayServerHandler(router, { log }));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("no TCP address");
    port = address.port;
    base = `http://127.0.0.1:${port}`;
  });

  async function rawRequest(text: string): Promise<string> {
    const socket = connect(port, "127.0.0.1");
    await once(socket, "connect");
    socket.end(text);
    const chunks: Buffer[] = [];
    for await (const chunk of socket) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
    return Buffer.concat(chunks).toString("utf8");
  }

  afterEach(async () => {
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  });

  function post(path: string, body: string): Promise<Response> {
    return fetch(`${base}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${SECRET}`, "content-type": "application/json" },
      body,
    });
  }

  it("rejects a body over the limit", async () => {
    const res = await post("/claim", "x".repeat(5 * 1024));
    expect(res.status).toBe(400);
    expect(await res.text()).toBe("");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(log).toHaveBeenCalledWith("oauth-relay POST /claim 400 too_large");
  });

  it("logs an oversized body on another path as other", async () => {
    const res = await post("/nope", "x".repeat(5 * 1024));
    expect(res.status).toBe(400);
    expect(log).toHaveBeenCalledWith("oauth-relay POST other 400 too_large");
  });

  it("logs a body the client aborts mid-upload", async () => {
    const logged = new Promise<string>((resolve) => {
      log.mockImplementation((line) => {
        if (line.endsWith(" aborted")) resolve(line);
      });
    });
    const socket = connect(port, "127.0.0.1");
    await once(socket, "connect");
    socket.write(
      'POST /claim HTTP/1.1\r\nHost: relay\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{"hashes":',
    );
    socket.destroy();
    expect(await logged).toBe("oauth-relay POST /claim 400 aborted");
  });

  it("answers a malformed request target with 400 instead of crashing", async () => {
    const response = await rawRequest(
      "GET http://[ HTTP/1.1\r\nHost: relay\r\nConnection: close\r\n\r\n",
    );
    expect(response.startsWith("HTTP/1.1 400")).toBe(true);
    expect(response).toContain("x-frame-options: DENY");
    expect(log).toHaveBeenCalledWith("oauth-relay OTHER other 400 bad_url");
  });

  it("returns 404 with an empty body for an unknown path", async () => {
    const res = await fetch(`${base}/nope`);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("");
  });

  it("relays a code from callback to a single claim", async () => {
    expect((await post("/states", JSON.stringify({ hash: sha256(STATE) }))).status).toBe(204);

    const page = await fetch(`${base}/callback?code=the-code&state=${STATE}`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(await page.text()).toContain("Connected");

    const claimBody = JSON.stringify({ hashes: [sha256(STATE)] });
    const first = await post("/claim", claimBody);
    expect(await first.json()).toEqual({ results: [{ hash: sha256(STATE), code: "the-code" }] });
    const second = await post("/claim", claimBody);
    expect(await second.json()).toEqual({ results: [] });
  });
});

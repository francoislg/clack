import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { logger } from "../logger.js";
import type { LauncherConfig } from "./config.js";
import { createLauncherServer } from "./server.js";

const MIB = 1024 * 1024;

interface ReceivedRequest {
  method: string;
  url: string;
  body: string;
}

const CONTAINER_LIST = [
  { Id: "1", Names: ["/clack"] },
  { Id: "2", Names: ["/clack-playwright"] },
  { Id: "3", Names: ["/clack-svc-web-db"] },
];

function cannedResponse(req: ReceivedRequest, res: ServerResponse): void {
  const json = (status: number, payload: object): void => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(payload));
  };
  if (req.method === "GET" && req.url.startsWith("/containers/json")) {
    json(200, CONTAINER_LIST);
  } else if (req.method === "GET" && req.url === "/containers/clack-svc-web-db/json") {
    json(200, { Name: "/clack-svc-web-db", HostConfig: { Memory: 256 * MIB } });
  } else if (req.method === "POST" && req.url.startsWith("/containers/create")) {
    json(201, { Id: "new", Warnings: [] });
  } else if (req.method === "POST" && req.url.endsWith("/start")) {
    res.writeHead(204);
    res.end();
  } else {
    json(404, { message: "not found" });
  }
}

async function listen(server: Server): Promise<number> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no TCP address");
  return address.port;
}

async function close(server: Server): Promise<void> {
  server.closeAllConnections();
  server.close();
  await once(server, "close");
}

function createBody(extraHostConfig: object = {}): object {
  return {
    Image: "mysql:8.0",
    Env: ["MYSQL_ROOT_PASSWORD=root"],
    HostConfig: {
      Memory: 256 * MIB,
      MemorySwap: 256 * MIB,
      NetworkMode: "clack-svc",
      Tmpfs: { "/var/lib/mysql": "" },
      SecurityOpt: ["no-new-privileges"],
      ...extraHostConfig,
    },
  };
}

describe("service launcher server", () => {
  let upstream: Server;
  let launcher: Server | undefined;
  let upstreamPort: number;
  let received: ReturnType<typeof vi.fn<(req: ReceivedRequest) => void>>;

  beforeEach(async () => {
    vi.spyOn(logger, "warn").mockImplementation(() => false);
    received = vi.fn<(req: ReceivedRequest) => void>();
    upstream = createServer((req: IncomingMessage, res: ServerResponse) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const record: ReceivedRequest = {
          method: req.method ?? "",
          url: req.url ?? "",
          body: Buffer.concat(chunks).toString("utf8"),
        };
        received(record);
        cannedResponse(record, res);
      });
    });
    upstreamPort = await listen(upstream);
  });

  afterEach(async () => {
    if (launcher) await close(launcher);
    launcher = undefined;
    await close(upstream);
  });

  async function startLauncher(budgetMb: number): Promise<string> {
    const config: LauncherConfig = {
      imageAllowlist: ["mysql:8.0"],
      budgetMb,
      port: 0,
      dockerSocket: "/nonexistent.sock",
      allowLoopbackPublish: true,
    };
    launcher = createLauncherServer(config, {
      upstream: { host: "127.0.0.1", port: upstreamPort },
    });
    const port = await listen(launcher);
    return `http://127.0.0.1:${port}`;
  }

  function upstreamCreates(): ReceivedRequest[] {
    return received.mock.calls
      .map(([req]) => req)
      .filter((req) => req.url.startsWith("/containers/create"));
  }

  it("refuses a container outside the namespace without reaching the daemon", async () => {
    const base = await startLauncher(1024);
    const response = await fetch(`${base}/containers/clack/json`);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ message: expect.any(String) });
    expect(received).not.toHaveBeenCalled();
  });

  it("refuses a create body over 64 KiB without forwarding it", async () => {
    const base = await startLauncher(1024);
    const body = JSON.stringify({ ...createBody(), Env: [`X=${"a".repeat(70 * 1024)}`] });
    const response = await fetch(`${base}/containers/create?name=clack-svc-web-cache`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    expect(response.status).toBe(413);
    expect(upstreamCreates()).toEqual([]);
  });

  it("refuses a create body that is not valid JSON", async () => {
    const base = await startLauncher(1024);
    const response = await fetch(`${base}/containers/create?name=clack-svc-web-cache`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not json",
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ message: "Request body is not valid JSON" });
    expect(upstreamCreates()).toEqual([]);
  });

  it("answers 502 when the docker daemon is unreachable", async () => {
    await close(upstream);
    upstream = createServer();
    await listen(upstream);
    launcher = createLauncherServer(
      {
        imageAllowlist: [],
        budgetMb: 1024,
        port: 0,
        dockerSocket: "/nonexistent.sock",
        allowLoopbackPublish: false,
      },
      { upstream: { host: "127.0.0.1", port: upstreamPort } },
    );
    const port = await listen(launcher);
    const response = await fetch(`http://127.0.0.1:${port}/containers/json?all=1`);
    expect(response.status).toBe(502);
  });

  it("lists only service containers", async () => {
    const base = await startLauncher(1024);
    const response = await fetch(`${base}/containers/json?all=1`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([{ Id: "3", Names: ["/clack-svc-web-db"] }]);
  });

  it("forwards a valid create with the same body", async () => {
    const base = await startLauncher(1024);
    const body = JSON.stringify(createBody());
    const response = await fetch(`${base}/containers/create?name=clack-svc-web-cache`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ Id: "new", Warnings: [] });
    expect(upstreamCreates()).toEqual([
      { method: "POST", url: "/containers/create?name=clack-svc-web-cache", body },
    ]);
  });

  function repoServiceBody(hostIp: string): object {
    return {
      ...createBody({
        RestartPolicy: { Name: "unless-stopped" },
        PortBindings: { "3306/tcp": [{ HostIp: hostIp, HostPort: "" }] },
      }),
      ExposedPorts: { "3306/tcp": {} },
      Labels: { "clack.repo-service": "true" },
    };
  }

  it("forwards a repo service create publishing on loopback", async () => {
    const base = await startLauncher(1024);
    const body = JSON.stringify(repoServiceBody("127.0.0.1"));
    const response = await fetch(`${base}/containers/create?name=clack-svc-repo-acme-app-db`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    expect(response.status).toBe(201);
    expect(upstreamCreates()).toEqual([
      { method: "POST", url: "/containers/create?name=clack-svc-repo-acme-app-db", body },
    ]);
  });

  it("refuses a repo service create publishing on 0.0.0.0", async () => {
    const base = await startLauncher(1024);
    const response = await fetch(`${base}/containers/create?name=clack-svc-repo-acme-app-db`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(repoServiceBody("0.0.0.0")),
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      message: "HostConfig.PortBindings: host IP '0.0.0.0' is not allowed; only 127.0.0.1",
    });
    expect(upstreamCreates()).toEqual([]);
  });

  it("forwards a start", async () => {
    const base = await startLauncher(1024);
    const response = await fetch(`${base}/containers/clack-svc-web-db/start`, { method: "POST" });
    expect(response.status).toBe(204);
    expect(received).toHaveBeenCalledWith({
      method: "POST",
      url: "/containers/clack-svc-web-db/start",
      body: "",
    });
  });

  it("forwards a start without the body it was sent", async () => {
    const base = await startLauncher(1024);
    const response = await fetch(`${base}/containers/clack-svc-web-db/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ Binds: ["/:/host"], Privileged: true }),
    });
    expect(response.status).toBe(204);
    expect(received).toHaveBeenCalledWith({
      method: "POST",
      url: "/containers/clack-svc-web-db/start",
      body: "",
    });
  });

  it("refuses a create with Binds and never forwards it", async () => {
    const base = await startLauncher(1024);
    const response = await fetch(`${base}/containers/create?name=clack-svc-web-cache`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(createBody({ Binds: ["/:/host"] })),
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      message: expect.stringContaining("HostConfig.Binds is not allowed"),
    });
    expect(upstreamCreates()).toEqual([]);
  });

  it("refuses a create that exceeds the budget given the existing containers", async () => {
    const base = await startLauncher(300);
    const response = await fetch(`${base}/containers/create?name=clack-svc-web-cache`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(createBody()),
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      message: expect.stringContaining("budget"),
    });
    expect(upstreamCreates()).toEqual([]);
    expect(received).toHaveBeenCalledWith(
      expect.objectContaining({ method: "GET", url: "/containers/clack-svc-web-db/json" }),
    );
  });
});

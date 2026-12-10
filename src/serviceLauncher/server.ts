import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
  type ServerResponse,
} from "node:http";
import { z } from "zod";
import { logger } from "../logger.js";
import type { LauncherConfig } from "./config.js";
import {
  classifyRequest,
  filterContainerList,
  memoryBytesToMb,
  serviceNamesOf,
  validateCreateBody,
} from "./validation.js";

const MAX_CREATE_BODY_BYTES = 64 * 1024;

export interface UpstreamTarget {
  socketPath?: string;
  host?: string;
  port?: number;
}

export interface LauncherServerDeps {
  upstream?: UpstreamTarget;
}

interface BufferedResponse {
  status: number;
  contentType: string | undefined;
  body: Buffer;
}

class BodyTooLargeError extends Error {}

const inspectZod = z.looseObject({
  HostConfig: z.looseObject({ Memory: z.number().optional() }).optional(),
});

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

function refuseRequest(res: ServerResponse, method: string, path: string, reason: string): void {
  logger.warn(`Service launcher refused ${method} ${path}: ${reason}`);
  sendJson(res, 403, { message: reason });
}

function openUpstream(
  upstream: UpstreamTarget,
  method: string,
  path: string,
  headers: OutgoingHttpHeaders,
): { request: ReturnType<typeof httpRequest>; response: Promise<IncomingMessage> } {
  const request = httpRequest({ ...upstream, method, path, headers });
  const response = new Promise<IncomingMessage>((resolve, reject) => {
    request.once("response", resolve);
    request.once("error", reject);
  });
  return { request, response };
}

async function readAll(stream: IncomingMessage, limit?: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const buffer: Buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buffer.length;
    if (limit !== undefined && size > limit) throw new BodyTooLargeError();
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

async function bufferedUpstream(
  upstream: UpstreamTarget,
  method: string,
  path: string,
  body?: Buffer,
  contentType?: string,
): Promise<BufferedResponse> {
  const headers: OutgoingHttpHeaders = {};
  if (body) {
    headers["content-type"] = contentType ?? "application/json";
    headers["content-length"] = body.length;
  }
  const { request, response } = openUpstream(upstream, method, path, headers);
  request.end(body);
  const upstreamResponse = await response;
  return {
    status: upstreamResponse.statusCode ?? 502,
    contentType: upstreamResponse.headers["content-type"],
    body: await readAll(upstreamResponse),
  };
}

function sendBuffered(res: ServerResponse, response: BufferedResponse): void {
  res.writeHead(response.status, {
    ...(response.contentType && { "content-type": response.contentType }),
    "content-length": response.body.length,
  });
  res.end(response.body);
}

function parseJson(body: Buffer): unknown {
  return JSON.parse(body.toString("utf8"));
}

/** Memory (MB) held by every existing service container, running or not. */
async function serviceMemoryInUse(upstream: UpstreamTarget): Promise<number> {
  const list = await bufferedUpstream(upstream, "GET", "/containers/json?all=1");
  if (list.status !== 200) throw new Error(`container list returned HTTP ${list.status}`);
  const names = filterContainerList(parseJson(list.body)).flatMap(serviceNamesOf);
  let usedMb = 0;
  for (const name of new Set(names)) {
    const inspect = await bufferedUpstream(upstream, "GET", `/containers/${name}/json`);
    // Removed between the list and the inspect: it holds no memory.
    if (inspect.status === 404) continue;
    if (inspect.status !== 200) {
      throw new Error(`inspect of ${name} returned HTTP ${inspect.status}`);
    }
    const parsed = inspectZod.safeParse(parseJson(inspect.body));
    usedMb += memoryBytesToMb(parsed.success ? (parsed.data.HostConfig?.Memory ?? 0) : 0);
  }
  return usedMb;
}

async function handleCreate(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  name: string,
  config: LauncherConfig,
  upstream: UpstreamTarget,
): Promise<void> {
  let raw: Buffer;
  try {
    raw = await readAll(req, MAX_CREATE_BODY_BYTES);
  } catch (err) {
    if (!(err instanceof BodyTooLargeError)) throw err;
    logger.warn(`Service launcher refused POST ${path}: body over ${MAX_CREATE_BODY_BYTES} bytes`);
    res.once("finish", () => req.destroy());
    sendJson(res, 413, { message: `Request body exceeds ${MAX_CREATE_BODY_BYTES} bytes` });
    return;
  }
  let body: unknown;
  try {
    body = parseJson(raw);
  } catch {
    refuseRequest(res, "POST", path, "Request body is not valid JSON");
    return;
  }
  const usedMb = await serviceMemoryInUse(upstream);
  const verdict = validateCreateBody(body, {
    allowlist: config.imageAllowlist,
    budgetMb: config.budgetMb,
    usedMb,
    name,
    allowLoopbackPublish: config.allowLoopbackPublish,
  });
  if (!verdict.ok) {
    refuseRequest(res, "POST", path, verdict.reason);
    return;
  }
  sendBuffered(
    res,
    await bufferedUpstream(upstream, "POST", path, raw, req.headers["content-type"]),
  );
}

async function handleList(
  res: ServerResponse,
  path: string,
  upstream: UpstreamTarget,
): Promise<void> {
  const response = await bufferedUpstream(upstream, "GET", path);
  if (response.status !== 200) {
    sendBuffered(res, response);
    return;
  }
  sendJson(res, 200, filterContainerList(parseJson(response.body)));
}

/**
 * Forwards a request without its body: no route other than create needs one, and a body
 * on start (an old API's HostConfig) would bypass the create checks.
 */
async function handleForward(
  res: ServerResponse,
  method: string,
  path: string,
  upstream: UpstreamTarget,
): Promise<void> {
  const { request, response } = openUpstream(upstream, method, path, {});
  request.end();
  // A client that leaves mid-pull shouldn't keep the daemon request running.
  res.once("close", () => request.destroy());
  const upstreamResponse = await response;
  const contentType = upstreamResponse.headers["content-type"];
  res.writeHead(upstreamResponse.statusCode ?? 502, {
    ...(contentType && { "content-type": contentType }),
  });
  upstreamResponse.pipe(res);
  await new Promise<void>((resolve, reject) => {
    upstreamResponse.once("end", resolve);
    upstreamResponse.once("error", reject);
  });
}

/**
 * HTTP front for the Docker socket that forwards only the Engine API calls the tester
 * service lifecycle makes; everything else gets a 403 and never reaches the daemon.
 */
export function createLauncherServer(
  config: LauncherConfig,
  deps: LauncherServerDeps = {},
): Server {
  const upstream = deps.upstream ?? { socketPath: config.dockerSocket };
  // Creates run one at a time, so two of them can't both pass the budget on the same count.
  let createQueue: Promise<void> = Promise.resolve();
  const queueCreate = (run: () => Promise<void>): Promise<void> => {
    const queued = createQueue.then(run);
    createQueue = queued.catch(() => undefined);
    return queued;
  };

  return createServer((req, res) => {
    res.on("error", (err) => logger.warn(`Service launcher response error: ${err.message}`));
    const method = req.method ?? "GET";
    const path = req.url ?? "/";
    const classification = classifyRequest(method, path, config.imageAllowlist);
    if (!classification.ok) {
      refuseRequest(res, method, path, classification.reason);
      return;
    }

    const { route } = classification;
    const handled =
      route.kind === "containerCreate"
        ? queueCreate(() => handleCreate(req, res, path, route.name, config, upstream))
        : route.kind === "containerList"
          ? handleList(res, path, upstream)
          : handleForward(res, method, path, upstream);

    handled.catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      logger.warn(`Service launcher upstream error on ${method} ${path}: ${message}`);
      if (res.headersSent || res.destroyed) {
        res.destroy();
        return;
      }
      sendJson(res, 502, { message: `Docker daemon request failed: ${message}` });
    });
  });
}

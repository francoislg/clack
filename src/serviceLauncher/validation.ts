import { z } from "zod";
import {
  LAUNCHER_CONTAINER_NAME,
  REPO_SERVICE_CONTAINER_PREFIX,
  REPO_SERVICE_LABEL,
  SERVICE_NAME_PATTERN,
  SERVICE_NETWORK,
} from "./namespace.js";

export type LauncherRoute =
  | { kind: "ping" }
  | { kind: "imageInspect"; image: string }
  | { kind: "imagePull"; image: string }
  | { kind: "containerList"; query: string }
  | { kind: "containerCreate"; name: string }
  | { kind: "containerStart"; name: string }
  | { kind: "containerStop"; name: string }
  | { kind: "containerRemove"; name: string; query: string }
  | { kind: "containerInspect"; name: string };

export type Classification = { ok: true; route: LauncherRoute } | { ok: false; reason: string };

export type ValidationResult = { ok: true } | { ok: false; reason: string };

const API_VERSION_PREFIX = /^\/v\d+\.\d+(?=\/)/;

function refuse(reason: string): Classification {
  return { ok: false, reason };
}

function splitPath(rawPath: string): { path: string; query: string } {
  const queryIndex = rawPath.indexOf("?");
  const path = queryIndex === -1 ? rawPath : rawPath.slice(0, queryIndex);
  const query = queryIndex === -1 ? "" : rawPath.slice(queryIndex + 1);
  return { path: path.replace(API_VERSION_PREFIX, ""), query };
}

/** A tester service container: inside the `clack-svc-` namespace and not the launcher itself. */
function isServiceContainerName(name: string): boolean {
  return SERVICE_NAME_PATTERN.test(name) && name !== LAUNCHER_CONTAINER_NAME;
}

function outsideNamespace(name: string): Classification {
  return refuse(
    name === LAUNCHER_CONTAINER_NAME
      ? `Container '${name}' is the service launcher itself`
      : `Container '${name}' is outside the clack-svc- namespace`,
  );
}

function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/** Accepts only the query parameters listed; any other one refuses the request. */
function onlyParams(params: URLSearchParams, allowed: readonly string[]): string | null {
  for (const key of params.keys()) {
    if (!allowed.includes(key)) return key;
  }
  return null;
}

function classifyImage(
  route: "imageInspect" | "imagePull",
  image: string,
  allowlist: readonly string[],
): Classification {
  if (!allowlist.includes(image)) return refuse(`Image '${image}' is not in the allowlist`);
  return { ok: true, route: { kind: route, image } };
}

function classifyContainerAction(method: string, name: string, action: string): Classification {
  if (!isServiceContainerName(name)) return outsideNamespace(name);
  if (method === "POST" && action === "start") {
    return { ok: true, route: { kind: "containerStart", name } };
  }
  if (method === "POST" && action === "stop") {
    return { ok: true, route: { kind: "containerStop", name } };
  }
  if (method === "GET" && action === "json") {
    return { ok: true, route: { kind: "containerInspect", name } };
  }
  return refuse(`${method} /containers/${name}/${action} is not allowed`);
}

export function classifyRequest(
  method: string,
  rawPath: string,
  allowlist: readonly string[],
): Classification {
  const { path, query } = splitPath(rawPath);
  const params = new URLSearchParams(query);

  if (path === "/_ping" && (method === "GET" || method === "HEAD")) {
    return { ok: true, route: { kind: "ping" } };
  }

  const imageInspect = /^\/images\/(.+)\/json$/.exec(path);
  if (imageInspect && method === "GET") {
    const image = safeDecode(imageInspect[1]);
    if (image === null) return refuse("Malformed image reference");
    return classifyImage("imageInspect", image, allowlist);
  }

  if (path === "/images/create" && method === "POST") {
    const extra = onlyParams(params, ["fromImage", "tag"]);
    if (extra) return refuse(`Query parameter '${extra}' is not allowed on image pull`);
    const fromImage = params.get("fromImage");
    const tag = params.get("tag");
    if (!fromImage || !tag) return refuse("Image pull requires both fromImage and tag");
    return classifyImage("imagePull", `${fromImage}:${tag}`, allowlist);
  }

  if (path === "/containers/json" && method === "GET") {
    return { ok: true, route: { kind: "containerList", query } };
  }

  if (path === "/containers/create" && method === "POST") {
    const extra = onlyParams(params, ["name"]);
    if (extra) return refuse(`Query parameter '${extra}' is not allowed on container create`);
    const name = params.get("name") ?? "";
    if (!isServiceContainerName(name)) return outsideNamespace(name);
    return { ok: true, route: { kind: "containerCreate", name } };
  }

  const containerAction = /^\/containers\/([^/]+)\/([^/]+)$/.exec(path);
  if (containerAction) {
    return classifyContainerAction(method, containerAction[1], containerAction[2]);
  }

  const containerRemove = /^\/containers\/([^/]+)$/.exec(path);
  if (containerRemove && method === "DELETE") {
    const name = containerRemove[1];
    if (!isServiceContainerName(name)) return outsideNamespace(name);
    return { ok: true, route: { kind: "containerRemove", name, query } };
  }

  return refuse(`${method} ${path} is not allowed`);
}

const hostConfigZod = z
  .object({
    Memory: z.number().int().positive(),
    MemorySwap: z.number().int().positive(),
    NetworkMode: z.literal(SERVICE_NETWORK),
    Tmpfs: z.record(z.string(), z.string()).optional(),
    SecurityOpt: z.tuple([z.literal("no-new-privileges")]),
    RestartPolicy: z
      .object({ Name: z.literal("unless-stopped") })
      .strict()
      .optional(),
    PortBindings: z
      .record(z.string(), z.array(z.object({ HostIp: z.string(), HostPort: z.string() }).strict()))
      .optional(),
  })
  .strict();

const createBodyZod = z
  .object({
    Image: z.string(),
    Env: z.array(z.string()).optional(),
    Cmd: z.array(z.string()).optional(),
    HostConfig: hostConfigZod,
    Labels: z.record(z.string(), z.string()).optional(),
    ExposedPorts: z.record(z.string(), z.object({}).strict()).optional(),
  })
  .strict();

type CreateBody = z.output<typeof createBodyZod>;

const PORT_BINDINGS_SHAPE = "HostConfig.PortBindings must bind exactly one <port>/tcp";

function isRepoServiceCreate(name: string, labels: CreateBody["Labels"]): boolean {
  return name.startsWith(REPO_SERVICE_CONTAINER_PREFIX) && labels?.[REPO_SERVICE_LABEL] === "true";
}

/**
 * Only a repo service may set a restart policy or publish a port, and the one port it
 * publishes binds to 127.0.0.1 alone, on a launcher that enables loopback publishing.
 */
function checkRepoServiceRules(
  body: CreateBody,
  name: string,
  allowLoopbackPublish: boolean,
): ValidationResult {
  const { HostConfig, ExposedPorts, Labels } = body;
  if (!isRepoServiceCreate(name, Labels)) {
    if (HostConfig.RestartPolicy) {
      return { ok: false, reason: "HostConfig.RestartPolicy is not allowed" };
    }
    if (HostConfig.PortBindings) {
      return { ok: false, reason: "HostConfig.PortBindings is not allowed" };
    }
    if (ExposedPorts) return { ok: false, reason: "ExposedPorts is not allowed" };
    return { ok: true };
  }
  const bindings = HostConfig.PortBindings;
  if (!bindings) {
    if (ExposedPorts) {
      return { ok: false, reason: "ExposedPorts is only allowed with a loopback port binding" };
    }
    return { ok: true };
  }
  if (!allowLoopbackPublish) {
    return {
      ok: false,
      reason: "HostConfig.PortBindings: loopback publishing is not enabled on this launcher",
    };
  }
  const ports = Object.keys(bindings);
  if (ports.length !== 1 || !/^\d+\/tcp$/.test(ports[0])) {
    return { ok: false, reason: PORT_BINDINGS_SHAPE };
  }
  const port = ports[0];
  const entries = bindings[port];
  if (entries.length !== 1) return { ok: false, reason: PORT_BINDINGS_SHAPE };
  const { HostIp, HostPort } = entries[0];
  if (HostIp !== "127.0.0.1") {
    return {
      ok: false,
      reason: `HostConfig.PortBindings: host IP '${HostIp}' is not allowed; only 127.0.0.1`,
    };
  }
  if (!/^\d*$/.test(HostPort)) {
    return {
      ok: false,
      reason: "HostConfig.PortBindings: HostPort must be empty or a port number",
    };
  }
  const exposed = Object.keys(ExposedPorts ?? {});
  if (!ExposedPorts || exposed.length !== 1 || exposed[0] !== port) {
    return { ok: false, reason: "ExposedPorts must list exactly the bound port" };
  }
  return { ok: true };
}

function describeIssue(issue: z.core.$ZodIssue): string {
  const path = issue.path.map(String);
  if (issue.code === "unrecognized_keys") {
    return issue.keys.map((key) => `${[...path, key].join(".")} is not allowed`).join("; ");
  }
  const field = path.length > 0 ? path.join(".") : "body";
  return `${field}: ${issue.message}`;
}

export interface CreateBodyLimits {
  allowlist: readonly string[];
  budgetMb: number;
  usedMb: number;
  name: string;
  allowLoopbackPublish: boolean;
}

export function memoryBytesToMb(bytes: number): number {
  return Math.ceil(bytes / 1024 / 1024);
}

export function validateCreateBody(body: unknown, opts: CreateBodyLimits): ValidationResult {
  const parsed = createBodyZod.safeParse(body);
  if (!parsed.success) {
    return { ok: false, reason: parsed.error.issues.map(describeIssue).join("; ") };
  }
  const repoServiceVerdict = checkRepoServiceRules(
    parsed.data,
    opts.name,
    opts.allowLoopbackPublish,
  );
  if (!repoServiceVerdict.ok) return repoServiceVerdict;
  const { Image, HostConfig } = parsed.data;
  if (!opts.allowlist.includes(Image)) {
    return { ok: false, reason: `Image: '${Image}' is not in the allowlist` };
  }
  if (HostConfig.MemorySwap !== HostConfig.Memory) {
    return { ok: false, reason: "HostConfig.MemorySwap must equal HostConfig.Memory" };
  }
  const requestedMb = memoryBytesToMb(HostConfig.Memory);
  if (opts.usedMb + requestedMb > opts.budgetMb) {
    return {
      ok: false,
      reason: `HostConfig.Memory: ${requestedMb} MB on top of ${opts.usedMb} MB in use exceeds the ${opts.budgetMb} MB budget`,
    };
  }
  return { ok: true };
}

const containerListZod = z.array(z.unknown());
const containerEntryZod = z.looseObject({ Names: z.array(z.string()).optional() });

/** Service container names, leading `/` stripped. */
export function serviceNamesOf(entry: unknown): string[] {
  const parsed = containerEntryZod.safeParse(entry);
  if (!parsed.success) return [];
  return (parsed.data.Names ?? [])
    .map((name) => name.replace(/^\//, ""))
    .filter(isServiceContainerName);
}

export function filterContainerList(payload: unknown): unknown[] {
  const parsed = containerListZod.safeParse(payload);
  if (!parsed.success) return [];
  return parsed.data.filter((entry) => serviceNamesOf(entry).length > 0);
}

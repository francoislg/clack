import assert from "node:assert/strict";
import { vi, type Mock } from "vitest";
import { TesterServiceError, type ServiceLifecycleDeps } from "./services.js";

/**
 * The canonical docker engine fake for the tester service lifecycle: an in-memory engine
 * behind the `ServiceLifecycleDeps["fetch"]` signature that records every call.
 */

export interface DockerCreateBody {
  Image: string;
  Env?: string[];
  Cmd?: string[];
  Labels?: Record<string, string>;
  ExposedPorts?: Record<string, object>;
  HostConfig: {
    Memory: number;
    MemorySwap: number;
    NetworkMode: string;
    Tmpfs?: Record<string, string>;
    SecurityOpt: string[];
    RestartPolicy?: { Name: string };
    PortBindings?: Record<string, Array<{ HostIp: string; HostPort: string }>>;
  };
}

export interface FakeDockerOptions {
  /** Container names (without leading slash) that pre-exist, running. */
  existing?: string[];
  /** Labels of pre-existing containers, by name. */
  labels?: Record<string, Record<string, string>>;
  /** Pre-existing containers that are stopped (`State: "exited"`). */
  stopped?: string[];
  /** Stopped containers whose inspect reports `OOMKilled: true` (exit 137). */
  oomKilled?: string[];
  /** Image refs that are already present locally. */
  images?: string[];
  /** Fail the create call for this container name. */
  failCreateFor?: string;
  /** Fail (500) every DELETE for this container name. */
  failRemoveFor?: string;
  /** Fail (500) the pull for this image ref. */
  failPullFor?: string;
  /** Fail (500) the image inspect for this image ref. */
  failInspectFor?: string;
  /** Fail (500) the container inspect for this container name. */
  failContainerInspectFor?: string;
  /** Reject the container inspect request for this container name, like a dropped connection. */
  rejectContainerInspectFor?: string;
  /** Published ports of pre-existing containers: name → { "<port>/tcp": "<host port>" }. */
  publishedPorts?: Record<string, Record<string, string>>;
  /** Fail (500, port already allocated) every start of this container name. */
  failStartFor?: string;
}

export interface FakeDocker {
  fetch: Mock<ServiceLifecycleDeps["fetch"]>;
  calls: string[];
  removed: string[];
  created: Array<{ name: string; body: DockerCreateBody }>;
  containers: Set<string>;
}

export function fakeDocker(options: FakeDockerOptions = {}): FakeDocker {
  const containers = new Set(options.existing ?? []);
  const labels = new Map(Object.entries(options.labels ?? {}));
  const stopped = new Set([...(options.stopped ?? []), ...(options.oomKilled ?? [])]);
  const oomKilled = new Set(options.oomKilled ?? []);
  const images = new Set(options.images ?? []);
  const publishedPorts = new Map(
    Object.entries(options.publishedPorts ?? {}).map(([name, ports]) => [name, { ...ports }]),
  );
  let nextHostPort = 49153;
  const calls: string[] = [];
  const removed: string[] = [];
  const created: Array<{ name: string; body: DockerCreateBody }> = [];

  const json = (status: number, body: object) => new Response(JSON.stringify(body), { status });

  const fetch = vi.fn<ServiceLifecycleDeps["fetch"]>(async (input, init) => {
    const url = new URL(input);
    const method = init?.method ?? "GET";
    const path = url.pathname;
    calls.push(`${method} ${path}${url.search}`);

    if (method === "GET" && path === "/containers/json") {
      const entries = [...containers].map((name) => ({
        Names: [`/${name}`],
        Labels: labels.get(name) ?? null,
        State: stopped.has(name) ? "exited" : "running",
      }));
      return json(200, entries);
    }
    const inspectMatch = method === "GET" ? path.match(/^\/containers\/([^/]+)\/json$/) : null;
    if (inspectMatch) {
      const name = decodeURIComponent(inspectMatch[1]);
      if (options.rejectContainerInspectFor === name) throw new Error("socket hang up");
      if (options.failContainerInspectFor === name) return json(500, { message: "daemon error" });
      if (!containers.has(name)) return json(404, {});
      const exited = stopped.has(name);
      return json(200, {
        State: {
          Status: exited ? "exited" : "running",
          OOMKilled: oomKilled.has(name),
          ExitCode: oomKilled.has(name) ? 137 : 0,
          FinishedAt: exited ? "2026-11-05T18:00:00Z" : "0001-01-01T00:00:00Z",
        },
        NetworkSettings: {
          Ports: Object.fromEntries(
            Object.entries(publishedPorts.get(name) ?? {}).map(([key, hostPort]) => [
              key,
              [{ HostIp: "127.0.0.1", HostPort: hostPort }],
            ]),
          ),
        },
      });
    }
    const removeMatch = method === "DELETE" ? path.match(/^\/containers\/([^/]+)$/) : null;
    if (removeMatch) {
      const name = decodeURIComponent(removeMatch[1]);
      if (options.failRemoveFor === name) return json(500, { message: "boom" });
      removed.push(name);
      labels.delete(name);
      stopped.delete(name);
      oomKilled.delete(name);
      publishedPorts.delete(name);
      const knew = containers.delete(name);
      return knew ? new Response(null, { status: 204 }) : json(404, {});
    }
    const imageMatch = method === "GET" ? path.match(/^\/images\/(.+)\/json$/) : null;
    if (imageMatch) {
      const ref = decodeURIComponent(imageMatch[1]);
      if (options.failInspectFor === ref) return json(500, { message: "daemon error" });
      return images.has(ref) ? json(200, {}) : json(404, {});
    }
    if (method === "POST" && path === "/images/create") {
      const ref = `${url.searchParams.get("fromImage")}:${url.searchParams.get("tag")}`;
      if (options.failPullFor === ref) return json(500, { message: "pull access denied" });
      images.add(ref);
      return new Response("pull stream", { status: 200 });
    }
    if (method === "POST" && path === "/containers/create") {
      const name = url.searchParams.get("name") ?? "";
      if (options.failCreateFor === name) return json(409, { message: "conflict" });
      containers.add(name);
      const body: DockerCreateBody = JSON.parse(String(init?.body));
      if (body.Labels) labels.set(name, body.Labels);
      if (body.HostConfig.PortBindings) {
        const ports: Record<string, string> = {};
        for (const [key, bindings] of Object.entries(body.HostConfig.PortBindings)) {
          const requested = bindings[0]?.HostPort;
          ports[key] = requested ? requested : String(nextHostPort++);
        }
        publishedPorts.set(name, ports);
      }
      created.push({ name, body });
      return json(201, { Id: name });
    }
    const startMatch = method === "POST" ? path.match(/^\/containers\/([^/]+)\/start$/) : null;
    if (startMatch) {
      const name = decodeURIComponent(startMatch[1]);
      if (options.failStartFor === name) {
        return json(500, { message: "port is already allocated" });
      }
      stopped.delete(name);
      return new Response(null, { status: 204 });
    }
    return json(500, { message: `unhandled ${method} ${path}` });
  });

  return { fetch, calls, removed, created, containers };
}

export function depsWith(
  docker: FakeDocker,
  overrides: Partial<ServiceLifecycleDeps> = {},
): ServiceLifecycleDeps {
  return {
    fetch: docker.fetch,
    probeTcp: vi.fn(async () => true),
    sleep: vi.fn(async () => {}),
    ...overrides,
  };
}

export async function expectServiceError<T>(
  promise: Promise<T>,
  kind: TesterServiceError["kind"],
): Promise<TesterServiceError> {
  try {
    await promise;
  } catch (err) {
    assert.ok(err instanceof TesterServiceError, `expected TesterServiceError, got ${err}`);
    assert.equal(err.kind, kind);
    return err;
  }
  throw new Error(`expected a '${kind}' TesterServiceError, but nothing was thrown`);
}

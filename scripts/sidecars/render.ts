import { sidecarNetworkName, sidecarTokenAlias } from "../../src/sidecars/names.js";
import type { SidecarEntry } from "../../src/sidecars/schema.js";
import type { SidecarAction } from "./plan.js";

export interface RenderContext {
  /** Host dir holding <name>/<credential>. */
  secretsDir: string;
  /** Host dir holding <name> token files. */
  tokenDir: string;
  /** Host dir holding the entry files (<entryDir>/<name>.json). */
  entryDir: string;
  mode: "vm" | "local";
  memoryMb: number;
  /** `uid:gid` a built-in proxy runs as, so it can read token and credential files owned by that user. */
  runAs?: string;
}

/** A docker CLI invocation without the leading "docker". */
export interface RenderedStep {
  argv: string[];
}

const FORBIDDEN_FLAGS = new Set(["--privileged", "--cap-add"]);

export function entryFileContent(name: string, entry: SidecarEntry): string {
  return JSON.stringify({ name, entry });
}

export function assertPolicy(argv: string[]): void {
  argv.forEach((arg, i) => {
    const flag = arg.split("=")[0];
    if (FORBIDDEN_FLAGS.has(flag)) throw new Error(`sidecar run must not use ${flag}`);
    if (arg.includes("docker.sock"))
      throw new Error("sidecar run must not mount the Docker socket");
    if ((arg === "--network" || arg === "--net") && argv[i + 1] === "host") {
      throw new Error("sidecar run must not use the host network");
    }
    if (arg === "--network=host" || arg === "--net=host") {
      throw new Error("sidecar run must not use the host network");
    }
    if ((arg === "-v" || arg === "--volume") && !(argv[i + 1] ?? "").endsWith(":ro")) {
      throw new Error("sidecar run mounts must be read-only");
    }
  });
}

export function renderAction(
  action: SidecarAction,
  ctx: RenderContext,
  tokenOf: (name: string) => string,
): RenderedStep[] {
  switch (action.kind) {
    case "createToken":
      return [];
    case "createNetwork":
      return [{ argv: ["network", "create", action.network] }];
    case "removeContainer":
      return [{ argv: ["rm", "-f", action.container] }];
    case "removeNetwork":
      return [{ argv: ["network", "rm", action.network] }];
    case "recreate": {
      const { name, container, entry, image, hash } = action;
      const memory = `${ctx.memoryMb}m`;
      const run = [
        "run",
        "-d",
        "--name",
        container,
        "--restart",
        "unless-stopped",
        "--network",
        sidecarNetworkName(name),
        "--network-alias",
        sidecarTokenAlias(name, tokenOf(name)),
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "--read-only",
        "--tmpfs",
        "/tmp",
        "--memory",
        memory,
        "--memory-swap",
        memory,
        "--label",
        `clack.sidecar-hash=${hash}`,
        "-v",
        `${ctx.entryDir}/${name}.json:/run/clack/entry.json:ro`,
        "-v",
        `${ctx.tokenDir}/${name}:/run/clack/token:ro`,
        ...(entry.credential === undefined
          ? []
          : ["-v", `${ctx.secretsDir}/${name}:/run/clack/secrets:ro`]),
        ...(ctx.runAs !== undefined && (entry.kind !== "custom" || entry.credential !== undefined)
          ? ["--user", ctx.runAs]
          : []),
        ...(ctx.mode === "local"
          ? ["-p", `127.0.0.1:${entry.port}:${entry.port}`, "-e", "CLACK_SIDECAR_ALLOW_LOOPBACK=1"]
          : []),
        image,
      ];
      assertPolicy(run);
      return [{ argv: ["rm", "-f", container] }, { argv: run }];
    }
  }
}

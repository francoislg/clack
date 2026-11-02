import { beforeEach, describe, expect, it } from "vitest";

import { sidecarEntryZod, type SidecarEntry } from "../../src/sidecars/schema.js";
import type { SidecarAction } from "./plan.js";
import { assertPolicy, entryFileContent, type RenderContext, renderAction } from "./render.js";

const TOKEN = "c".repeat(32);
const tokenOf = (): string => TOKEN;

let entry: SidecarEntry;
let action: Extract<SidecarAction, { kind: "recreate" }>;

function context(mode: RenderContext["mode"]): RenderContext {
  return { secretsDir: "/s", tokenDir: "/t", entryDir: "/e", mode, memoryMb: 64 };
}

const policyArgs = [
  "--restart",
  "unless-stopped",
  "--cap-drop",
  "ALL",
  "--security-opt",
  "no-new-privileges",
  "--read-only",
];

beforeEach(() => {
  entry = sidecarEntryZod.parse({
    kind: "googleIap",
    port: 8101,
    upstream: "https://metabase.example.com",
    allow: ["GET *"],
    credential: "sa.json",
  });
  action = {
    kind: "recreate",
    name: "metabase",
    container: "clack-sc-metabase",
    image: "proxy:1",
    hash: "h",
    entry,
    reason: "missing",
  };
});

const baseRun = [
  "run",
  "-d",
  "--name",
  "clack-sc-metabase",
  "--restart",
  "unless-stopped",
  "--network",
  "clack-sc-metabase",
  "--network-alias",
  `sc-metabase-${TOKEN}`,
  "--cap-drop",
  "ALL",
  "--security-opt",
  "no-new-privileges",
  "--read-only",
  "--tmpfs",
  "/tmp",
  "--memory",
  "64m",
  "--memory-swap",
  "64m",
  "--label",
  "clack.sidecar-hash=h",
  "-v",
  "/e/metabase.json:/run/clack/entry.json:ro",
  "-v",
  "/t/metabase:/run/clack/token:ro",
  "-v",
  "/s/metabase:/run/clack/secrets:ro",
];

describe("renderAction", () => {
  it("renders recreate in vm mode", () => {
    const steps = renderAction(action, context("vm"), tokenOf);
    expect(steps).toEqual([
      { argv: ["rm", "-f", "clack-sc-metabase"] },
      { argv: [...baseRun, "proxy:1"] },
    ]);
    expect(steps[1].argv).not.toContain("-p");
    expect(steps[1].argv).not.toContain("CLACK_SIDECAR_ALLOW_LOOPBACK=1");
  });

  it("renders recreate in local mode with a loopback port", () => {
    const steps = renderAction(action, context("local"), tokenOf);
    expect(steps[1].argv).toEqual([
      ...baseRun,
      "-p",
      "127.0.0.1:8101:8101",
      "-e",
      "CLACK_SIDECAR_ALLOW_LOOPBACK=1",
      "proxy:1",
    ]);
  });

  it("runs a built-in proxy as runAs, but leaves a credential-less custom image's user alone", () => {
    const ctx = { ...context("vm"), runAs: "1001:1001" };
    const [, proxyRun] = renderAction(action, ctx, tokenOf);
    expect(proxyRun.argv.slice(-3)).toEqual(["--user", "1001:1001", "proxy:1"]);

    const tool = sidecarEntryZod.parse({ kind: "custom", port: 8200, image: "tool:2" });
    const [, customRun] = renderAction(
      { ...action, name: "tool", container: "clack-sc-tool", entry: tool },
      ctx,
      tokenOf,
    );
    expect(customRun.argv).not.toContain("--user");
  });

  it("runs a custom image with a credential as runAs", () => {
    const ctx = { ...context("vm"), runAs: "1001:1001" };
    const tool = sidecarEntryZod.parse({
      kind: "custom",
      port: 8200,
      image: "tool:2",
      credential: "c.json",
    });
    const [, customRun] = renderAction(
      { ...action, name: "tool", container: "clack-sc-tool", image: "tool:2", entry: tool },
      ctx,
      tokenOf,
    );
    expect(customRun.argv.slice(-3)).toEqual(["--user", "1001:1001", "tool:2"]);
  });

  it("omits the secrets mount for an entry without a credential", () => {
    const tool = sidecarEntryZod.parse({ kind: "custom", port: 8200, image: "tool:2" });
    const steps = renderAction(
      { ...action, name: "tool", container: "clack-sc-tool", entry: tool },
      context("vm"),
      tokenOf,
    );
    expect(steps[1].argv.some((a) => a.includes("/run/clack/secrets"))).toBe(false);
  });

  it.each(["vm", "local"] as const)("keeps every policy flag and read-only mount (%s)", (mode) => {
    const [, run] = renderAction(action, context(mode), tokenOf);
    for (const arg of policyArgs) expect(run.argv).toContain(arg);
    const valuesOf = (flag: string): string[] =>
      run.argv.flatMap((arg, i) => (arg === flag ? [run.argv[i + 1]] : []));
    const mounts = valuesOf("-v");
    expect(mounts.length).toBeGreaterThan(0);
    expect(mounts.every((m) => m.endsWith(":ro"))).toBe(true);
    expect(valuesOf("--network")).not.toContain("host");
    expect(run.argv.join(" ")).not.toMatch(/docker\.sock|--privileged|--cap-add|--network=host/);
  });

  it("renders the token only inside the network alias", () => {
    const steps = renderAction(action, context("local"), tokenOf);
    const withToken = steps.flatMap((s) => s.argv).filter((a) => a.includes(TOKEN));
    expect(withToken).toEqual([`sc-metabase-${TOKEN}`]);
    expect(renderAction({ kind: "createToken", name: "metabase" }, context("vm"), tokenOf)).toEqual(
      [],
    );
  });

  it("renders network and removal actions", () => {
    const ctx = context("vm");
    expect(
      renderAction({ kind: "createNetwork", name: "a", network: "clack-sc-a" }, ctx, tokenOf),
    ).toEqual([{ argv: ["network", "create", "clack-sc-a"] }]);
    expect(
      renderAction({ kind: "removeContainer", container: "clack-sc-a" }, ctx, tokenOf),
    ).toEqual([{ argv: ["rm", "-f", "clack-sc-a"] }]);
    expect(renderAction({ kind: "removeNetwork", network: "clack-sc-a" }, ctx, tokenOf)).toEqual([
      { argv: ["network", "rm", "clack-sc-a"] },
    ]);
  });
});

describe("assertPolicy", () => {
  it.each([
    ["--privileged", ["run", "--privileged", "img"], "sidecar run must not use --privileged"],
    ["--privileged=true", ["run", "--privileged=true", "img"], "must not use --privileged"],
    ["--cap-add", ["run", "--cap-add", "NET_ADMIN", "img"], "sidecar run must not use --cap-add"],
    [
      "a docker.sock mount",
      ["run", "-v", "/var/run/docker.sock:/var/run/docker.sock:ro", "img"],
      "sidecar run must not mount the Docker socket",
    ],
    [
      "--network host",
      ["run", "--network", "host", "img"],
      "sidecar run must not use the host network",
    ],
    ["--net host", ["run", "--net", "host", "img"], "sidecar run must not use the host network"],
    [
      "--network=host",
      ["run", "--network=host", "img"],
      "sidecar run must not use the host network",
    ],
    ["--net=host", ["run", "--net=host", "img"], "sidecar run must not use the host network"],
    [
      "a -v mount without :ro",
      ["run", "-v", "/a:/b", "img"],
      "sidecar run mounts must be read-only",
    ],
    [
      "a --volume mount without :ro",
      ["run", "--volume", "/a:/b:rw", "img"],
      "sidecar run mounts must be read-only",
    ],
    ["a trailing -v", ["run", "-v"], "sidecar run mounts must be read-only"],
  ])("refuses %s", (_label, argv, message) => {
    expect(() => assertPolicy(argv)).toThrow(message);
  });

  it("accepts a policy-compliant run", () => {
    expect(() => assertPolicy(["run", "--network", "n", "-v", "/a:/b:ro", "img"])).not.toThrow();
  });
});

describe("entryFileContent", () => {
  it("serializes the name and entry", () => {
    expect(JSON.parse(entryFileContent("metabase", entry))).toEqual({ name: "metabase", entry });
  });
});

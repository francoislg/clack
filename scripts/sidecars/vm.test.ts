import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getSidecarsPath, loadSidecars } from "../../src/sidecars/config.js";
import type { SidecarsFile } from "../../src/sidecars/schema.js";
import type { SidecarAction } from "./plan.js";
import {
  applyScript,
  gatherCommand,
  parseGatherOutput,
  resolveVmImages,
  runVmSidecars,
  type ApplyScriptInput,
  type VmRunnerDeps,
} from "./vm.js";

vi.mock("../../src/sidecars/config.js", () => ({
  loadSidecars: vi.fn(),
  getSidecarsPath: vi.fn(),
}));

const TOKEN = "a".repeat(32);
const BASE = "registry.example.com/acme/clack-images";

const iapEntry: SidecarsFile[string] = {
  kind: "googleIap",
  port: 8100,
  upstream: "https://metabase.example.com",
  allow: ["GET *"],
  credential: "sa.json",
  authHeader: "authorization",
};

const vmEnv: NodeJS.ProcessEnv = {
  GCE_INSTANCE: "acme-vm",
  GCE_ZONE: "zone-a",
  GCE_DATA_MOUNT: "/mnt/clack",
  GCE_PROJECT: "acme-project",
  SIDECAR_IMAGE_BASE: BASE,
  BUILD_DIR: "/tmp/build",
  GCE_SIDECAR_SECRETS_HOST_DIR: "/mnt/clack/secure-sidecars",
  GCE_SECURE_HOST_DIR: "/mnt/clack/secure",
  CONTAINER_UID_GID: "1001:1001",
  SIDECAR_PROXY_MEM_MB: "64",
};

interface Harness {
  deps: VmRunnerDeps;
  ssh: ReturnType<typeof vi.fn<VmRunnerDeps["ssh"]>>;
  gcloud: ReturnType<typeof vi.fn<VmRunnerDeps["gcloud"]>>;
  log: ReturnType<typeof vi.fn<VmRunnerDeps["log"]>>;
  writeTempFile: ReturnType<typeof vi.fn<VmRunnerDeps["writeTempFile"]>>;
  removeTempFile: ReturnType<typeof vi.fn<VmRunnerDeps["removeTempFile"]>>;
}

function createHarness(overrides: Partial<VmRunnerDeps> = {}): Harness {
  const ssh = vi.fn<VmRunnerDeps["ssh"]>().mockResolvedValue("");
  const gcloud = vi.fn<VmRunnerDeps["gcloud"]>().mockResolvedValue({ stdout: "" });
  const log = vi.fn<VmRunnerDeps["log"]>();
  const writeTempFile = vi.fn<VmRunnerDeps["writeTempFile"]>().mockReturnValue("/tmp/cb.json");
  const removeTempFile = vi.fn<VmRunnerDeps["removeTempFile"]>();
  const deps: VmRunnerDeps = {
    ssh,
    gcloud,
    listFiles: vi.fn<VmRunnerDeps["listFiles"]>().mockImplementation((dir) => [`${dir}/main.ts`]),
    readFile: vi.fn<VmRunnerDeps["readFile"]>().mockReturnValue("content"),
    exists: vi.fn<VmRunnerDeps["exists"]>().mockReturnValue(true),
    writeTempFile,
    removeTempFile,
    randomHex: vi.fn<VmRunnerDeps["randomHex"]>().mockReturnValue(TOKEN),
    log,
    env: vmEnv,
    ...overrides,
  };
  return { deps, ssh, gcloud, log, writeTempFile, removeTempFile };
}

function gatherOutput(credential: string): string {
  return [
    "__PS__",
    "__NET__",
    "__CRED__",
    `metabase/sa.json ${credential}`,
    "__TOKENS__",
    "metabase ",
    "",
  ].join("\n");
}

describe("gatherCommand / parseGatherOutput", () => {
  it("prints every section with quoted paths", () => {
    const command = gatherCommand({
      secretsDir: "/s dir",
      secureDir: "/secure",
      credentials: ["metabase/sa.json"],
      names: ["metabase"],
    });
    for (const marker of ["__PS__", "__NET__", "__CRED__", "__TOKENS__"]) {
      expect(command).toContain(`echo ${marker}`);
    }
    expect(command).toContain("sudo sha256sum '/s dir/metabase/sa.json'");
    expect(command).toContain("sudo cat '/secure/sidecar-tokens/metabase'");
  });

  it("parses a sample output", () => {
    const output = [
      "__PS__",
      JSON.stringify({ Names: "clack-sc-web", State: "running", Labels: "clack.sidecar-hash=h1" }),
      "__NET__",
      "clack-sc-web",
      "__CRED__",
      "web/key.txt abc123",
      "metabase/sa.json ",
      "__TOKENS__",
      `web ${TOKEN}`,
      "metabase ",
      "",
    ].join("\n");
    expect(parseGatherOutput(output)).toEqual({
      containers: [{ name: "clack-sc-web", running: true, hashLabel: "h1" }],
      networks: ["clack-sc-web"],
      credentialHashes: { "web/key.txt": "abc123", "metabase/sa.json": undefined },
      tokens: { web: TOKEN, metabase: undefined },
    });
  });
});

describe("resolveVmImages", () => {
  it("resolves built-in, custom image and custom build sidecars", () => {
    const sidecars: SidecarsFile = {
      metabase: iapEntry,
      web: { kind: "custom", port: 9000, image: "nginx:1.27" },
      tool: { kind: "custom", port: 9100, build: "tool" },
    };
    const result = resolveVmImages(
      sidecars,
      BASE,
      "f".repeat(64),
      { tool: "1".repeat(64) },
      "/tmp/build",
    );
    expect(result.images).toEqual({
      metabase: `${BASE}/clack:sidecar-proxy-${"f".repeat(16)}`,
      web: "nginx:1.27",
      tool: `${BASE}/clack-sc-tool:${"1".repeat(16)}`,
    });
    expect(result.builds).toEqual([
      {
        ref: `${BASE}/clack:sidecar-proxy-${"f".repeat(16)}`,
        context: "/tmp/build",
        target: "sidecar-proxy",
      },
      { ref: `${BASE}/clack-sc-tool:${"1".repeat(16)}`, context: "data/sidecars/tool" },
    ]);
  });
});

describe("applyScript", () => {
  const image = `${BASE}/clack:sidecar-proxy-${"f".repeat(16)}`;
  const actions: SidecarAction[] = [
    { kind: "createToken", name: "metabase" },
    { kind: "createNetwork", name: "metabase", network: "clack-sc-metabase" },
    {
      kind: "recreate",
      name: "metabase",
      container: "clack-sc-metabase",
      image,
      hash: "h1",
      entry: iapEntry,
      reason: "missing",
    },
  ];
  const input: ApplyScriptInput = {
    imageRefs: [image, "nginx:1.27"],
    secretsDir: "/sc",
    secureDir: "/secure",
    runAs: "1001:1001",
    memoryMb: 64,
    actions,
    tokens: { metabase: TOKEN, web: "b".repeat(32) },
    newTokens: ["metabase"],
    names: ["metabase", "web"],
    unchanged: ["web"],
  };

  it("renders the full apply", () => {
    const script = applyScript(input);
    const lines = script.split("\n");
    expect(lines[0]).toBe("set -euo pipefail");
    expect(script).toContain(
      `docker image inspect '${image}' >/dev/null 2>&1 || docker pull '${image}'`,
    );
    expect(script).toContain(
      "docker image inspect 'nginx:1.27' >/dev/null 2>&1 || docker pull 'nginx:1.27'",
    );
    expect(script).toContain(
      "sudo install -d -m 0700 -o '1001' -g '1001' '/secure/sidecar-tokens'",
    );
    expect(script).toContain("sudo install -d -m 0755 '/sc/.entries'");
    expect(lines.filter((line) => line.includes("sudo docker"))).toEqual([]);

    const tokenLines = lines.filter((line) => line.includes(TOKEN));
    expect(tokenLines).toHaveLength(2);
    expect(tokenLines[0]).toBe(
      `(umask 077; printf '%s\\n' '${TOKEN}' | sudo tee '/secure/sidecar-tokens/metabase' >/dev/null)`,
    );
    expect(script).toContain("sudo chmod 0600 '/secure/sidecar-tokens/metabase'");
    expect(tokenLines[1]).toContain(`'--network-alias' 'sc-metabase-${TOKEN}'`);

    const runLine = lines.find((line) => line.startsWith("docker 'run'"));
    expect(runLine).toContain("'--user' '1001:1001'");
    expect(runLine).toContain("'--memory' '64m'");

    const entry = Buffer.from(JSON.stringify({ name: "metabase", entry: iapEntry })).toString(
      "base64",
    );
    expect(script).toContain(
      `base64 -d <<'EOF' | sudo tee '/sc/.entries/metabase.json' >/dev/null\n${entry}\nEOF`,
    );
    expect(script).toContain("sudo chown -R '1001:1001' '/sc/metabase'");
    expect(script).toContain("sudo chmod 0700 '/sc/metabase'");
    expect(script).toContain("exit 3");
    expect(script).toContain("echo '✓ 2 sidecar(s) running'");
    expect(script).toContain("echo 'sidecar unchanged — left running: web'");
    expect(script).toContain("echo 'sidecar (re)created: metabase'");
    expect(script).not.toContain("docker.sock");
    expect(script).not.toContain("--privileged");
  });
});

describe("applyScript custom entries", () => {
  function customInput(entry: SidecarsFile[string]): ApplyScriptInput {
    return {
      imageRefs: ["acme/thing:1.0"],
      secretsDir: "/sc",
      secureDir: "/secure",
      runAs: "1001:1001",
      memoryMb: 64,
      actions: [
        {
          kind: "recreate",
          name: "thing",
          container: "clack-sc-thing",
          image: "acme/thing:1.0",
          hash: "h1",
          entry,
          reason: "missing",
        },
      ],
      tokens: { thing: TOKEN },
      newTokens: [],
      names: ["thing"],
      unchanged: [],
    };
  }

  it("chowns the credential dir of a custom entry with a credential", () => {
    const script = applyScript(
      customInput({ kind: "custom", port: 9000, image: "acme/thing:1.0", credential: "key" }),
    );
    expect(script).toContain("chown -R '1001:1001' '/sc/thing'");
    expect(script).toContain("chmod 0700 '/sc/thing'");
  });

  it("emits no chown for a custom entry without a credential", () => {
    const script = applyScript(
      customInput({ kind: "custom", port: 9000, image: "acme/thing:1.0" }),
    );
    expect(script.split("\n").filter((line) => line.startsWith("chown"))).toEqual([]);
  });
});

describe("runVmSidecars", () => {
  beforeEach(() => {
    vi.mocked(getSidecarsPath).mockReturnValue("/data/sidecars.json");
  });

  it("prints sorted network names", async () => {
    vi.mocked(loadSidecars).mockReturnValue({
      web: { kind: "custom", port: 9000, image: "nginx:1.27" },
      metabase: iapEntry,
    });
    const h = createHarness();
    expect(await runVmSidecars("networks", h.deps)).toBe(0);
    expect(h.log.mock.calls).toEqual([["clack-sc-metabase"], ["clack-sc-web"]]);
  });

  it("check returns 0 when the hashes match", async () => {
    const h = createHarness();
    h.ssh.mockResolvedValue(`${createHash("sha256").update("content").digest("hex")}\n`);
    expect(await runVmSidecars("check", h.deps)).toBe(0);
    expect(h.ssh).toHaveBeenCalledWith(
      "sudo sha256sum '/mnt/clack/data/sidecars.json' 2>/dev/null | cut -d' ' -f1 || true",
    );
  });

  it("check returns 2 when the copies differ", async () => {
    const h = createHarness();
    h.ssh.mockResolvedValue("deadbeef\n");
    expect(await runVmSidecars("check", h.deps)).toBe(2);
    expect(h.log).toHaveBeenCalledWith(
      "data/sidecars.json differs from the VM copy; run scripts/gce-push.sh (local change) or scripts/gce-pull.sh (VM change) first",
    );
  });

  it("check returns 0 when both are absent", async () => {
    const h = createHarness({ exists: vi.fn<VmRunnerDeps["exists"]>().mockReturnValue(false) });
    expect(await runVmSidecars("check", h.deps)).toBe(0);
  });

  it("apply builds a missing proxy image and sends the script", async () => {
    vi.mocked(loadSidecars).mockReturnValue({ metabase: iapEntry });
    const h = createHarness();
    h.gcloud.mockImplementation(async (argv) => {
      if (argv[0] === "artifacts") throw new Error("not found");
      return { stdout: "" };
    });
    h.ssh
      .mockResolvedValueOnce(gatherOutput("credhash"))
      .mockResolvedValueOnce("✓ 1 sidecar(s) running\n");

    expect(await runVmSidecars("apply", h.deps)).toBe(0);

    const submit = h.gcloud.mock.calls.find(([argv]) => argv[0] === "builds")?.[0];
    expect(submit).toEqual([
      "builds",
      "submit",
      "/tmp/build",
      "--config=/tmp/cb.json",
      "--project=acme-project",
      "--quiet",
    ]);
    expect(h.removeTempFile).toHaveBeenCalledWith("/tmp/cb.json");
    const config: unknown = JSON.parse(h.writeTempFile.mock.calls[0][0]);
    const ref = h.gcloud.mock.calls[0][0][4];
    expect(ref).toMatch(new RegExp(`^${BASE}/clack:sidecar-proxy-[0-9a-f]{16}$`));
    expect(config).toEqual({
      steps: [
        {
          name: "gcr.io/cloud-builders/docker",
          args: ["build", "--target", "sidecar-proxy", "-t", ref, "."],
        },
      ],
      images: [ref],
    });
    expect(h.log).toHaveBeenCalledWith(`building ${ref}`);
    expect(h.ssh).toHaveBeenLastCalledWith("bash -s", expect.stringContaining(TOKEN));
    expect(h.log).toHaveBeenCalledWith("✓ 1 sidecar(s) running");
    expect(h.log.mock.calls.flat().join("\n")).not.toContain(TOKEN);
  });

  it("apply skips the build when the image is in the registry", async () => {
    vi.mocked(loadSidecars).mockReturnValue({ metabase: iapEntry });
    const h = createHarness();
    h.ssh.mockResolvedValueOnce(gatherOutput("credhash")).mockResolvedValueOnce("");

    expect(await runVmSidecars("apply", h.deps)).toBe(0);

    expect(h.gcloud).toHaveBeenCalledTimes(1);
    expect(h.gcloud.mock.calls[0][0].slice(0, 4)).toEqual([
      "artifacts",
      "docker",
      "images",
      "describe",
    ]);
    expect(h.writeTempFile).not.toHaveBeenCalled();
  });

  it("apply returns 1 on missing credentials without running the script", async () => {
    vi.mocked(loadSidecars).mockReturnValue({ metabase: iapEntry });
    const h = createHarness();
    h.ssh.mockResolvedValueOnce(gatherOutput(""));

    expect(await runVmSidecars("apply", h.deps)).toBe(1);

    expect(h.ssh).toHaveBeenCalledTimes(1);
    expect(h.log).toHaveBeenCalledWith(
      "Missing credential files under /mnt/clack/secure-sidecars: metabase/sa.json",
    );
  });

  it("apply with no sidecars needs no secrets dir and still runs the script", async () => {
    vi.mocked(loadSidecars).mockReturnValue({});
    const { GCE_SIDECAR_SECRETS_HOST_DIR: _unset, ...env } = vmEnv;
    const h = createHarness({ env });
    h.ssh.mockResolvedValueOnce(gatherOutput("")).mockResolvedValueOnce("");

    expect(await runVmSidecars("apply", h.deps)).toBe(0);

    expect(h.gcloud).not.toHaveBeenCalled();
    expect(h.ssh).toHaveBeenLastCalledWith("bash -s", expect.stringContaining("set -euo"));
  });

  it("apply returns 1 when the apply ssh rejects", async () => {
    vi.mocked(loadSidecars).mockReturnValue({ metabase: iapEntry });
    const h = createHarness();
    h.ssh
      .mockResolvedValueOnce(gatherOutput("credhash"))
      .mockRejectedValueOnce(new Error("ssh exited with code 3"));

    expect(await runVmSidecars("apply", h.deps)).toBe(1);

    expect(h.log).toHaveBeenCalledWith("ssh exited with code 3");
  });

  it.each(["0", "abc"])("apply returns 1 when SIDECAR_PROXY_MEM_MB is %s", async (value) => {
    vi.mocked(loadSidecars).mockReturnValue({ metabase: iapEntry });
    const h = createHarness({ env: { ...vmEnv, SIDECAR_PROXY_MEM_MB: value } });

    expect(await runVmSidecars("apply", h.deps)).toBe(1);

    expect(h.log).toHaveBeenCalledWith("SIDECAR_PROXY_MEM_MB must be a positive integer");
    expect(h.ssh).not.toHaveBeenCalled();
  });

  it("apply returns 1 when GCE_PROJECT is missing", async () => {
    vi.mocked(loadSidecars).mockReturnValue({ metabase: iapEntry });
    const { GCE_PROJECT: _unset, ...env } = vmEnv;
    const h = createHarness({ env });

    expect(await runVmSidecars("apply", h.deps)).toBe(1);

    expect(h.log).toHaveBeenCalledWith(expect.stringContaining("GCE_PROJECT"));
    expect(h.ssh).not.toHaveBeenCalled();
  });

  it("returns 64 for an unknown subcommand", async () => {
    const h = createHarness();
    expect(await runVmSidecars("nope", h.deps)).toBe(64);
    expect(h.log).toHaveBeenCalledWith(expect.stringContaining("usage"));
  });
});

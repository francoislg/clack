import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

const provision = read("./lib/gce-provision.sh");
const deploy = read("./gce-deploy.sh");
const common = read("./gce-common.sh");

const between = (text: string, start: string, end: string): string => {
  const from = text.indexOf(start);
  if (from === -1) throw new Error(`${start} not found`);
  const to = text.indexOf(end, from + start.length);
  if (to === -1) throw new Error(`${end} not found after ${start}`);
  return text.slice(from, to);
};

const KEY_MOVE_RUN = /echo '\$SECRETS_KEY_MOVE_B64' \| base64 -d \| sudo bash -s -- (check|apply) /;

describe("deploy hardening", () => {
  it.each([
    ["gce-deploy.sh", deploy],
    ["lib/gce-provision.sh", provision],
  ])("%s opens no directory to every user", (_name, text) => {
    expect(text).not.toContain("chmod a+rwx");
    expect(text).not.toContain("chmod 777");
  });

  it("runs the clack container hardened, with the secrets key file", () => {
    const phase2 = between(deploy, "# Phase 2: Swap container", "# Phase 2.5");
    const sshBlock = between(phase2, 'gce_ssh --command="', '\n"\n');
    const run = between(sshBlock, "sudo docker run -d", "$IMAGE_NAME");
    expect(run).toContain("--cap-drop=ALL");
    expect(run).toContain("--security-opt no-new-privileges");
    expect(run).toContain("--pids-limit 4096");
    expect(run).toContain("--ulimit core=0");
    expect(run).toContain("\\$KEY_FILE_ARG");
    expect(sshBlock).toContain("CLACK_SECRETS_KEY_FILE=");
  });

  it("checks the secrets key move in Phase 1 and applies it in Phase 2", () => {
    const phase1 = between(deploy, "# Phase 1: Pre-pull", "# Phase 1.5");
    const phase2 = between(deploy, "# Phase 2: Swap container", "# Phase 2.5");
    expect(KEY_MOVE_RUN.exec(phase1)?.[1]).toBe("check");
    expect(KEY_MOVE_RUN.exec(phase2)?.[1]).toBe("apply");
  });

  it("gives the recordings dir setgid group access only", () => {
    expect(deploy).toContain("sudo chmod 2770 '$REMOTE_DATA_DIR/tester/recordings'");
  });

  it.each([
    ["gce-deploy.sh", deploy],
    ["gce-common.sh", common],
  ])("%s does not reference the docker-socket-proxy", (_name, text) => {
    expect(text).not.toContain("tecnativa");
    expect(text).not.toContain("docker-socket-proxy");
  });

  it("runs the service launcher from the app image on the control network", () => {
    const phase25 = between(deploy, "# Phase 2.5", "# Phase 3");
    const run = between(
      phase25,
      "--name $LAUNCHER_CONTAINER_NAME",
      "echo 'Service launcher (re)created'",
    );
    expect(run).toContain("$IMAGE_NAME node dist/serviceLauncher/main.js");
    expect(run).toContain("--network clack-ctl");
    expect(run).toContain("--cap-drop=ALL");
    expect(run).toContain("--label clack.launcher-config=$LAUNCHER_CFG_HASH");
  });

  it("keeps the Playwright sidecar on the clack network only", () => {
    const phase25 = between(deploy, "# Phase 2.5", "# Phase 3");
    const run = between(
      phase25,
      "--name clack-playwright",
      "echo 'Playwright sidecar (re)created'",
    );
    expect(run).toContain("--network clack ");
    expect(run).not.toContain("clack-ctl");
    expect(run).not.toContain("clack-svc");
  });

  it("removes the service launcher when the tester is disabled", () => {
    const phase25 = between(deploy, "# Phase 2.5", "# Phase 3");
    const disabled = between(phase25, "\nelse\n", "\nfi\n");
    expect(disabled).toContain("$LAUNCHER_CONTAINER_NAME");
    expect(common).toContain('LAUNCHER_CONTAINER_NAME="clack-svc-launcher"');
    expect(disabled).toMatch(/docker network rm[^\n]*clack-ctl/);
    expect(disabled).toMatch(/docker network rm[^\n]*clack-svc/);
  });

  it("keeps only image refs in the tester image allowlist", () => {
    const fn = between(common, "read_tester_image_allowlist() {", "\" || echo ''\n}\n");
    const snippet = between(fn, 'node --input-type=module -e "', "\nconsole.log(");
    expect(snippet).toContain("/^[A-Za-z0-9][A-Za-z0-9._\\/:@-]*$/");
  });
});

import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

// A Windows checkout with core.autocrlf holds the scripts with CRLF line endings.
const read = (path: string): string =>
  readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r\n", "\n");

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

  it("never lets the VM launcher publish on loopback", () => {
    expect(deploy).not.toContain("LAUNCHER_ALLOW_LOOPBACK_PUBLISH");
  });

  it("runs the clack container hardened, with the secrets key file", () => {
    const phase2 = between(deploy, "# Phase 2: Swap container", "# Phase 2.5");
    const sshBlock = between(phase2, 'gce_ssh --command="', '\n"\n');
    const run = between(sshBlock, "sudo docker create", "$IMAGE_NAME");
    expect(run).toContain("--cap-drop=ALL");
    expect(run).toContain("--security-opt no-new-privileges");
    expect(run).toContain("--pids-limit 4096");
    expect(run).toContain("--ulimit core=0");
    expect(run).toContain("\\$KEY_FILE_ARG");
    expect(run).toContain("-e CLACK_SIDECAR_NETWORK=container");
    expect(sshBlock).toContain("CLACK_SECRETS_KEY_FILE=");
  });

  it("connects the sidecar networks before starting the clack container", () => {
    const phase2 = between(deploy, "# Phase 2: Swap container", "# Phase 2.5");
    const sshBlock = between(phase2, 'gce_ssh --command="', '\n"\n');
    const afterImage = sshBlock.slice(sshBlock.indexOf("$IMAGE_NAME\n"));
    const connect = afterImage.indexOf("$SIDECAR_CONNECT_CMDS");
    expect(connect).toBeGreaterThan(-1);
    expect(afterImage.indexOf("docker start clack")).toBeGreaterThan(connect);
    expect(sshBlock).not.toContain("docker run -d");
  });

  it("starts the clack container even when a sidecar network connect fails", () => {
    expect(deploy).toContain(
      `SIDECAR_CONNECT_CMDS+="docker network connect '$net' clack || CONNECT_FAILED=`,
    );
    const phase2 = between(deploy, "# Phase 2: Swap container", "# Phase 2.5");
    const afterStart = phase2.slice(phase2.indexOf("docker start clack"));
    expect(afterStart.indexOf('if [ -n \\"\\$CONNECT_FAILED\\" ]')).toBeGreaterThan(0);
  });

  it("applies the sidecars between the idle wait and the swap", () => {
    const phase15 = deploy.indexOf("# Phase 1.5");
    const phase16 = deploy.indexOf("# Phase 1.6");
    const phase2 = deploy.indexOf("# Phase 2: Swap container");
    expect(phase15).toBeGreaterThan(-1);
    expect(phase16).toBeGreaterThan(phase15);
    expect(phase2).toBeGreaterThan(phase16);
    const apply = between(deploy, "# Phase 1.6", "# Phase 2: Swap container");
    const failure = between(apply, "if ! sidecar_vm apply; then", "\nfi\n");
    expect(failure).toContain("exit 1");
  });

  it("checks the VM's sidecars before the first build", () => {
    const check = deploy.indexOf("sidecar_vm check");
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(deploy.indexOf("gcloud builds submit"));
    expect(between(deploy, "if ! sidecar_vm check; then", "\nfi\n")).toContain("exit 1");
  });

  it("reserves memory for each listed sidecar", () => {
    expect(deploy).toContain(
      "SIDECAR_RESERVE_MB=$((SIDECAR_RESERVE_MB + SIDECAR_COUNT * SIDECAR_PROXY_MEM_MB))",
    );
  });

  it("checks the sidecar secrets directory against the data and credentials dirs", () => {
    const fn = between(common, "require_sidecar_settings() {", "\n}\n");
    expect(fn).toContain("GCE_SIDECAR_SECRETS_HOST_DIR");
    expect(fn).toContain('case "$SIDECAR_SECRETS_HOST_DIR" in\n        /*) ;;');
    expect(fn).toContain('path_within "$SIDECAR_SECRETS_HOST_DIR" "$REMOTE_DATA_DIR"');
    expect(fn).toContain('path_within "$REMOTE_DATA_DIR" "$SIDECAR_SECRETS_HOST_DIR"');
    expect(fn).toContain('path_within "$SIDECAR_SECRETS_HOST_DIR" "$SECURE_HOST_DIR"');
    expect(fn).toContain('path_within "$SECURE_HOST_DIR" "$SIDECAR_SECRETS_HOST_DIR"');
    expect(deploy).toContain('require_sidecar_settings "$SIDECAR_COUNT"');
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

  it("creates the VM as its dedicated service account with repository-scoped read", () => {
    const create = between(
      provision,
      'gcloud compute instances create "$INSTANCE_NAME"',
      "--quiet",
    );
    expect(create).toContain('--service-account="$SERVICE_ACCOUNT_EMAIL"');
    expect(create).toContain("--scopes=cloud-platform");
    expect(provision).not.toContain("compute@developer.gserviceaccount.com");
    const binding = between(
      provision,
      'gcloud artifacts repositories add-iam-policy-binding "$AR_REPO"',
      "--quiet",
    );
    expect(binding).toContain('--member="serviceAccount:$SERVICE_ACCOUNT_EMAIL"');
    expect(binding).toContain("--role=roles/artifactregistry.reader");
  });

  it("refuses a VM on the default compute service account before Phase 1", () => {
    const beforePhase1 = deploy.slice(0, deploy.indexOf("# Phase 1: Pre-pull"));
    const gate = between(beforePhase1, "serviceAccounts[0].email", "esac");
    expect(gate).toContain("*-compute@developer.gserviceaccount.com)");
    expect(gate).toContain("print_service_account_move_steps");
    expect(gate).toContain("exit 1");
    expect(beforePhase1.indexOf("serviceAccounts[0].email")).toBeLessThan(
      beforePhase1.indexOf("BUILD_DIR=$(mktemp -d)"),
    );
  });

  it("prints the move commands only when GCE_SERVICE_ACCOUNT is set", () => {
    const gate = between(deploy, "serviceAccounts[0].email", "esac");
    const unset = between(gate, 'if [ -z "$SERVICE_ACCOUNT_EMAIL" ]; then', "else");
    expect(unset).not.toContain("print_service_account_move_steps");
    expect(between(gate, "else", "fi")).toContain("print_service_account_move_steps");
  });

  it("warns without refusing when the VM runs as another account", () => {
    const after = between(deploy, "esac", "# Phase 1: Pre-pull");
    const warning = between(after, '[ "$VM_SERVICE_ACCOUNT" != "$SERVICE_ACCOUNT_EMAIL" ]', "else");
    expect(warning).toContain("⚠");
    expect(warning).not.toContain("exit 1");
  });

  it("requires GCE_SERVICE_ACCOUNT before provisioning any infrastructure", () => {
    const guard = between(provision, "provision_infra() {", "gcloud compute networks");
    expect(guard).toContain('if [ -z "$SERVICE_ACCOUNT_EMAIL" ]');
    expect(guard).toContain("exit 1");
  });

  it("lists GCE_SERVICE_ACCOUNT in gce.env.example", () => {
    expect(read("../data/gce.env.example")).toMatch(/^GCE_SERVICE_ACCOUNT=/m);
  });

  it("keeps only image refs in the tester image allowlist", () => {
    const fn = between(common, "read_tester_image_allowlist() {", "\" || echo ''\n}\n");
    const snippet = between(fn, 'node --input-type=module -e "', "\nconsole.log(");
    expect(snippet).toContain("/^[A-Za-z0-9][A-Za-z0-9._\\/:@-]*$/");
  });
});

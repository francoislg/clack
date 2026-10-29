import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

const provision = read("./lib/gce-provision.sh");
const deploy = read("./gce-deploy.sh");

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
});

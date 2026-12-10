import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

const read = (path: string): string =>
  readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r\n", "\n");

const common = read("./gce-common.sh");
const provision = read("./lib/gce-provision.sh");
const deploy = read("./gce-deploy.sh");

const between = (text: string, start: string, end: string): string => {
  const from = text.indexOf(start);
  if (from === -1) throw new Error(`${start} not found`);
  const to = text.indexOf(end, from + start.length);
  if (to === -1) throw new Error(`${end} not found after ${start}`);
  return text.slice(from, to);
};

const INSERT_RULE = /iptables -I DOCKER-USER 1 (\$\{METADATA_BLOCK_RULE\}|\$METADATA_BLOCK_RULE)/;

describe("metadata server block", () => {
  it("defines METADATA_BLOCK_RULE in gce-common.sh", () => {
    const match = /^METADATA_BLOCK_RULE="([^"]+)"$/m.exec(common);
    const rule = match?.[1];
    expect(rule).toContain("169.254.169.254/32");
    expect(rule).toContain("REJECT");
    expect(rule).toContain("! --dport 53");
  });

  it("inserts the rule in the provisioned startup script", () => {
    const body = between(provision, "write_startup_script() {", "\n}\n");
    expect(body).toMatch(INSERT_RULE);
  });

  it("inserts the rule in the deploy's Phase 2 ssh block", () => {
    const phase2 = between(deploy, "# Phase 2: Swap container", "# Phase 2.5");
    const sshBlock = between(phase2, 'gce_ssh --command="', '\n"\n');
    expect(sshBlock).toMatch(INSERT_RULE);
  });

  it("probes the metadata server from the container after ready", () => {
    expect(deploy).toMatch(/docker exec clack node -e [^\n]*computeMetadata\/v1\//);
  });
});

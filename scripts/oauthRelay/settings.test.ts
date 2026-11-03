import { describe, expect, it } from "vitest";

import { parseRelaySettings } from "./settings.js";

const HASH = "a".repeat(64);

function validEnv(): NodeJS.ProcessEnv {
  return {
    PROJECT_ID: "example-project",
    AR_REGION: "region-one1",
    AR_REPO: "clack",
    GCE_RELAY_REGION: "region-one1",
    GCE_RELAY_SUBNET_RANGE: "192.0.2.0/26",
    GCE_RELAY_SECRET_SHA256: HASH,
    GCE_RELAY_SLACK_TEAM_ID: "T0123456789",
    GCE_RELAY_SLACK_APP_ID: "A0123456789",
  };
}

function problemsFor(env: NodeJS.ProcessEnv): string[] {
  const result = parseRelaySettings(env);
  if (result.ok) throw new Error("expected problems");
  return result.problems;
}

describe("parseRelaySettings", () => {
  it("parses a valid set and derives names and defaults", () => {
    const result = parseRelaySettings(validEnv());
    expect(result).toEqual({
      ok: true,
      settings: {
        projectId: "example-project",
        arRegion: "region-one1",
        arRepo: "clack",
        relayRegion: "region-one1",
        service: "clack-oauth-relay",
        serviceAccountName: "clack-oauth-relay",
        serviceAccountEmail: "clack-oauth-relay@example-project.iam.gserviceaccount.com",
        network: "clack-oauth-relay",
        subnet: "clack-oauth-relay-subnet",
        subnetRange: "192.0.2.0/26",
        secretSha256: HASH,
        slackTeamId: "T0123456789",
        slackAppId: "A0123456789",
        imageRepo: "region-one1-docker.pkg.dev/example-project/clack/clack-oauth-relay",
        logExclusionName: "clack-oauth-relay-requests",
      },
    });
  });

  it.each([
    "PROJECT_ID",
    "AR_REGION",
    "AR_REPO",
    "GCE_RELAY_REGION",
    "GCE_RELAY_SUBNET_RANGE",
    "GCE_RELAY_SECRET_SHA256",
    "GCE_RELAY_SLACK_TEAM_ID",
    "GCE_RELAY_SLACK_APP_ID",
  ])("names %s when it is missing", (name) => {
    const { [name]: _omit, ...env } = validEnv();
    const problems = problemsFor(env);
    expect(problems).toEqual([`${name} must be set`]);
  });

  it("treats an empty value as missing", () => {
    expect(problemsFor({ ...validEnv(), GCE_RELAY_REGION: "" })).toEqual([
      "GCE_RELAY_REGION must be set",
    ]);
  });

  it("rejects a bad hash without echoing its value", () => {
    const problems = problemsFor({ ...validEnv(), GCE_RELAY_SECRET_SHA256: "NOT-A-HASH" });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^GCE_RELAY_SECRET_SHA256 /);
    expect(problems[0]).not.toContain("NOT-A-HASH");
  });

  it("rejects bad Slack ids", () => {
    const problems = problemsFor({
      ...validEnv(),
      GCE_RELAY_SLACK_TEAM_ID: "A0123",
      GCE_RELAY_SLACK_APP_ID: "t0123",
    });
    expect(problems.map((problem) => problem.split(" ")[0])).toEqual([
      "GCE_RELAY_SLACK_TEAM_ID",
      "GCE_RELAY_SLACK_APP_ID",
    ]);
  });

  it("rejects a /27 range", () => {
    expect(problemsFor({ ...validEnv(), GCE_RELAY_SUBNET_RANGE: "192.0.2.0/27" })).toEqual([
      "GCE_RELAY_SUBNET_RANGE must be an IPv4 CIDR range between /16 and /26",
    ]);
  });

  it.each(["192.0.2.0/26", "198.18.0.0/20"])("accepts %s", (range) => {
    expect(parseRelaySettings({ ...validEnv(), GCE_RELAY_SUBNET_RANGE: range }).ok).toBe(true);
  });

  it("keeps a full service account email", () => {
    const result = parseRelaySettings({
      ...validEnv(),
      GCE_RELAY_SERVICE_ACCOUNT: "relay@other-project.iam.gserviceaccount.com",
    });
    expect(result.ok && result.settings.serviceAccountEmail).toBe(
      "relay@other-project.iam.gserviceaccount.com",
    );
    expect(result.ok && result.settings.serviceAccountName).toBe("relay");
  });

  it("expands a short service account name", () => {
    const result = parseRelaySettings({ ...validEnv(), GCE_RELAY_SERVICE_ACCOUNT: "relay-sa" });
    expect(result.ok && result.settings.serviceAccountEmail).toBe(
      "relay-sa@example-project.iam.gserviceaccount.com",
    );
  });
});

import { z } from "zod";

export interface RelaySettings {
  projectId: string;
  arRegion: string;
  arRepo: string;
  relayRegion: string;
  service: string;
  serviceAccountName: string;
  serviceAccountEmail: string;
  network: string;
  subnet: string;
  subnetRange: string;
  secretSha256: string;
  slackTeamId: string;
  slackAppId: string;
  imageRepo: string;
  logExclusionName: string;
}

export type ParseRelaySettingsResult =
  | { ok: true; settings: RelaySettings }
  | { ok: false; problems: string[] };

const SERVICE_ACCOUNT_SHORT = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const GCE_NAME = /^[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** An IPv4 CIDR whose prefix is between /16 and /26 (Direct VPC egress needs /26 or larger). */
function isRelaySubnetRange(value: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(value);
  if (match === null) return false;
  const octets = match.slice(1, 5).map(Number);
  if (octets.some((octet) => octet > 255)) return false;
  const prefix = Number(match[5]);
  return prefix >= 16 && prefix <= 26;
}

const nonEmpty = z.string().min(1, "must be set");

const relayEnvSchema = z.object({
  PROJECT_ID: nonEmpty,
  AR_REGION: nonEmpty,
  AR_REPO: nonEmpty,
  GCE_RELAY_REGION: z
    .string({ error: "must be set" })
    .regex(/^[a-z]+-[a-z]+[0-9]+$/, "must be a Cloud Run region name"),
  GCE_RELAY_SERVICE: z
    .string()
    .regex(/^[a-z]([a-z0-9-]{0,47}[a-z0-9])?$/, "must be a Cloud Run service name")
    .default("clack-oauth-relay"),
  GCE_RELAY_SERVICE_ACCOUNT: z
    .string()
    .refine(
      (value) => SERVICE_ACCOUNT_SHORT.test(value) || value.includes("@"),
      "must be a service account short name or a full email",
    )
    .default("clack-oauth-relay"),
  GCE_RELAY_NETWORK: z
    .string()
    .regex(GCE_NAME, "must be a VPC network name")
    .default("clack-oauth-relay"),
  GCE_RELAY_SUBNET_RANGE: z
    .string({ error: "must be set" })
    .refine(isRelaySubnetRange, "must be an IPv4 CIDR range between /16 and /26"),
  GCE_RELAY_SECRET_SHA256: z
    .string({ error: "must be set" })
    .regex(/^[0-9a-f]{64}$/, "must be 64 lowercase hex characters"),
  GCE_RELAY_SLACK_TEAM_ID: z
    .string({ error: "must be set" })
    .regex(/^T[A-Z0-9]+$/, "must be a Slack team id (T…)"),
  GCE_RELAY_SLACK_APP_ID: z
    .string({ error: "must be set" })
    .regex(/^A[A-Z0-9]+$/, "must be a Slack app id (A…)"),
});

/** Empty strings count as unset, so a blank `KEY=` line in data/gce.env falls back to the default. */
function definedValues(env: NodeJS.ProcessEnv): Record<string, string> {
  const values: Record<string, string> = {};
  for (const key of Object.keys(relayEnvSchema.shape)) {
    const value = env[key];
    if (value !== undefined && value !== "") values[key] = value;
  }
  return values;
}

export function parseRelaySettings(env: NodeJS.ProcessEnv): ParseRelaySettingsResult {
  const parsed = relayEnvSchema.safeParse(definedValues(env));
  if (!parsed.success) {
    return {
      ok: false,
      problems: parsed.error.issues.map((issue) => {
        const name = String(issue.path[0] ?? "environment");
        const message = issue.code === "invalid_type" ? "must be set" : issue.message;
        return `${name} ${message}`;
      }),
    };
  }
  const values = parsed.data;
  const account = values.GCE_RELAY_SERVICE_ACCOUNT;
  const serviceAccountEmail = account.includes("@")
    ? account
    : `${account}@${values.PROJECT_ID}.iam.gserviceaccount.com`;
  return {
    ok: true,
    settings: {
      projectId: values.PROJECT_ID,
      arRegion: values.AR_REGION,
      arRepo: values.AR_REPO,
      relayRegion: values.GCE_RELAY_REGION,
      service: values.GCE_RELAY_SERVICE,
      serviceAccountName: serviceAccountEmail.split("@")[0] ?? account,
      serviceAccountEmail,
      network: values.GCE_RELAY_NETWORK,
      subnet: `${values.GCE_RELAY_NETWORK}-subnet`,
      subnetRange: values.GCE_RELAY_SUBNET_RANGE,
      secretSha256: values.GCE_RELAY_SECRET_SHA256,
      slackTeamId: values.GCE_RELAY_SLACK_TEAM_ID,
      slackAppId: values.GCE_RELAY_SLACK_APP_ID,
      imageRepo: `${values.AR_REGION}-docker.pkg.dev/${values.PROJECT_ID}/${values.AR_REPO}/clack-oauth-relay`,
      logExclusionName: `${values.GCE_RELAY_SERVICE}-requests`,
    },
  };
}

import { z } from "zod";
import { hashZod } from "./callbackInput.js";

export const relayEnvZod = z.object({
  PORT: z.coerce.number().int().min(0).max(65535).default(8080),
  OAUTH_RELAY_SECRET_SHA256: hashZod,
  OAUTH_RELAY_SLACK_TEAM_ID: z.string().regex(/^T[A-Z0-9]+$/),
  OAUTH_RELAY_SLACK_APP_ID: z.string().regex(/^A[A-Z0-9]+$/),
});

export type RelayEnv = z.infer<typeof relayEnvZod>;

export function readRelayEnv(env: NodeJS.ProcessEnv): RelayEnv {
  const parsed = relayEnvZod.safeParse(env);
  if (parsed.success) return parsed.data;
  const names = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? "(root)")))];
  throw new Error(`OAuth relay environment is invalid or incomplete: ${names.join(", ")}`);
}

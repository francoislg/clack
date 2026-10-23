import { z } from "zod";

export const deployRecordZod = z.object({
  commit: z.string(),
  entrySha256: z.string(),
  deployedAt: z.string(),
});

export type DeployRecord = z.infer<typeof deployRecordZod>;

export function buildDeployRecord(commit: string, entrySha256: string, now: Date): DeployRecord {
  return { commit, entrySha256, deployedAt: now.toISOString() };
}

/** An absent, empty, malformed, or mis-shaped record reads as no record. */
export function parseDeployRecord(text: string | undefined): DeployRecord | null {
  if (!text) return null;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = deployRecordZod.safeParse(json);
  return parsed.success ? parsed.data : null;
}

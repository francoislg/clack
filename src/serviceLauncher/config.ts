import { z } from "zod";

const intFromEnv = z
  .string()
  .trim()
  .regex(/^\d+$/, "must be a non-negative integer")
  .transform((value) => Number(value));

export const launcherConfigZod = z
  .object({
    LAUNCHER_IMAGE_ALLOWLIST: z
      .string()
      .optional()
      .transform((value) =>
        (value ?? "")
          .split(",")
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0),
      ),
    LAUNCHER_BUDGET_MB: intFromEnv,
    LAUNCHER_PORT: intFromEnv
      .pipe(z.number().int().min(1).max(65535))
      .optional()
      .transform((value) => value ?? 2375),
    LAUNCHER_DOCKER_SOCKET: z
      .string()
      .trim()
      .min(1)
      .optional()
      .transform((value) => value ?? "/var/run/docker.sock"),
    LAUNCHER_ALLOW_LOOPBACK_PUBLISH: z
      .enum(["", "true", "false", "1", "0"], { error: "must be true or false" })
      .optional()
      .transform((value) => value === "true" || value === "1"),
  })
  .transform((env) => ({
    imageAllowlist: env.LAUNCHER_IMAGE_ALLOWLIST,
    budgetMb: env.LAUNCHER_BUDGET_MB,
    port: env.LAUNCHER_PORT,
    dockerSocket: env.LAUNCHER_DOCKER_SOCKET,
    allowLoopbackPublish: env.LAUNCHER_ALLOW_LOOPBACK_PUBLISH,
  }));

export type LauncherConfig = z.output<typeof launcherConfigZod>;

/** Fail-fast: throws with every invalid variable named. */
export function readLauncherConfig(env: NodeJS.ProcessEnv): LauncherConfig {
  const parsed = launcherConfigZod.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid service launcher config:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

import { z } from "zod";
import { AGENT_ENV_ALLOWLIST } from "../agentSandbox/agentEnv.js";
import { zodErrorToResult } from "../plugins-sdk/zodResult.js";
import {
  assertUniqueServiceNames,
  defaultServiceConfigFileDeps,
  readJson,
  type ServiceConfigFileDeps,
} from "../serviceConfigFile.js";

/**
 * Per-repo service declarations (`data/configuration/<repo>/services.json`). Repo services
 * are long-lived containers shared by a repository's worker and tester runs. An unreadable
 * or invalid file is a typed failure, not null; an absent file is the normal no-services path.
 */

const RESERVED_RUN_ENV_KEYS = new Set<string>(["CLACK_SERVICE_SLOT", ...AGENT_ENV_ALLOWLIST]);

const ALLOWED_PLACEHOLDERS = new Set(["host", "port"]);

const RUN_ENV_KEY_PATTERN = /^[A-Z_][A-Z0-9_]*$/;

const serviceSchema = z
  .object({
    name: z
      .string()
      .regex(/^[a-z0-9-]+$/, "must contain only lowercase letters, digits, and hyphens"),
    image: z.string().min(1),
    memoryMb: z.number().int().positive(),
    port: z.number().int().min(1).max(65535),
    hostPort: z.number().int().min(1).max(65535).optional(),
    env: z.record(z.string(), z.string()).optional(),
    args: z.array(z.string()).optional(),
    tmpfs: z.array(z.string().startsWith("/", "must be an absolute container path")).optional(),
    runEnv: z.record(z.string(), z.string()).optional(),
  })
  .strict()
  .superRefine((service, ctx) => {
    if (!service.runEnv) {
      return;
    }
    for (const [key, value] of Object.entries(service.runEnv)) {
      if (!RUN_ENV_KEY_PATTERN.test(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["runEnv", key],
          message: "must be an uppercase environment variable name",
        });
      }
      if (RESERVED_RUN_ENV_KEYS.has(key)) {
        ctx.addIssue({
          code: "custom",
          path: ["runEnv", key],
          message: `'${key}' is reserved`,
        });
      }
      for (const match of value.matchAll(/\{([^}]*)\}/g)) {
        const placeholder = match[1] ?? "";
        if (!ALLOWED_PLACEHOLDERS.has(placeholder)) {
          ctx.addIssue({
            code: "custom",
            path: ["runEnv", key],
            message: `unknown placeholder '{${placeholder}}' (only {host} and {port})`,
          });
        }
      }
    }
  });

const servicesFileSchema = z
  .object({
    services: z.array(serviceSchema).min(1),
  })
  .strict()
  .superRefine((file, ctx) => {
    assertUniqueServiceNames(file.services, ctx);
  });

export type RepoServiceSpec = z.infer<typeof serviceSchema>;

export type LoadRepoServicesResult =
  | { ok: true; services: RepoServiceSpec[] | null }
  | { ok: false; error: string };

export function loadRepoServices(
  repoName: string,
  deps: ServiceConfigFileDeps = defaultServiceConfigFileDeps,
): LoadRepoServicesResult {
  const path = deps.resolveInstructionFile(`${repoName}/services.json`);
  if (!path) {
    return { ok: true, services: null };
  }

  const read = readJson(path, deps);
  if (!read.ok) {
    return read;
  }

  const result = servicesFileSchema.safeParse(read.json);
  if (!result.success) {
    return zodErrorToResult(result.error, "services");
  }
  return { ok: true, services: result.data.services };
}

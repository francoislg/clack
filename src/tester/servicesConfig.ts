import { readFileSync } from "node:fs";
import { z } from "zod";
import { resolveInstructionFile } from "../instructions.js";
import { zodErrorToResult } from "../plugins-sdk/zodResult.js";

/**
 * Per-repo tester service declarations (`data/configuration/<repo>/tester_services.json`).
 * Unlike the graceful `verification_checks.json` reader, an unreadable or invalid file is
 * a typed FAILURE, not null — a tester run silently missing its database wastes the whole
 * run, so the gate must abort loudly. Absent file stays the normal no-services path.
 *
 * A repo entry is either a run service (started per run) or a reference to a shared
 * service declared in `tester_shared_services.json`.
 */

const serviceNameSchema = z
  .string()
  .regex(/^[a-z0-9-]+$/, "must contain only lowercase letters, digits, and hyphens");

const serviceSpecFields = {
  name: serviceNameSchema,
  image: z.string().min(1),
  memoryMb: z.number().int().positive(),
  port: z.number().int().min(1).max(65535),
  env: z.record(z.string(), z.string()).optional(),
  args: z.array(z.string()).optional(),
  tmpfs: z.array(z.string().startsWith("/", "must be an absolute container path")).optional(),
};

const serviceSpecSchema = z.object(serviceSpecFields).strict();

const serviceReferenceSchema = z
  .object({
    name: serviceNameSchema,
    shared: serviceNameSchema,
  })
  .strict();

const repoServiceEntrySchema = z.union([serviceSpecSchema, serviceReferenceSchema]);

const envKeySchema = z
  .string()
  .regex(/^[A-Z_][A-Z0-9_]*$/, "must be an uppercase environment variable name");

export const testerBaselineSchema = z
  .object({
    prepare: z.array(z.string().min(1)).default([]),
    build: z.string().min(1),
    check: z.string().min(1),
    clone: z.string().min(1).optional(),
    isolatedPaths: z.array(z.string().min(1)).default([]),
    clonePaths: z.array(z.string().min(1)).default([]),
    resetAfterIdleMinutes: z.number().int().positive().default(30),
    env: z.record(envKeySchema, z.string()).default({}),
    modeEnv: z
      .object({
        shared: z.record(envKeySchema, z.string()).optional(),
        clone: z.record(envKeySchema, z.string()).optional(),
        isolated: z.record(envKeySchema, z.string()).optional(),
      })
      .strict()
      .default({}),
    ports: z.record(envKeySchema, z.number().int().min(1).max(65535)).default({}),
    prefixEnv: envKeySchema.optional(),
  })
  .strict();

export type TesterBaseline = z.infer<typeof testerBaselineSchema>;

const servicesFileSchema = z
  .object({
    services: z.array(repoServiceEntrySchema),
    baseline: testerBaselineSchema.optional(),
  })
  .superRefine((file, ctx) => {
    const seen = new Set<string>();
    for (const [index, service] of file.services.entries()) {
      if (seen.has(service.name)) {
        ctx.addIssue({
          code: "custom",
          path: ["services", index, "name"],
          message: `duplicate service name '${service.name}'`,
        });
      }
      seen.add(service.name);
    }
  });

const sharedServiceSpecSchema = z
  .object({
    ...serviceSpecFields,
    slotIsolation: z.enum(["mysql", "redis", "typesense"]).optional(),
  })
  .strict();

const MYSQL_RESERVED_ENV = ["MYSQL_ROOT_PASSWORD", "MYSQL_DATABASE"];

const sharedServicesFileSchema = z
  .object({
    services: z.array(sharedServiceSpecSchema),
  })
  .superRefine((file, ctx) => {
    const seenNames = new Set<string>();
    const seenIsolation = new Set<string>();
    for (const [index, service] of file.services.entries()) {
      if (seenNames.has(service.name)) {
        ctx.addIssue({
          code: "custom",
          path: ["services", index, "name"],
          message: `duplicate service name '${service.name}'`,
        });
      }
      seenNames.add(service.name);

      if (/-s\d+$/.test(service.name)) {
        ctx.addIssue({
          code: "custom",
          path: ["services", index, "name"],
          message: `service name '${service.name}' ends in '-s<digits>', which is reserved for per-slot Redis containers`,
        });
      }

      if (service.slotIsolation === "mysql" && service.env) {
        for (const key of MYSQL_RESERVED_ENV) {
          if (key in service.env) {
            ctx.addIssue({
              code: "custom",
              path: ["services", index, "env", key],
              message: `mysql-isolated service '${service.name}' must not set ${key}: Clack generates the root password and creates per-slot databases`,
            });
          }
        }
      }

      if (service.slotIsolation) {
        if (seenIsolation.has(service.slotIsolation)) {
          ctx.addIssue({
            code: "custom",
            path: ["services", index, "slotIsolation"],
            message: `more than one service declares slotIsolation '${service.slotIsolation}'`,
          });
        }
        seenIsolation.add(service.slotIsolation);
      }
    }
  });

export type TesterServiceSpec = z.infer<typeof serviceSpecSchema>;
export type TesterServiceReference = z.infer<typeof serviceReferenceSchema>;
export type RepoServiceEntry = z.infer<typeof repoServiceEntrySchema>;
export type SharedTesterServiceSpec = z.infer<typeof sharedServiceSpecSchema>;

export type LoadTesterServicesResult =
  | { ok: true; services: RepoServiceEntry[] | null; baseline: TesterBaseline | null }
  | { ok: false; error: string };

export interface LoadTesterServicesDeps {
  resolveInstructionFile: typeof resolveInstructionFile;
  readTextFile: (path: string) => string;
}

export const defaultLoadTesterServicesDeps: LoadTesterServicesDeps = {
  resolveInstructionFile,
  readTextFile: (path: string) => readFileSync(path, "utf-8"),
};

type ReadJsonResult = { ok: true; json: unknown } | { ok: false; error: string };

function readJson(path: string, deps: LoadTesterServicesDeps): ReadJsonResult {
  let raw: string;
  try {
    raw = deps.readTextFile(path);
  } catch (err) {
    return { ok: false, error: `Failed to read ${path}: ${String(err)}` };
  }

  try {
    return { ok: true, json: JSON.parse(raw) };
  } catch (err) {
    return { ok: false, error: `Invalid JSON in ${path}: ${String(err)}` };
  }
}

export function loadTesterServices(
  repoName: string,
  deps: LoadTesterServicesDeps = defaultLoadTesterServicesDeps,
): LoadTesterServicesResult {
  const path = deps.resolveInstructionFile(`${repoName}/tester_services.json`);
  if (!path) {
    return { ok: true, services: null, baseline: null };
  }

  const read = readJson(path, deps);
  if (!read.ok) {
    return read;
  }

  const result = servicesFileSchema.safeParse(read.json);
  if (!result.success) {
    return zodErrorToResult(result.error, "tester_services");
  }
  return { ok: true, services: result.data.services, baseline: result.data.baseline ?? null };
}

export type LoadSharedTesterServicesResult =
  | { ok: true; services: SharedTesterServiceSpec[] }
  | { ok: false; error: string };

export function loadSharedTesterServices(
  deps: LoadTesterServicesDeps = defaultLoadTesterServicesDeps,
): LoadSharedTesterServicesResult {
  const path = deps.resolveInstructionFile("tester_shared_services.json");
  if (!path) {
    return { ok: true, services: [] };
  }

  const read = readJson(path, deps);
  if (!read.ok) {
    return read;
  }

  const result = sharedServicesFileSchema.safeParse(read.json);
  if (!result.success) {
    return zodErrorToResult(result.error, "tester_shared_services");
  }
  return { ok: true, services: result.data.services };
}

export interface ResolvedTesterServices {
  run: TesterServiceSpec[];
  shared: Array<{ entryName: string; spec: SharedTesterServiceSpec }>;
  sharedDeclared: SharedTesterServiceSpec[];
  baseline: TesterBaseline | null;
}

export type LoadResolvedTesterServicesResult =
  | { ok: true; services: ResolvedTesterServices }
  | { ok: false; error: string };

const BASELINE_MYSQL_ERROR =
  "tester_services: baseline requires a reference to a shared service with slotIsolation 'mysql'";

export function loadResolvedTesterServices(
  repoName: string,
  deps: LoadTesterServicesDeps = defaultLoadTesterServicesDeps,
): LoadResolvedTesterServicesResult {
  const repo = loadTesterServices(repoName, deps);
  if (!repo.ok) {
    return repo;
  }
  if (repo.services === null) {
    return { ok: true, services: { run: [], shared: [], sharedDeclared: [], baseline: null } };
  }
  const baseline = repo.baseline;
  if (!repo.services.some((entry) => "shared" in entry)) {
    if (baseline) {
      return { ok: false, error: BASELINE_MYSQL_ERROR };
    }
    const run = repo.services.flatMap((entry) => ("shared" in entry ? [] : [entry]));
    return { ok: true, services: { run, shared: [], sharedDeclared: [], baseline: null } };
  }

  const sharedFile = loadSharedTesterServices(deps);
  if (!sharedFile.ok) {
    return sharedFile;
  }

  const run: TesterServiceSpec[] = [];
  const shared: ResolvedTesterServices["shared"] = [];
  for (const entry of repo.services) {
    if ("shared" in entry) {
      const spec = sharedFile.services.find((candidate) => candidate.name === entry.shared);
      if (!spec) {
        return {
          ok: false,
          error: `tester_services: entry '${entry.name}' references unknown shared service '${entry.shared}'`,
        };
      }
      shared.push({ entryName: entry.name, spec });
    } else {
      run.push(entry);
    }
  }

  if (baseline) {
    if (!shared.some((entry) => entry.spec.slotIsolation === "mysql")) {
      return { ok: false, error: BASELINE_MYSQL_ERROR };
    }
    if (
      baseline.prefixEnv !== undefined &&
      !shared.some((entry) => entry.spec.slotIsolation === "typesense")
    ) {
      return {
        ok: false,
        error:
          "tester_services: baseline.prefixEnv requires a reference to a shared service with slotIsolation 'typesense'",
      };
    }
  }

  return { ok: true, services: { run, shared, sharedDeclared: sharedFile.services, baseline } };
}

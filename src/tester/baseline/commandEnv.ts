import type { TesterBaseline } from "../servicesConfig.js";
import type { DataMode } from "./types.js";

export const BASELINE_PREFIX = "base";

function assertSlot(slot: number): void {
  if (!Number.isSafeInteger(slot) || slot < 1) {
    throw new Error(`Invalid tester slot: ${slot}`);
  }
}

export function slotPrefix(slot: number): string {
  assertSlot(slot);
  return `s${slot}`;
}

export function offsetPorts(ports: Record<string, number>, slot: number): Record<string, string> {
  assertSlot(slot);
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(ports)) {
    result[key] = String(value + (slot - 1) * 10);
  }
  return result;
}

export interface AppEnvInput {
  baseline: Pick<TesterBaseline, "env" | "modeEnv" | "ports" | "prefixEnv">;
  mode: DataMode;
  slot: number;
  mysql: { host: string; port: number; database: string; user: string; password: string };
  baselineDatabase: string;
  prefix: string;
  typesense?: { host: string; port: number; apiKey: string };
  redis?: { host: string; port: number };
}

export function buildAppEnv(input: AppEnvInput): Record<string, string> {
  const { baseline, mode, slot, mysql, baselineDatabase, prefix, typesense, redis } = input;
  const env: Record<string, string> = {
    ...baseline.env,
    ...baseline.modeEnv[mode],
    ...offsetPorts(baseline.ports, slot),
    MYSQL_HOST: mysql.host,
    MYSQL_PORT: String(mysql.port),
    MYSQL_USER: mysql.user,
    MYSQL_PASSWORD: mysql.password,
    MYSQL_DATABASE: mysql.database,
    BASELINE_MYSQL_DATABASE: baselineDatabase,
  };
  if (typesense) {
    env.TYPESENSE_HOST = typesense.host;
    env.TYPESENSE_PORT = String(typesense.port);
    env.TYPESENSE_PROTOCOL = "http";
    env.TYPESENSE_API_KEY = typesense.apiKey;
  }
  if (redis) {
    env.REDIS_HOST = redis.host;
    env.REDIS_PORT = String(redis.port);
  }
  if (baseline.prefixEnv) {
    env[baseline.prefixEnv] = prefix;
  }
  return env;
}

export const COMMAND_ENV_ALLOWLIST = [
  "PATH",
  "HOME",
  "LANG",
  "LC_ALL",
  "TZ",
  "TMPDIR",
  "PNPM_HOME",
  "PNPM_STORE_DIR",
  "COREPACK_HOME",
  "XDG_CACHE_HOME",
  "npm_config_cache",
  "NPM_CONFIG_CACHE",
] as const;

export function buildCommandEnv(
  appEnv: Record<string, string>,
  source: Record<string, string | undefined>,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of COMMAND_ENV_ALLOWLIST) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  return { ...env, ...appEnv };
}

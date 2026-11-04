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

export const SIDECAR_CONTAINER_PREFIX = "clack-sc-";

const TOKEN_PATTERN = /^[0-9a-f]{32,}$/;
const MAX_ALIAS_LENGTH = 63;

export function sidecarPlaceholderName(name: string): string {
  return `CLACK_SIDECAR_URL_${name.toUpperCase().replaceAll("-", "_")}`;
}

export function sidecarContainerName(name: string): string {
  return `${SIDECAR_CONTAINER_PREFIX}${name}`;
}

export function sidecarNetworkName(name: string): string {
  return `${SIDECAR_CONTAINER_PREFIX}${name}`;
}

export function sidecarTokenAlias(name: string, token: string): string {
  if (!TOKEN_PATTERN.test(token)) {
    throw new Error("sidecar token must be at least 32 lowercase hex characters");
  }
  const alias = `sc-${name}-${token}`;
  if (alias.length > MAX_ALIAS_LENGTH) {
    throw new Error(`sidecar alias for ${name} is longer than ${MAX_ALIAS_LENGTH} characters`);
  }
  return alias;
}

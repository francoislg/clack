/** Tester service containers: the names and network the lifecycle creates and the launcher enforces. */
export const SERVICE_CONTAINER_PREFIX = "clack-svc-";

export const SERVICE_NETWORK = "clack-svc";

export const SERVICE_NAME_PATTERN = new RegExp(
  `^${SERVICE_CONTAINER_PREFIX}[a-zA-Z0-9][a-zA-Z0-9_.-]*$`,
);

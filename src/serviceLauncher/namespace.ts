/** Tester service containers: the names and network the lifecycle creates and the launcher enforces. */
export const SERVICE_CONTAINER_PREFIX = "clack-svc-";

export const SERVICE_NETWORK = "clack-svc";

/** The launcher's own container. Its name is inside the prefix, so service code must never act on it. */
export const LAUNCHER_CONTAINER_NAME = "clack-svc-launcher";

/** Repo service containers (long-lived, per repository) carry this prefix inside the service namespace. */
export const REPO_SERVICE_CONTAINER_PREFIX = `${SERVICE_CONTAINER_PREFIX}repo-`;

/** Label a repo service create sets to "true"; with the prefix, it marks the create as a repo service. */
export const REPO_SERVICE_LABEL = "clack.repo-service";

/**
 * Label naming the repository a service container belongs to; cleanup acts only on exact
 * matches, since name prefixes of hyphenated repo names overlap.
 */
export const REPO_NAME_LABEL = "clack.repo";

export const SERVICE_NAME_PATTERN = new RegExp(
  `^${SERVICE_CONTAINER_PREFIX}[a-zA-Z0-9][a-zA-Z0-9_.-]*$`,
);

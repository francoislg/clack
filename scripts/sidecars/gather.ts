import { z } from "zod";

import { SIDECAR_CONTAINER_PREFIX } from "../../src/sidecars/names.js";
import type { ObservedContainer } from "./plan.js";

const HASH_LABEL = "clack.sidecar-hash";

const containerLineZod = z.looseObject({
  Names: z.string(),
  State: z.string(),
  Labels: z.string().optional(),
});

function parseLabels(labels: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const pair of labels.split(",")) {
    const eq = pair.indexOf("=");
    if (eq > 0) result.set(pair.slice(0, eq), pair.slice(eq + 1));
  }
  return result;
}

function parseJsonLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

/** Parses `docker ps -a --filter name=^clack-sc- --format '{{json .}}'`. */
export function parseContainers(output: string): ObservedContainer[] {
  const containers: ObservedContainer[] = [];
  for (const line of output.split("\n")) {
    if (line.trim() === "") continue;
    const parsed = containerLineZod.safeParse(parseJsonLine(line));
    if (!parsed.success) continue;
    const { Names, State, Labels } = parsed.data;
    if (!Names.startsWith(SIDECAR_CONTAINER_PREFIX)) continue;
    containers.push({
      name: Names,
      running: State === "running",
      hashLabel: parseLabels(Labels ?? "").get(HASH_LABEL),
    });
  }
  return containers;
}

/** Parses `docker network ls --filter name=^clack-sc- --format '{{.Name}}'`. */
export function parseNetworks(output: string): string[] {
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter((name) => name.startsWith(SIDECAR_CONTAINER_PREFIX));
}

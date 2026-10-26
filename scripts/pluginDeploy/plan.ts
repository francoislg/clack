import { z } from "zod";
import type { DeployRecord } from "./record.js";

export interface DeployPlanInput {
  name: string;
  commit: string;
  entrySha256: string;
  vmEntrySha256: string | null;
  vmRecord: DeployRecord | null;
  vmConfigText: string | undefined;
  redeploy: boolean;
  replace: boolean;
  /** Whether the VM's plugin folder holds any file. */
  vmFolderHasFiles: boolean;
}

export type DeployPlan =
  | { ok: false; error: string }
  | {
      ok: true;
      targetPath: string;
      recordPath: string;
      mode: "create" | "replace";
      configured: boolean | null;
      /** The VM entry's hash differs from the one its deploy record names. */
      entryDrift: boolean;
    };

type OkDeployPlan = Extract<DeployPlan, { ok: true }>;

const configPluginsZod = z.object({ plugins: z.array(z.string()).optional() });

/** Whether `data/config.json` lists `targetPath`; null when the config is missing or unreadable. */
function isConfigured(configText: string | undefined, targetPath: string): boolean | null {
  if (configText === undefined) return null;
  let json: unknown;
  try {
    json = JSON.parse(configText);
  } catch {
    return null;
  }
  const parsed = configPluginsZod.safeParse(json);
  if (!parsed.success) return null;
  return (parsed.data.plugins ?? []).includes(targetPath);
}

export function planDeploy(input: DeployPlanInput): DeployPlan {
  if (input.vmRecord?.commit === input.commit && !input.redeploy) {
    return {
      ok: false,
      error: `Plugin "${input.name}" at commit ${input.commit} is already deployed. Pass --redeploy to deploy it again.`,
    };
  }
  const dir = `data/plugins/${input.name}`;
  if (input.vmFolderHasFiles && input.vmRecord === null && !input.replace) {
    return {
      ok: false,
      error: `${dir} already exists on the VM without a deploy record. Pass --replace to overwrite it.`,
    };
  }
  const targetPath = `${dir}/index.js`;
  return {
    ok: true,
    targetPath,
    recordPath: `${dir}/.deployed.json`,
    mode: input.vmEntrySha256 === null ? "create" : "replace",
    configured: isConfigured(input.vmConfigText, targetPath),
    entryDrift:
      input.vmRecord !== null &&
      input.vmEntrySha256 !== null &&
      input.vmEntrySha256 !== input.vmRecord.entrySha256,
  };
}

export function formatDeployPlan(plan: OkDeployPlan, input: DeployPlanInput): string {
  const lines = [
    `Plugin:  ${input.name}`,
    `Commit:  ${input.commit}`,
    `Target:  ${plan.targetPath} (${plan.mode === "create" ? "create" : "replace existing"})`,
  ];
  if (plan.configured === true) {
    lines.push("Config:  listed in plugins in data/config.json");
  } else if (plan.configured === false) {
    lines.push(
      `Warning: the plugin loads only once ${plan.targetPath} is added to plugins in data/config.json`,
    );
  } else {
    lines.push("Config:  could not read data/config.json on the VM");
  }
  if (plan.entryDrift) {
    lines.push(
      "Warning: the VM entry was changed outside a deploy (its hash differs from .deployed.json)",
    );
  }
  return lines.join("\n");
}

import { z } from "zod";
import { isPlainPluginName } from "../../src/secureDir.js";

const packageJsonZod = z.object({ name: z.string().optional() });

export function resolvePluginName(input: {
  nameFlag?: string;
  packageJson: unknown;
  bundledNames: readonly string[];
}): { ok: true; name: string } | { ok: false; error: string } {
  const parsed = packageJsonZod.safeParse(input.packageJson);
  const packageName = parsed.success ? parsed.data.name : undefined;
  const name = input.nameFlag ?? packageName?.replace(/^@[^/]+\//, "");
  if (!name) {
    return { ok: false, error: "No plugin name: package.json has no name. Pass --name <name>." };
  }
  if (!isPlainPluginName(name)) {
    return {
      ok: false,
      error: `Plugin name "${name}" is not a plain folder name (letters, digits, "_" and "-" only). Pass --name <name>.`,
    };
  }
  if (input.bundledNames.includes(name)) {
    return {
      ok: false,
      error: `Plugin name "${name}" collides with a bundled plugin. Pass --name <name>.`,
    };
  }
  return { ok: true, name };
}

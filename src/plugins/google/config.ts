import { z } from "zod";
import { zodErrorToResult, type ClackSdk } from "../../plugins-sdk/sdk.js";

export const CONFIG_PATH = "config.json";

export const googleConfigSchema = z.object({
  enabled: z.boolean(),
  workspaceDomain: z.string().trim().toLowerCase().default(""),
  features: z
    .object({
      docs: z.boolean().default(true),
      calendar: z.boolean().default(false),
      calendarEdit: z.boolean().default(false),
      gmail: z.boolean().default(false),
    })
    .default({ docs: true, calendar: false, calendarEdit: false, gmail: false }),
});

export type GoogleConfig = z.infer<typeof googleConfigSchema>;

export const DEFAULT_CONFIG: GoogleConfig = {
  enabled: false,
  workspaceDomain: "",
  features: { docs: true, calendar: false, calendarEdit: false, gmail: false },
};

export type ParsedConfig = { ok: true; config: GoogleConfig } | { ok: false; error: string };

/** Parse and validate the raw text of the plugin's config.json. */
export function parseConfig(raw: string): ParsedConfig {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `config.json is not valid JSON: ${message}` };
  }
  const result = googleConfigSchema.safeParse(json);
  if (!result.success) return zodErrorToResult(result.error, "config.json");
  return { ok: true, config: result.data };
}

/** Read the plugin's config.json (seeding the default when absent) and parse it. */
export async function loadConfig(sdk: Pick<ClackSdk, "readFileOrSeed">): Promise<ParsedConfig> {
  const raw = await sdk.readFileOrSeed(CONFIG_PATH, JSON.stringify(DEFAULT_CONFIG, null, 2) + "\n");
  return parseConfig(raw);
}

export function sameConfig(a: GoogleConfig, b: GoogleConfig): boolean {
  return (
    a.enabled === b.enabled &&
    a.workspaceDomain === b.workspaceDomain &&
    a.features.docs === b.features.docs &&
    a.features.calendar === b.features.calendar &&
    a.features.calendarEdit === b.features.calendarEdit &&
    a.features.gmail === b.features.gmail
  );
}

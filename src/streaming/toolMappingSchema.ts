import { z } from "zod";

/**
 * Object constructor used at every level of the tool-mapping schema: `z.object` (unknown keys
 * stripped) for the permissive file format, `z.strictObject` (unknown keys rejected) for
 * connection-declared mappings.
 */
type ObjectFactory<Cfg extends z.core.$ZodObjectConfig> = <T extends z.core.$ZodLooseShape>(
  shape: T,
) => z.ZodObject<z.core.util.Writeable<T>, Cfg>;

/**
 * A user-facing label value that may be either a plain string (single language,
 * treated as English) or a language map like `{ "en": "...", "fr": "..." }`.
 * Resolved to the workspace's configured language at load time via
 * `resolveLocalized`, falling back to `en` then to any present value.
 */
const localizedZod = z.union([z.string(), z.record(z.string(), z.string())]);

const nonBlankStringZod = z.string().refine((s) => s.trim().length > 0, "must not be blank");

/** A localized label that must carry text: a non-blank string or a non-empty map of non-blank strings. */
const requiredLocalizedZod = z.union([
  nonBlankStringZod,
  z
    .record(z.string(), nonBlankStringZod)
    .refine((m) => Object.keys(m).length > 0, "must have at least one language entry"),
]);

/**
 * Builds the tool-mapping config schema.
 *
 * @param object - Object constructor used at every level (`z.object` or `z.strictObject`).
 * @param defaultField - Schema of the top-level `default` label.
 * @param localizedText - Schema of every localized user-facing text: tool `label` and
 *   `itemDetail`, top-level `group`, and group entry `title`.
 * @param plainText - Schema of the string forms of a `tools` entry and a `groups` value.
 */
function defineToolMappingSchema<
  Cfg extends z.core.$ZodObjectConfig,
  D extends z.ZodType,
  L extends z.ZodType,
  P extends z.ZodType,
>(object: ObjectFactory<Cfg>, defaultField: D, localizedText: L, plainText: P) {
  /** Raw JSON structure of a tool entry in a tool mapping config file. */
  const toolEntryObject = object({
    label: localizedText,
    group: z.string().optional(),
    itemDetail: localizedText.optional(),
    /** Suppress this tool's invocations from the Slack streaming task-card UI. */
    hidden: z.boolean().optional(),
  });

  const argConfig = object({
    /** Source arg to extract from (supports dot-notation, e.g., "params.path_id"). */
    from: z.string().optional(),
    /** Regex pattern — capture group 1 is used as the extracted value. */
    pattern: z.string().optional(),
    /** Max chars for this arg's interpolated value. */
    truncate: z.number().optional(),
  });

  const conditionalHiddenRule = object({
    /** Tool name to match (raw name without MCP prefix). */
    tool: z.string(),
    /** Argument name to test. */
    arg: z.string(),
    /** Regex pattern — if the arg value matches, the tool call is hidden. */
    pattern: z.string(),
  });

  /** Per-group entry when callers need to override task-card rendering. */
  const groupEntryObject = object({
    title: localizedText,
    /** Cap on detail lines rendered for this group's task card. Overrides the global default. */
    maxDetails: z.number().optional(),
  });

  const config = object({
    tools: z.record(z.string(), z.union([plainText, toolEntryObject])).optional(),
    default: defaultField,
    hidden: z.array(z.string()).optional(),
    /** Pattern-based conditional hiding: hide tool calls when an arg matches a regex. */
    conditionalHidden: z.array(conditionalHiddenRule).optional(),
    /** Shorthand: all tools share one group with this title. */
    group: localizedText.optional(),
    /** Cap on detail lines for the file-level group (paired with `group`). */
    maxDetails: z.number().optional(),
    /** Explicit group key → display title (string form) or full entry (object form with `maxDetails`). */
    groups: z.record(z.string(), z.union([plainText, groupEntryObject])).optional(),
    /** Per-arg behavior: extraction from other args, truncation limits. Real args take precedence over extracted values. */
    argOptions: z.record(z.string(), argConfig).optional(),
  });

  return { toolEntryObject, argConfig, conditionalHiddenRule, groupEntryObject, config };
}

const permissive = defineToolMappingSchema(
  z.object,
  localizedZod.optional(),
  localizedZod,
  z.string(),
);
const strict = defineToolMappingSchema(
  z.strictObject,
  requiredLocalizedZod,
  requiredLocalizedZod,
  nonBlankStringZod,
);

/** Tool mapping config file format. Unknown keys are stripped. */
export const toolMappingConfigZod = permissive.config;

/**
 * Tool mapping declared alongside a connection: unknown keys are rejected at every level and
 * `default` is required and non-empty.
 */
export const connectionToolMappingZod = strict.config;

export type LocalizedString = z.infer<typeof localizedZod>;
export type ToolEntryObject = z.infer<typeof permissive.toolEntryObject>;
export type ArgConfig = z.infer<typeof permissive.argConfig>;
export type ConditionalHiddenRule = z.infer<typeof permissive.conditionalHiddenRule>;
export type GroupEntryObject = z.infer<typeof permissive.groupEntryObject>;
export type ToolMappingConfig = z.infer<typeof toolMappingConfigZod>;
export type ConnectionToolMappingInput = z.input<typeof connectionToolMappingZod>;

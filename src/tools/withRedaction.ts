import type { AnyZodRawShape, SdkMcpToolDefinition } from "@anthropic-ai/claude-agent-sdk";
import type { RedactableToolDefinition, ToolRedaction } from "./types.js";

/** Attaches the fields captured tool-call records store as `[redacted]` to a tool definition. */
export function withRedaction<Schema extends AnyZodRawShape>(
  definition: SdkMcpToolDefinition<Schema>,
  redact: ToolRedaction,
): RedactableToolDefinition<Schema> {
  return Object.assign(definition, { redact });
}

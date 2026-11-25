/**
 * Test-only reader for a tool result's text, with no runtime imports, for tool tests that must
 * not load the plugin SDK through `src/plugins-sdk/testHelpers.ts`.
 */

interface ToolResult {
  content: readonly { type: string; text?: unknown }[];
  isError?: boolean;
}

/** Return the first content block's text, asserting it is a text block. */
export function toolResultText(result: ToolResult): string {
  const first = result.content[0];
  if (!first || first.type !== "text" || typeof first.text !== "string") {
    throw new Error(`expected text content, got ${first?.type ?? "none"}`);
  }
  return first.text;
}

/** Parse the first content block as JSON, asserting it is a text block. */
export function parseToolResult(result: ToolResult): any {
  return JSON.parse(toolResultText(result));
}

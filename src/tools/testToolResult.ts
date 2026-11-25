/**
 * Test-only reader for a tool result's text, with no runtime imports, for tool tests that must
 * not load the plugin SDK through `src/plugins-sdk/testHelpers.ts`.
 */

interface ToolResult {
  content: readonly { type: string; text?: unknown }[];
  isError?: boolean;
}

/** Parse the first content block as JSON, asserting it is a text block. */
export function parseToolResult(result: ToolResult): any {
  const first = result.content[0];
  if (!first || first.type !== "text" || typeof first.text !== "string") {
    throw new Error(`expected text content, got ${first?.type ?? "none"}`);
  }
  return JSON.parse(first.text);
}

/** Built-in tools that run shell commands: each needs the worker bash guard and the env strip. */
export const COMMAND_TOOLS = ["Bash", "Monitor"] as const;

export type CommandToolName = (typeof COMMAND_TOOLS)[number];

/** The `PreToolUse` matcher covering every command tool. */
export const COMMAND_TOOL_MATCHER = COMMAND_TOOLS.join("|");

export function isCommandTool(name: string): name is CommandToolName {
  return COMMAND_TOOLS.some((tool) => tool === name);
}

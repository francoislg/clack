// CI fixture: an external plugin typechecked through the `clack/plugin-sdk` export.
import type { ClackPlugin } from "clack/plugin-sdk";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";

export const plugin: ClackPlugin = async (sdk) => {
  const acmeNote = tool(
    "acme_note",
    "Save a short Acme note.",
    { text: z.string() },
    async ({ text }) => {
      if (text.trim().length === 0) {
        return sdk.errorResult("text is empty");
      }
      sdk.logger.info(`Saved Acme note (${text.length} chars)`);
      return sdk.textResult(`Saved: ${text}`);
    },
  );
  sdk.registerTool("member", acmeNote, "Saving an Acme note");
};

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
  sdk.registerInlineTool("member", acmeNote, "Saving an Acme note");
  sdk.addInlineInstruction("user", "acme", "Use acme_note to save short Acme notes.");

  const admin = sdk.registerToolGroup("admin", { description: "Acme administration" });
  admin.addInstruction("admin", "acme-admin", "Acme administration tools.");

  sdk.registerConnectionProvider({
    key: "acme",
    label: "Acme",
    authorizeUrl: "https://auth.example.com/authorize",
    tokenUrl: "https://auth.example.com/token",
    revokeUrl: "https://auth.example.com/revoke",
    clientIdKey: "ACME_CLIENT_ID",
    clientSecretKey: "ACME_CLIENT_SECRET",
    baseScopes: ["openid", "email"],
    apiHosts: ["api.example.com"],
  });
  sdk.registerConnectionFeature({
    provider: "acme",
    key: "docs",
    label: "Acme documents",
    scopes: ["docs.read"],
    defaultWhere: "dm",
  });
  sdk.registerConnectionPermission({
    key: "own-org",
    label: "Own organization only",
    features: ["docs"],
    type: "select",
    options: [
      { value: "own", label: "Own organization" },
      { value: "any", label: "Any organization" },
    ],
    default: "own",
    evaluate: (value, facts) =>
      value === "any" || facts.conversation === "dm"
        ? { allowed: true }
        : { allowed: false, reason: "Acme data is only available in a DM here." },
  });
  sdk.registerConnectionToolMappings("admin", {
    default: "Checking Acme",
    tools: { org_health: "Reading health of organization {orgId}" },
  });
};

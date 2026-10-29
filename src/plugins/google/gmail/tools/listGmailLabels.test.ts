import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ClackSdk } from "../../../../plugins-sdk/sdk.js";
import { parseToolResult } from "../../../../plugins-sdk/testHelpers.js";
import type * as GmailApiModule from "../gmailApi.js";
import { CONTENT_GUIDANCE } from "../emailView.js";
import { createListGmailLabelsTool } from "./listGmailLabels.js";
import { createFakeConnections } from "../../testHelpers.connections.js";

const mocks = vi.hoisted(() => ({
  listLabels: vi.fn<typeof GmailApiModule.listLabels>(),
}));

vi.mock("../gmailApi.js", async (importOriginal) => ({
  ...(await importOriginal<typeof GmailApiModule>()),
  listLabels: mocks.listLabels,
}));

const CTX = { sentinel: "turn-context" };

describe("list_gmail_labels", () => {
  let sdk: Pick<ClackSdk, "connections">;
  let tool: ReturnType<typeof createListGmailLabelsTool>;

  beforeEach(() => {
    vi.resetAllMocks();
    sdk = { connections: createFakeConnections() };
    tool = createListGmailLabelsTool(sdk);
  });

  it("carries the content guidance in its description", () => {
    expect(tool.description).toContain(CONTENT_GUIDANCE);
  });

  it("maps label types to system or user", async () => {
    mocks.listLabels.mockResolvedValue({
      ok: true,
      value: [
        { id: "INBOX", name: "INBOX", type: "system" },
        { id: "Label_1", name: "Receipts", type: "user" },
        { id: "Label_2", name: "Untyped" },
      ],
    });

    const result = await tool.handler({}, CTX);

    expect(mocks.listLabels).toHaveBeenCalledWith(sdk, CTX);
    expect(parseToolResult(result)).toEqual({
      labels: [
        { id: "INBOX", name: "INBOX", type: "system" },
        { id: "Label_1", name: "Receipts", type: "user" },
        { id: "Label_2", name: "Untyped", type: "user" },
      ],
    });
  });

  it("returns the API error", async () => {
    mocks.listLabels.mockResolvedValue({ ok: false, error: "boom" });

    const result = await tool.handler({}, CTX);

    expect(result.isError).toBe(true);
    expect(parseToolResult(result)).toEqual({ error: "boom" });
  });
});

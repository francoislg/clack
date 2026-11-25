import { beforeEach, describe, expect, it, vi } from "vitest";
import { createReportStatusTool } from "./reportStatus.js";
import { makeWorkerCtx } from "./testCtx.js";
import { parseToolResult } from "../testToolResult.js";
import { createSlackClientMock } from "../../slack/testSlackClient.js";
import { scrub } from "../../secretRedaction.js";

vi.mock("../../secretRedaction.js", () => ({
  scrub: vi.fn(),
}));

describe("reportStatus tool redaction", () => {
  beforeEach(() => {
    vi.mocked(scrub).mockImplementation((text) => `scrubbed(${text})`);
  });

  it("posts the scrubbed message text", async () => {
    const client = createSlackClientMock();
    const toolDef = createReportStatusTool(makeWorkerCtx(), {
      getSlackClient: () => client,
      isCodeChannel: () => false,
    });

    await toolDef.handler(
      { message: "token ghp_secret", suppress_unfurls: undefined },
      { sessionId: "test" },
    );

    expect(scrub).toHaveBeenCalledWith("token ghp_secret");
    expect(client.chat.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ text: "scrubbed(token ghp_secret)" }),
    );
  });

  it("scrubs the error text when postMessage throws", async () => {
    const client = createSlackClientMock();
    client.chat.postMessage.mockRejectedValue(new Error("boom"));
    const toolDef = createReportStatusTool(makeWorkerCtx(), {
      getSlackClient: () => client,
      isCodeChannel: () => false,
    });

    const result = await toolDef.handler(
      { message: "hi", suppress_unfurls: undefined },
      { sessionId: "test" },
    );

    expect(scrub).toHaveBeenCalledWith("slack error: boom");
    expect(parseToolResult(result).error).toBe("scrubbed(slack error: boom)");
  });
});

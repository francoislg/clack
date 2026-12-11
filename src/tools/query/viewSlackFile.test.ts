import { describe, it, expect, vi, beforeEach, type MockInstance } from "vitest";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { createViewSlackFileTool, downloadSlackFile } from "./viewSlackFile.js";
import { openFile, type OpenFileInput, type OpenFileResult } from "../../managedFiles/openFile.js";
import { toolResultText } from "../testToolResult.js";
import type { QueryToolContext } from "../types.js";
import type { SlackFile, SlackImageFile } from "../../slack/slackFileBase.js";
import type { SlackFileRef, SlackRef } from "../../slack/slackRefs.js";
import { checkFileAccess, FILE_ACCESS_DENIED_MESSAGE } from "../../slack/requesterAccess.js";
import { createSlackClientMock, type MockSlackClient } from "../../slack/testSlackClient.js";
import { stub } from "../../testStubs.js";

// The requester access check is an outside dependency: stub the verdict and assert the wiring.
vi.mock("../../slack/requesterAccess.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../slack/requesterAccess.js")>();
  return { ...actual, checkFileAccess: vi.fn() };
});

// Core file opening (tiering, saving, reuse) is an outside dependency: assert the wiring.
vi.mock("../../managedFiles/openFile.js", () => ({ openFile: vi.fn() }));

/** A registry entry for an attached file, with the facts the resolver would carry. */
function refOf(file: SlackFile): SlackFileRef {
  const image = file.mimetype.startsWith("image/");
  return {
    type: "file",
    id: file.id,
    kind: image ? "image" : "file",
    label: image ? "Image" : file.mimetype,
    reader: "view_slack_file",
    mustOpen: image,
    fromCurrentMessage: true,
    name: file.name,
    facts: {
      name: file.name,
      mimetype: file.mimetype,
      size: file.size,
      urlPrivate: file.url_private,
    },
    ...(file.unavailable === "too_large" && { tooLarge: true }),
  };
}

function registryOf(
  files: Map<string, SlackFile>,
  images?: Map<string, SlackImageFile>,
): Map<string, SlackRef> {
  const registry = new Map<string, SlackRef>();
  for (const [id, file] of [...files, ...(images ?? [])]) registry.set(id, refOf(file));
  return registry;
}

function makeContext(
  files: Map<string, SlackFile>,
  images?: Map<string, SlackImageFile>,
): QueryToolContext {
  return makeRegistryContext(registryOf(files, images));
}

function makeRegistryContext(availableRefs: Map<string, SlackRef>): QueryToolContext {
  return {
    mode: "query",
    userId: "U123",
    role: "member",
    session: { sessionId: "S1" } as QueryToolContext["session"],
    config: {
      slack: { botToken: "xoxb-test-token" },
    } as QueryToolContext["config"],
    changesWorkflowEnabled: false,
    cronUserSchedules: false,
    availableRefs,
  };
}

function makeFile(overrides: Partial<SlackFile> = {}): SlackFile {
  return {
    id: "F0FILE001",
    name: "report.pdf",
    mimetype: "application/pdf",
    size: 100,
    url_private: "https://files.slack.com/report.pdf",
    ...overrides,
  };
}

function makeImage(overrides: Partial<SlackImageFile> = {}): SlackImageFile {
  return makeFile({
    id: "F0IMAGE01",
    name: "shot.png",
    mimetype: "image/png",
    url_private: "https://files.slack.com/shot.png",
    ...overrides,
  });
}

/**
 * Every branch must satisfy MCP's `CallToolResult` shape. A block the union does
 * not cover (e.g. an Anthropic-API `document` block) is rejected by the MCP
 * server before Claude ever sees it, surfacing as `-32602 Invalid tools/call
 * result` rather than as a tool error.
 */
async function callTool(
  files: Map<string, SlackFile>,
  fileId: string,
  images?: Map<string, SlackImageFile>,
) {
  const tool = createViewSlackFileTool(makeContext(files, images));
  const result = await tool.handler({ file_id: fileId }, {});
  const parsed = CallToolResultSchema.safeParse(result);
  expect(parsed.error?.message ?? "valid").toBe("valid");
  return result;
}

describe("createViewSlackFileTool", () => {
  let files: Map<string, SlackFile>;
  let fetchSpy: MockInstance<typeof fetch>;
  const opened: OpenFileResult = { content: [{ type: "text", text: "opened" }] };

  /** The input of the single `openFile` call. */
  function openedInput(): OpenFileInput {
    expect(openFile).toHaveBeenCalledTimes(1);
    return vi.mocked(openFile).mock.calls[0]![0];
  }

  beforeEach(() => {
    // `restoreMocks` does not clear call history on factory-created `vi.fn()`s.
    vi.clearAllMocks();
    files = new Map<string, SlackFile>([["F0FILE001", makeFile()]]);
    vi.mocked(openFile).mockResolvedValue(opened);
    fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response("%PDF-1.7 binary", { status: 200 }));
  });

  it("creates a tool with correct name", () => {
    const tool = createViewSlackFileTool(makeContext(files));
    expect(tool.name).toBe("view_slack_file");
    expect(tool.description).toContain("file");
  });

  it("refuses a value that is no Slack reference without a Slack call", async () => {
    const result = await callTool(files, "NONEXISTENT");

    expect(result.isError).toBe(true);
    expect(toolResultText(result)).toContain("is not a Slack reference");
    expect(checkFileAccess).not.toHaveBeenCalled();
    expect(openFile).not.toHaveBeenCalled();
  });

  it("opens a registered file with no access check", async () => {
    await callTool(files, "F0FILE001");

    expect(checkFileAccess).not.toHaveBeenCalled();
    expect(openFile).toHaveBeenCalled();
  });

  it("opens the file in the session's shared downloads folder and returns the result", async () => {
    const result = await callTool(files, "F0FILE001");

    expect(openFile).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "report.pdf",
        mimeType: "application/pdf",
        sourceId: "F0FILE001",
        size: 100,
        scope: { kind: "shared", sessionId: "S1" },
      }),
    );
    expect(openedInput()).not.toHaveProperty("version");
    expect(result).toBe(opened);
  });

  /** Opens F0FILE001 registered with only its name and type known (no size, no URL). */
  async function openBareFile() {
    const ref: SlackFileRef = {
      ...refOf(makeFile()),
      facts: { name: "report.pdf", mimetype: "application/pdf" },
    };
    const tool = createViewSlackFileTool(makeRegistryContext(new Map([["F0FILE001", ref]])));
    await tool.handler({ file_id: "F0FILE001" }, {});
  }

  it("omits the size when Slack reports none", async () => {
    await openBareFile();

    expect(openedInput()).not.toHaveProperty("size");
  });

  describe("load", () => {
    it("downloads the file with the bot token", async () => {
      await callTool(files, "F0FILE001");

      const loaded = await openedInput().load();

      expect(fetchSpy).toHaveBeenCalledWith("https://files.slack.com/report.pdf", {
        headers: { Authorization: "Bearer xoxb-test-token" },
        redirect: "manual",
      });
      expect(loaded).toEqual({ ok: true, bytes: Buffer.from("%PDF-1.7 binary") });
    });

    it("fails without a download when Slack returned no download URL", async () => {
      await openBareFile();

      const loaded = await openedInput().load();

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(loaded).toEqual({
        ok: false,
        error: expect.stringContaining("Slack returned no download URL for report.pdf"),
      });
    });

    it("fails with the download error, unlikely to resolve on retry", async () => {
      fetchSpy.mockResolvedValue(new Response(null, { status: 403, statusText: "Forbidden" }));
      await callTool(files, "F0FILE001");

      const loaded = await openedInput().load();

      expect(loaded.ok).toBe(false);
      const error = loaded.ok ? "" : loaded.error;
      expect(error).toContain("Failed to download report.pdf from Slack:");
      expect(error).toContain("403 Forbidden");
      expect(error).toContain("does not resolve on retry");
    });
  });

  describe("unregistered file", () => {
    let client: MockSlackClient;
    let registry: Map<string, SlackRef>;

    function run(fileId: string) {
      registry = new Map();
      client = createSlackClientMock();
      const ctx = { ...makeRegistryContext(registry), slackClient: client };
      return createViewSlackFileTool(ctx).handler({ file_id: fileId }, {});
    }

    it("resolves, registers and opens a file the requester can see", async () => {
      vi.mocked(checkFileAccess).mockResolvedValue({
        allowed: true,
        botAccess: "read",
        creator: "U1",
        facts: {
          name: "plan.pdf",
          mimetype: "application/pdf",
          size: 100,
          urlPrivate: "https://files.slack.com/plan.pdf",
        },
      });

      await run("F0PLAN001");

      expect(checkFileAccess).toHaveBeenCalledWith(
        expect.objectContaining({ client, userId: "U123" }),
        "F0PLAN001",
      );
      expect(registry.get("F0PLAN001")).toMatchObject({ kind: "document", name: "plan.pdf" });
      expect(openFile).toHaveBeenCalledWith(
        expect.objectContaining({ name: "plan.pdf", sourceId: "F0PLAN001" }),
      );
    });

    it("refuses a file the requester cannot see without opening it", async () => {
      vi.mocked(checkFileAccess).mockResolvedValue({ allowed: false, reason: "no_evidence" });

      const result = await run("F0PLAN001");

      expect(result.isError).toBe(true);
      expect(toolResultText(result)).toContain(FILE_ACCESS_DENIED_MESSAGE);
      expect(openFile).not.toHaveBeenCalled();
    });

    it("redirects a List to read_list without opening it", async () => {
      vi.mocked(checkFileAccess).mockResolvedValue({
        allowed: true,
        botAccess: "read",
        creator: "U1",
        facts: { filetype: "list", prettyType: "List" },
      });
      registry = new Map();
      client = createSlackClientMock();
      const ctx = {
        ...makeRegistryContext(registry),
        slackClient: client,
        config: stub<QueryToolContext["config"]>({
          slack: { botToken: "xoxb-test-token" },
          lists: { mode: "read", writeRole: "dev" },
        }),
      };

      const result = await createViewSlackFileTool(ctx).handler({ file_id: "F0LIST001" }, {});

      expect(result.isError).toBe(true);
      expect(toolResultText(result)).toContain("is a Slack List: use read_list");
      expect(openFile).not.toHaveBeenCalled();
    });
  });

  it("refuses an oversized file without opening it", async () => {
    files = new Map<string, SlackFile>([
      [
        "F0FILE001",
        makeFile({
          name: "demo.mov",
          mimetype: "video/quicktime",
          size: 25 * 1024 * 1024,
          unavailable: "too_large",
        }),
      ],
    ]);

    const result = await callTool(files, "F0FILE001");

    expect(openFile).not.toHaveBeenCalled();
    expect(toolResultText(result)).toContain("demo.mov");
    expect(toolResultText(result)).toContain("too large");
    expect(toolResultText(result)).toContain("Do not infer");
  });

  it("refuses an oversized image without opening it", async () => {
    const images = new Map<string, SlackImageFile>([
      [
        "F0IMAGE01",
        makeImage({ name: "huge.png", size: 25 * 1024 * 1024, unavailable: "too_large" }),
      ],
    ]);

    const result = await callTool(new Map(), "F0IMAGE01", images);

    expect(openFile).not.toHaveBeenCalled();
    expect(toolResultText(result)).toContain("huge.png");
    expect(toolResultText(result)).toContain("too large");
  });

  it("works with an empty registry", () => {
    const tool = createViewSlackFileTool(makeContext(new Map()));
    expect(tool.name).toBe("view_slack_file");
  });

  it("refuses an inaccessible ref with the access-denied message without opening it", async () => {
    const registry = new Map<string, SlackRef>([
      [
        "F0FILE009",
        {
          type: "file",
          id: "F0FILE009",
          kind: "file",
          label: "Slack file",
          reader: "view_slack_file",
          mustOpen: false,
          fromCurrentMessage: true,
          inaccessible: true,
        },
      ],
    ]);
    const tool = createViewSlackFileTool(makeRegistryContext(registry));

    const result = await tool.handler({ file_id: "F0FILE009" }, {});

    expect(result.isError).toBe(true);
    expect(toolResultText(result)).toContain(FILE_ACCESS_DENIED_MESSAGE);
    expect(openFile).not.toHaveBeenCalled();
  });

  it("opens a text-resolved ref from its access-check facts", async () => {
    const registry = new Map<string, SlackRef>([
      [
        "F0FILE007",
        {
          type: "file",
          id: "F0FILE007",
          kind: "document",
          label: "PDF",
          reader: "view_slack_file",
          mustOpen: true,
          fromCurrentMessage: true,
          name: "plan.pdf",
          facts: {
            name: "plan.pdf",
            mimetype: "application/pdf",
            size: 100,
            urlPrivate: "https://files.slack.com/plan.pdf",
          },
        },
      ],
    ]);
    const tool = createViewSlackFileTool(makeRegistryContext(registry));

    await tool.handler({ file_id: "F0FILE007" }, {});
    await openedInput().load();

    expect(fetchSpy).toHaveBeenCalledWith("https://files.slack.com/plan.pdf", {
      headers: { Authorization: "Bearer xoxb-test-token" },
      redirect: "manual",
    });
  });
});

describe("downloadSlackFile", () => {
  let fetchSpy: MockInstance<typeof fetch>;

  beforeEach(() => {
    fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response("%PDF-1.7 binary", { status: 200 }));
  });

  function download() {
    return downloadSlackFile("https://files.slack.com/report.pdf", "xoxb-test-token");
  }

  it("follows a redirect to a Slack file host with the Authorization header", async () => {
    fetchSpy
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: "https://files-edu.slack-edge.com/f" },
        }),
      )
      .mockResolvedValueOnce(new Response("%PDF-1.7 binary", { status: 200 }));

    await download();

    expect(fetchSpy).toHaveBeenLastCalledWith("https://files-edu.slack-edge.com/f", {
      headers: { Authorization: "Bearer xoxb-test-token" },
      redirect: "manual",
    });
  });

  it("follows a redirect to another host without the bot token", async () => {
    fetchSpy
      .mockResolvedValueOnce(
        new Response(null, { status: 302, headers: { location: "https://cdn.example.com/f" } }),
      )
      .mockResolvedValueOnce(new Response("%PDF-1.7 binary", { status: 200 }));

    await download();

    expect(fetchSpy).toHaveBeenLastCalledWith("https://cdn.example.com/f", {
      headers: {},
      redirect: "manual",
    });
  });

  it("resolves a relative redirect against the current URL", async () => {
    fetchSpy
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "/f/2" } }))
      .mockResolvedValueOnce(new Response("%PDF-1.7 binary", { status: 200 }));

    await download();

    expect(fetchSpy).toHaveBeenLastCalledWith("https://files.slack.com/f/2", {
      headers: { Authorization: "Bearer xoxb-test-token" },
      redirect: "manual",
    });
  });

  it("reports an HTML login page as a missing files:read scope", async () => {
    fetchSpy.mockResolvedValue(
      new Response("<html></html>", { status: 200, headers: { "content-type": "text/html" } }),
    );

    await expect(download()).rejects.toThrow("files:read");
  });
});

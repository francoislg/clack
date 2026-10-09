import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { diagnoseMcpServer, type DiagnoseDeps } from "./mcpDiagnose.js";
import { StdioListError, type StdioListFailure } from "./mcpStdioTools.js";
import { scrub } from "./secretRedaction.js";

vi.mock("./secretRedaction.js", () => ({ scrub: vi.fn() }));

beforeEach(() => {
  vi.mocked(scrub)
    .mockReset()
    .mockImplementation((text) => text.replaceAll("tok_secret", "[redacted]"));
});

interface DiagnoseFixture {
  deps: DiagnoseDeps;
  listStdioServerTools: ReturnType<typeof vi.fn<DiagnoseDeps["listStdioServerTools"]>>;
  buildMcpServerEnv: ReturnType<typeof vi.fn<DiagnoseDeps["buildMcpServerEnv"]>>;
}

function makeFixture(): DiagnoseFixture {
  const listStdioServerTools = vi.fn<DiagnoseDeps["listStdioServerTools"]>(async () => ["tool"]);
  const buildMcpServerEnv = vi.fn<DiagnoseDeps["buildMcpServerEnv"]>(() => ({ PATH: "/bin" }));
  return {
    deps: { listStdioServerTools, buildMcpServerEnv },
    listStdioServerTools,
    buildMcpServerEnv,
  };
}

function listError(
  failure: StdioListFailure,
  stderrTail: string,
  exitCode: number | null | undefined,
  cause: unknown = new Error("cause"),
): StdioListError {
  return new StdioListError("listing failed", failure, stderrTail, exitCode, { cause });
}

describe("diagnoseMcpServer (stdio)", () => {
  let fx: DiagnoseFixture;
  beforeEach(() => {
    fx = makeFixture();
  });

  it("lists the server under the MCP server env built from its declared env", async () => {
    await diagnoseMcpServer(
      { command: "some-mcp", args: ["--stdio"], env: { SERVER_KEY: "declared" } },
      fx.deps,
    );

    expect(fx.buildMcpServerEnv).toHaveBeenCalledWith({ SERVER_KEY: "declared" });
    expect(fx.listStdioServerTools).toHaveBeenCalledWith(
      { command: "some-mcp", args: ["--stdio"] },
      { PATH: "/bin" },
      15_000,
    );
  });

  it("reports a successful listing", async () => {
    expect(await diagnoseMcpServer({ command: "some-mcp" }, fx.deps)).toBe(
      "handshake succeeded but SDK reported failure — check tool list",
    );
  });

  it("reports an exit with its code and stderr tail", async () => {
    fx.listStdioServerTools.mockRejectedValue(listError("exit", "missing API key", 1));
    expect(await diagnoseMcpServer({ command: "some-mcp" }, fx.deps)).toBe(
      "exit 1: missing API key",
    );
  });

  it("reports an exit without stderr", async () => {
    fx.listStdioServerTools.mockRejectedValue(listError("exit", "", null));
    expect(await diagnoseMcpServer({ command: "some-mcp" }, fx.deps)).toBe(
      "exited with code ? (no stderr)",
    );
  });

  it("reports a timeout with the stderr tail", async () => {
    fx.listStdioServerTools.mockRejectedValue(listError("timeout", "still booting", undefined));
    expect(await diagnoseMcpServer({ command: "some-mcp" }, fx.deps)).toBe(
      "timed out after 15000ms: still booting",
    );
  });

  it("reports a spawn error with its cause", async () => {
    fx.listStdioServerTools.mockRejectedValue(
      listError("spawn", "", undefined, new Error("spawn some-mcp ENOENT")),
    );
    expect(await diagnoseMcpServer({ command: "some-mcp" }, fx.deps)).toBe(
      "spawn error: spawn some-mcp ENOENT",
    );
  });

  it("reports a protocol failure with the listing error message", async () => {
    fx.listStdioServerTools.mockRejectedValue(listError("protocol", "", undefined));
    expect(await diagnoseMcpServer({ command: "some-mcp" }, fx.deps)).toBe("listing failed");
  });
});

describe("diagnoseMcpServer output scrubbing", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("scrubs the stdio stderr it reports", async () => {
    const fx = makeFixture();
    fx.listStdioServerTools.mockRejectedValue(listError("exit", "auth failed for tok_secret", 1));

    const output = await diagnoseMcpServer({ command: "some-mcp" }, fx.deps);

    expect(scrub).toHaveBeenCalledWith("exit 1: auth failed for tok_secret");
    expect(output).toBe("exit 1: auth failed for [redacted]");
  });

  it("scrubs the full HTTP error body before cutting it", async () => {
    const body = `${"b".repeat(195)}tok_secret${"z".repeat(50)}`;
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async () => new Response(body, { status: 401 })),
    );

    const output = await diagnoseMcpServer({ type: "http", url: "https://mcp.example" });

    expect(scrub).toHaveBeenCalledWith(body);
    expect(output).toBe(`HTTP 401: ${"b".repeat(195)}[reda`);
  });
});

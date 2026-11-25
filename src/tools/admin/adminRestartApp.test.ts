import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAdminRestartAppTool } from "./adminRestartApp.js";
import { parseToolResult } from "../testToolResult.js";
import { getRestartApp, type RestartApp } from "../../restartHook.js";

vi.mock("../../restartHook.js", () => ({ getRestartApp: vi.fn() }));

function callHandler() {
  return createAdminRestartAppTool().handler({ _placeholder: undefined }, { sessionId: "test" });
}

describe("admin_restart_app", () => {
  let restartApp: ReturnType<typeof vi.fn<RestartApp>>;

  beforeEach(() => {
    restartApp = vi.fn<RestartApp>();
    vi.mocked(getRestartApp).mockReturnValue(restartApp);
  });

  it("reports success with the repo count when there are no warnings", async () => {
    restartApp.mockResolvedValue({ repoCount: 3, warnings: [] });

    const parsed = parseToolResult(await callHandler());

    expect(restartApp).toHaveBeenCalledOnce();
    expect(parsed).toEqual({
      success: true,
      repoCount: 3,
      message: "Restart completed successfully.",
    });
  });

  it("lists the warnings when the restart returns some", async () => {
    restartApp.mockResolvedValue({ repoCount: 2, warnings: ["plugin x failed"] });

    const parsed = parseToolResult(await callHandler());

    expect(parsed).toEqual({
      success: true,
      repoCount: 2,
      warnings: ["plugin x failed"],
      message: "Restart completed with warnings.",
    });
  });

  it("reports failure with the error message when the restart rejects", async () => {
    restartApp.mockRejectedValue(new Error("A restart is already in progress"));

    const parsed = parseToolResult(await callHandler());

    expect(parsed).toEqual({
      success: false,
      error: "Restart failed: A restart is already in progress",
      message: "The app continues running with its previous configuration.",
    });
  });

  it("reports that restart is unavailable when none is registered", async () => {
    vi.mocked(getRestartApp).mockReturnValue(null);

    const parsed = parseToolResult(await callHandler());

    expect(parsed).toEqual({
      success: false,
      error: "Restart is not available: the app hasn't finished starting.",
      message: "The app continues running with its previous configuration.",
    });
  });
});
